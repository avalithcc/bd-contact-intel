import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { NewSignal } from "@/db/schema";
import type { PostLead } from "@/lib/hiring/postPoll";
import { BATCH_SIZE } from "@/lib/hiring/postJudge";
import type { JudgeResult, PostToJudge } from "@/lib/hiring/postJudge";
import { extractPloidPosts, fetchPloidPosts } from "@/lib/hiring/postPollPloid";
import {
  POST_POLL_BUDGET_MS,
  POST_POLL_MAX_CONSECUTIVE_ERRORS,
  POST_POLL_MAX_WAIT_MS,
  PaidRunUnrecordedError,
  POST_POLL_PENDING_ABANDON_HOURS,
  POST_POLL_POSTS_LIMIT,
  abandonStalePending,
  handlePostPollRequest,
  runPostPoll,
  type DuePerson,
  type FetchOutcome,
  type PollOutcomeRow,
  type PostPollRunDeps,
  type RawPost,
} from "@/lib/hiring/postPollRun";
import { createMonidClient, type FetchLike, type RunToCompletionInput } from "@/lib/monid/client";

// Invented fixtures only: the repo is public.
const OWN = "https://www.linkedin.com/posts/acme-person_we-are-hiring-engineers-activity-7000000000000000001-AbCd";
const RESHARE = "https://www.linkedin.com/posts/other-manager_join-our-platform-team-activity-7000000000000000002-EfGh";
const noRecord = async () => {};
const person = (n: number, pendingRunId: string | null = null): DuePerson => ({ personId: `00000000-0000-4000-8000-00000000000${n}`, profileKey: n === 1 ? "linkedin.com/in/acme-person" : `linkedin.com/in/someone-${n}`, pendingRunId });

function deps(over: Partial<PostPollRunDeps> & { people?: DuePerson[]; posts?: RawPost[]; relevant?: (id: number) => boolean | undefined } = {}) {
  const saved: PollOutcomeRow[] = [];
  const recorded: NewSignal[] = [];
  const recordedLeads: { personId: string; leads: PostLead[] }[] = [];
  const fetched: string[] = [];
  const d: PostPollRunDeps = {
    clock: () => 0,
    gate: async () => ({ ok: true }),
    selectDue: async () => ({ rows: over.people ?? [person(1)], total: (over.people ?? [person(1)]).length }),
    fetchPosts: async (p): Promise<FetchOutcome> => {
      fetched.push(p.personId);
      return { kind: "posts", posts: over.posts ?? [{ postUrl: OWN, text: "We are hiring engineers" }], runId: "run-1" };
    },
    judge: async (posts: PostToJudge[]): Promise<JudgeResult> => {
      const verdicts = new Map<number, { relevant: boolean; reason: string }>();
      const unjudged: number[] = [];
      for (const p of posts) {
        const r = (over.relevant ?? (() => true))(p.id);
        if (r === undefined) unjudged.push(p.id);
        else verdicts.set(p.id, { relevant: r, reason: "open role" });
      }
      return { verdicts, unjudged };
    },
    recordSignals: async (rows) => {
      recorded.push(...rows);
      return rows.length;
    },
    recordLeads: async (personId, leads) => {
      recordedLeads.push({ personId, leads: [...leads] });
      return leads.length;
    },
    saveOutcome: async (o) => {
      saved.push(o);
    },
    ...over,
  };
  return { d, saved, recorded, recordedLeads, fetched };
}

describe("runPostPoll", () => {
  it("a refused gate stops everything: no read, no fetch, no write", async () => {
    let selected = false;
    const { d, fetched, saved } = deps({ gate: async () => ({ ok: false, reason: "cap_reached" }), selectDue: async () => ((selected = true), { rows: [], total: 0 }) });
    const summary = await runPostPoll(d);
    assert.deepEqual(summary, { status: "refused", reason: "cap_reached" });
    assert.equal(selected, false);
    assert.deepEqual([fetched, saved], [[], []]);
  });

  it("processes people strictly one at a time (the soft spend guard only bounds overshoot when serial)", async () => {
    let inFlight = 0;
    let max = 0;
    const { d } = deps({
      people: [person(1), person(2), person(3)],
      fetchPosts: async () => {
        max = Math.max(max, ++inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        return { kind: "posts", posts: [], runId: "r" };
      },
    });
    await runPostPoll(d);
    assert.equal(max, 1);
  });

  it("records only the person's OWN hiring posts as signals and reports a reshare as a lead, never as a signal", async () => {
    const { d, recorded } = deps({ posts: [{ postUrl: OWN, text: "a" }, { postUrl: RESHARE, text: "b" }] });
    const s = await runPostPoll(d);
    assert.equal(recorded.length, 1);
    assert.equal((recorded[0]!.data as { postUrl: string }).postUrl, OWN);
    assert.ok(s.status === "ok");
    assert.deepEqual(s.leads.map((l) => [l.postUrl, l.authorSlug, l.authorship]), [[RESHARE, "other-manager", "reshare"]]);
    assert.equal(s.signalsNew, 1);
  });

  it("hands the reshare leads to recordLeads under the POLLED person's id, counts the new ones, and keeps own posts out of it", async () => {
    const { d, recordedLeads } = deps({ posts: [{ postUrl: OWN, text: "a" }, { postUrl: RESHARE, text: "b" }] });
    const s = await runPostPoll(d);
    assert.equal(recordedLeads.length, 1);
    assert.equal(recordedLeads[0]!.personId, person(1).personId);
    assert.deepEqual(recordedLeads[0]!.leads.map((l) => l.postUrl), [RESHARE]);
    assert.ok(s.status === "ok");
    assert.equal(s.leadsNew, 1);
    assert.equal(s.leadsUnsaved, 0);
  });

  it("does not call recordLeads when the person has no lead", async () => {
    const { d, recordedLeads } = deps({ posts: [{ postUrl: OWN, text: "a" }] });
    await runPostPoll(d);
    assert.equal(recordedLeads.length, 0);
  });

  it("a failing lead write loses neither the person's signal nor their poll outcome, is counted, and the lead is still logged", async () => {
    const lines: string[] = [];
    const origLog = console.log;
    const origErr = console.error;
    console.log = (...a: unknown[]) => void lines.push(a.join(" "));
    console.error = () => {};
    try {
      const { d, recorded, saved } = deps({
        posts: [{ postUrl: OWN, text: "a" }, { postUrl: RESHARE, text: "b" }],
        recordLeads: async () => {
          throw new Error("relation hiring_discovery_lead does not exist");
        },
      });
      const s = await runPostPoll(d);
      assert.equal(recorded.length, 1, "the signal is still recorded");
      assert.deepEqual(saved, [{ personId: person(1).personId, pendingRunId: null, pollError: null }], "the outcome is a clean success");
      assert.ok(s.status === "ok");
      assert.equal(s.leadsNew, 0);
      assert.equal(s.leadsUnsaved, 1);
      assert.equal(s.failed, 0, "an unsaved lead is not a failed person");
    } finally {
      console.log = origLog;
      console.error = origErr;
    }
    assert.ok(lines.some((l) => l.startsWith("post-poll lead") && l.includes(RESHARE)));
  });

  it("a post with no verdict is counted as unjudged and is not recorded; a 'not hiring' verdict is not unjudged", async () => {
    const { d, recorded } = deps({ posts: [{ postUrl: OWN, text: "a" }, { postUrl: OWN + "x", text: "b" }, { postUrl: OWN + "y", text: "c" }], relevant: (id) => (id === 0 ? undefined : id === 1 ? false : true) });
    const s = await runPostPoll(d);
    assert.ok(s.status === "ok");
    assert.equal(s.unjudged, 1);
    assert.equal(s.hiringPosts, 1);
    assert.equal(recorded.length, 1);
  });

  it("a pending run is saved with its own id (the paid run is not lost)", async () => {
    const { d, saved } = deps({ fetchPosts: async () => ({ kind: "pending", runId: "run-9" }) });
    const s = await runPostPoll(d);
    assert.deepEqual(saved, [{ personId: person(1).personId, pendingRunId: "run-9", pollError: null }]);
    assert.ok(s.status === "ok" && s.pending === 1);
  });

  it("a read that THROWS for a person holding a pending run reports the SAME id, never null (save overwrites unconditionally)", async () => {
    const { d, saved } = deps({ people: [person(1, "run-7")], fetchPosts: async () => { throw new Error("boom"); } });
    await runPostPoll(d);
    assert.equal(saved[0]!.pendingRunId, "run-7");
  });

  it("a read that throws for a person with no pending run saves the error and no id", async () => {
    const { d, saved } = deps({ fetchPosts: async () => { throw new Error("boom"); } });
    await runPostPoll(d);
    assert.deepEqual(saved, [{ personId: person(1).personId, pendingRunId: null, pollError: "boom" }]);
  });

  it("when the signal write fails after a paid read, the run id is kept so the next pass re-reads it instead of buying it again", async () => {
    const { d, saved } = deps({ recordSignals: async () => { throw new Error("db down"); } });
    const s = await runPostPoll(d);
    assert.deepEqual(saved, [{ personId: person(1).personId, pendingRunId: "run-1", pollError: "db down" }]);
    assert.ok(s.status === "ok" && s.failed === 1);
  });

  it("a successful read clears the pending run id", async () => {
    const { d, saved } = deps({ people: [person(1, "run-7")] });
    await runPostPoll(d);
    assert.deepEqual(saved, [{ personId: person(1).personId, pendingRunId: null, pollError: null }]);
  });

  it("stops STARTING people at the deadline; the one already in flight still completes and is saved", async () => {
    let t = 0;
    const { d, saved } = deps({
      people: [person(1), person(2), person(3)],
      clock: () => t,
      fetchPosts: async (p) => {
        t += POST_POLL_BUDGET_MS / 2 + 1; // each person takes just over half the budget
        return { kind: "posts", posts: [], runId: p.personId };
      },
    });
    const s = await runPostPoll(d);
    assert.equal(saved.length, 2);
    assert.ok(s.status === "ok");
    assert.deepEqual([s.attempted, s.stoppedEarly, s.leftForNextRun], [2, true, 1]);
  });

  it("a halt (rate limit, workspace block) ends the sweep and leaves that person unsaved so it stays due", async () => {
    const { d, saved } = deps({ people: [person(1), person(2)], fetchPosts: async (p) => (p.personId === person(1).personId ? { kind: "halt", message: "rate_limited" } : { kind: "posts", posts: [], runId: "r" }) });
    const s = await runPostPoll(d);
    assert.deepEqual(saved, []);
    assert.ok(s.status === "ok" && s.haltReason === "rate_limited" && s.attempted === 0);
  });

  it("does not mutate its input and gives the same answer twice", async () => {
    const people = Object.freeze([Object.freeze(person(1, "run-7"))]) as DuePerson[];
    const a = await runPostPoll(deps({ people }).d);
    const b = await runPostPoll(deps({ people }).d);
    assert.deepEqual(a, b);
  });
});

describe("handlePostPollRequest", () => {
  it("answers 401 to a wrong bearer and never runs", async () => {
    let ran = false;
    const res = await handlePostPollRequest(new Request("https://x.test", { headers: { authorization: "Bearer nope" } }), { secret: "s", run: async () => ((ran = true), { status: "refused", reason: "x" }) });
    assert.equal(res.status, 401);
    assert.equal(ran, false);
  });
  it("runs and returns the summary for the right bearer", async () => {
    const res = await handlePostPollRequest(new Request("https://x.test", { headers: { authorization: "Bearer s" } }), { secret: "s", run: async () => ({ status: "refused", reason: "not_production" }) });
    assert.deepEqual(await res.json(), { status: "refused", reason: "not_production" });
  });
});

describe("extractPloidPosts", () => {
  it("no items field at all is an ERROR, not 'no posts'", () => {
    assert.equal(extractPloidPosts({ posts: [{ postUrl: OWN }] }).ok, false); // the litescrape shape
    assert.equal(extractPloidPosts({ data: {} }).ok, false);
    assert.equal(extractPloidPosts(null).ok, false);
  });
  it("an empty items array is a genuine empty result", () => {
    assert.deepEqual(extractPloidPosts({ data: { items: [] } }), { ok: true, posts: [] });
  });
  it("a non-empty list whose items carry no postUrl is an error, not an empty result", () => {
    assert.equal(extractPloidPosts({ data: { items: [{ url: OWN }] } }).ok, false);
  });
  it("keeps posts with a url and skips malformed items next to them", () => {
    assert.deepEqual(extractPloidPosts({ data: { items: [{ postUrl: OWN, text: "t" }, null, { text: "no url" }] } }), { ok: true, posts: [{ postUrl: OWN, text: "t" }] });
  });
});

describe("fetchPloidPosts", () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const config = { apiKey: "monid_live_FAKE", baseUrl: "https://api.example.test" };
  function scripted(steps: Array<Response | Error>) {
    const calls: Array<{ method: string; url: string; body: unknown }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const step = steps.shift();
      if (!step) throw new Error("script exhausted");
      if (step instanceof Error) throw step;
      return step;
    }) as unknown as FetchLike;
    return { calls, client: createMonidClient({ config, fetchImpl }) };
  }
  const sleep = async () => {};

  it("starts a run for ploid /linkedin/posts with the profile SLUG and a limit as query params", async () => {
    const { calls, client } = scripted([json({ runId: "r1", status: "COMPLETED", providerResponse: { httpStatus: 200 }, output: { data: { items: [] } } })]);
    const out = await fetchPloidPosts(client, person(1), sleep, noRecord);
    assert.deepEqual(out, { kind: "posts", posts: [], runId: "r1" });
    assert.deepEqual(calls[0]!.body, { provider: "ploid", endpoint: "/linkedin/posts", input: { queryParams: { identifier: "acme-person", limit: 10 } } });
  });

  it("a person holding a pending run RESUMES it with a GET and never starts another (that would pay twice)", async () => {
    const { calls, client } = scripted([json({ runId: "run-7", status: "COMPLETED", providerResponse: { httpStatus: 200 }, output: { data: { items: [{ postUrl: OWN, text: "t" }] } } })]);
    const out = await fetchPloidPosts(client, person(1, "run-7"), sleep, noRecord);
    assert.deepEqual(calls.map((c) => c.method), ["GET"]);
    assert.deepEqual(out, { kind: "posts", posts: [{ postUrl: OWN, text: "t" }], runId: "run-7" });
  });

  for (const [name, step] of [["a dropped connection", new Error("net")], ["a 500", json({}, 500)], ["a 429", json({}, 429)], ["a run still RUNNING", json({ runId: "run-7", status: "RUNNING" })]] as const) {
    it(`resuming through ${name} reports the SAME run id as pending, never an error that would drop it`, async () => {
      const { client } = scripted([step]);
      assert.deepEqual(await fetchPloidPosts(client, person(1, "run-7"), sleep, noRecord), { kind: "pending", runId: "run-7" });
    });
  }

  it("passes a DURATION as maxWaitMs and maps a deadline to pending with the run id", async () => {
    let seen: { maxWaitMs?: number } = {};
    const client = { resumeRun: async () => { throw new Error("no"); }, runToCompletion: async (i: RunToCompletionInput) => ((seen = i), { kind: "deadline" as const, runId: "r5", runStillExists: true as const, lastStatus: "RUNNING", sawRateLimit: false }) };
    const out = await fetchPloidPosts(client, person(1), sleep, noRecord);
    assert.deepEqual(out, { kind: "pending", runId: "r5" });
    assert.equal(seen.maxWaitMs, POST_POLL_MAX_WAIT_MS);
    assert.ok(seen.maxWaitMs! < 1_000_000, "a duration, not an epoch instant");
  });

  it("a missing items field on a COMPLETED run surfaces as an error", async () => {
    const { client } = scripted([json({ runId: "r1", status: "COMPLETED", providerResponse: { httpStatus: 200 }, output: { posts: [] } })]);
    assert.equal((await fetchPloidPosts(client, person(1), sleep, noRecord)).kind, "error");
  });

  it("a BLOCKED run halts the sweep when it was a fresh start, but is only that person's error when it was a resume", async () => {
    const mk = () => ({ resumeRun: async () => ({ kind: "blocked", runId: "r", controls: [] }) as never, runToCompletion: async () => ({ kind: "blocked", runId: "r", controls: [] }) as never });
    assert.equal((await fetchPloidPosts(mk(), person(1), sleep, noRecord)).kind, "halt");
    assert.equal((await fetchPloidPosts(mk(), person(1, "run-7"), sleep, noRecord)).kind, "error");
  });

  it("rate limits and workspace-wide rejections halt the sweep; a per-person rejection does not", async () => {
    const mk = (outcome: unknown) => ({ resumeRun: async () => outcome as never, runToCompletion: async () => outcome as never });
    assert.equal((await fetchPloidPosts(mk({ kind: "rate_limited", runCreated: false }), person(1), sleep, noRecord)).kind, "halt");
    assert.equal((await fetchPloidPosts(mk({ kind: "rejected", runCreated: false, status: 401, body: null }), person(1), sleep, noRecord)).kind, "halt");
    assert.equal((await fetchPloidPosts(mk({ kind: "rejected", runCreated: false, status: 422, body: null }), person(1), sleep, noRecord)).kind, "error");
  });
});

describe("one judge batch per person", () => {
  // A partial judge failure -- batch 1 answering while batch 2 is cut by the abort -- would stamp the person clean and
  // discard the cut-off posts for the whole refresh window. Only the ZERO-verdict case keeps the run id, so this is safe
  // ONLY while a person's posts fit in a single batch. These two constants live in different files, so pin the link here:
  // raising POST_POLL_POSTS_LIMIT past BATCH_SIZE reopens that hole and this test is what says so.
  it("asks for no more posts than the judge sends in one batch, so a partial verdict set is unreachable", () => {
    assert.ok(
      POST_POLL_POSTS_LIMIT <= BATCH_SIZE,
      `POST_POLL_POSTS_LIMIT (${POST_POLL_POSTS_LIMIT}) must stay <= BATCH_SIZE (${BATCH_SIZE}); above it, a partial judge failure silently drops posts for POST_POLL_REFRESH_HOURS`,
    );
  });
});

describe("abandonStalePending", () => {
  const NOW = Date.parse("2026-12-21T12:00:00Z");
  const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000);
  const row = (pendingRunId: string | null, polledAt: Date | null) => ({ ...person(1, pendingRunId), polledAt });

  it("a pending run inside the window is kept so it gets resumed", () => {
    assert.equal(abandonStalePending([row("run-7", hoursAgo(POST_POLL_PENDING_ABANDON_HOURS))], NOW)[0]!.pendingRunId, "run-7");
  });
  it("a pending run older than the window is dropped so the person is polled fresh", () => {
    assert.equal(abandonStalePending([row("run-7", hoursAgo(POST_POLL_PENDING_ABANDON_HOURS + 1))], NOW)[0]!.pendingRunId, null);
  });
  it("a pending run with no timestamp is dropped, never trusted", () => {
    assert.equal(abandonStalePending([row("run-7", null)], NOW)[0]!.pendingRunId, null);
  });
  it("leaves a person with no pending run alone and does not mutate its input", () => {
    const input = Object.freeze([Object.freeze(row("run-7", hoursAgo(100)))]);
    const a = abandonStalePending(input, NOW);
    assert.deepEqual(a, abandonStalePending(input, NOW));
    assert.equal(abandonStalePending([row(null, hoursAgo(1))], NOW)[0]!.pendingRunId, null);
    assert.equal(input[0]!.pendingRunId, "run-7");
  });
  it("an abandoned run is polled FRESH: the person starts a new run and nothing is resumed", async () => {
    const posted: string[] = [];
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      posted.push(init.method ?? "GET");
      return new Response(JSON.stringify({ runId: "fresh", status: "COMPLETED", providerResponse: { httpStatus: 200 }, output: { data: { items: [] } } }));
    }) as unknown as FetchLike;
    const client = createMonidClient({ config: { apiKey: "k", baseUrl: "https://api.example.test" }, fetchImpl });
    const [p] = abandonStalePending([row("run-7", hoursAgo(POST_POLL_PENDING_ABANDON_HOURS + 1))], NOW);
    const out = await fetchPloidPosts(client, p!, async () => {}, noRecord);
    assert.deepEqual(posted, ["POST"]);
    assert.equal(out.kind, "posts");
  });
});

describe("recordStart (the paid-run id is persisted at creation)", () => {
  const mkClient = (order: string[], body: unknown) => {
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      order.push(init.method ?? "GET");
      return new Response(JSON.stringify(body));
    }) as unknown as FetchLike;
    return createMonidClient({ config: { apiKey: "k", baseUrl: "https://api.example.test" }, fetchImpl });
  };

  it("saves {personId, pendingRunId} right after the POST and before any poll", async () => {
    const order: string[] = [];
    const client = mkClient(order, { runId: "r1", status: "COMPLETED", providerResponse: { httpStatus: 200 }, output: { data: { items: [] } } });
    await fetchPloidPosts(client, person(1), async () => {}, async (o) => { order.push(`save:${o.personId}:${o.pendingRunId}:${o.pollError}`); });
    assert.deepEqual(order, ["POST", `save:${person(1).personId}:r1:null`]);
  });

  it("a failed save throws PaidRunUnrecordedError carrying the run id, logs the id, and the run is not polled", async () => {
    const order: string[] = [];
    const logged: unknown[][] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => void logged.push(a);
    try {
      await assert.rejects(fetchPloidPosts(mkClient(order, { runId: "r1", status: "RUNNING" }), person(1), async () => {}, async () => { throw new Error("db down"); }), (e) => e instanceof PaidRunUnrecordedError && e.runId === "r1");
    } finally {
      console.error = orig;
    }
    assert.deepEqual(order, ["POST"]);
    assert.ok(logged.some((l) => l.includes("r1")), "the run id is in the log");
  });
});

describe("circuit breaker, unrecorded runs, judging, logs", () => {
  it("an unrecorded paid run HALTS the sweep: nobody after it is fetched", async () => {
    const calls: string[] = [];
    const { d } = deps({ people: [person(1), person(2), person(3)], fetchPosts: async (p) => { calls.push(p.personId); throw new PaidRunUnrecordedError("run-x", new Error("db down")); } });
    const orig = console.error;
    console.error = () => {};
    const s = await runPostPoll(d);
    console.error = orig;
    assert.deepEqual(calls, [person(1).personId]);
    assert.ok(s.status === "ok" && s.haltReason === "paid_run_unrecorded");
  });

  it("halts after N consecutive read errors, so a shape change cannot bill the whole population", async () => {
    const people = Array.from({ length: POST_POLL_MAX_CONSECUTIVE_ERRORS + 3 }, (_, i) => ({ ...person(1), personId: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, "0")}` }));
    const { d, saved } = deps({ people, fetchPosts: async () => ({ kind: "error", message: "completed_unclear_no_output" }) });
    const s = await runPostPoll(d);
    assert.equal(saved.length, POST_POLL_MAX_CONSECUTIVE_ERRORS);
    assert.ok(s.status === "ok" && s.haltReason === "consecutive_errors");
  });

  it("a read that returned posts (even none) resets the error streak", async () => {
    const people = Array.from({ length: 12 }, (_, i) => ({ ...person(1), personId: `00000000-0000-4000-8000-0000000002${String(i).padStart(2, "0")}` }));
    const { d } = deps({ people, fetchPosts: async (p) => (Number(p.personId.slice(-2)) % 3 === 2 ? { kind: "posts", posts: [], runId: "r" } : { kind: "error", message: "e" }) });
    const s = await runPostPoll(d);
    assert.ok(s.status === "ok" && s.haltReason === null && s.attempted === 12);
  });

  it("when the judge gave NO verdict for sendable posts the paid run id is kept, not cleared", async () => {
    const { d, saved, recorded } = deps({ relevant: () => undefined });
    await runPostPoll(d);
    assert.deepEqual(saved, [{ personId: person(1).personId, pendingRunId: "run-1", pollError: "unjudged" }]);
    assert.equal(recorded.length, 0);
  });

  it("a PARTIAL judge result is a normal success and clears the id", async () => {
    const { d, saved } = deps({ posts: [{ postUrl: OWN, text: "a" }, { postUrl: OWN + "x", text: "b" }], relevant: (id) => (id === 0 ? true : undefined) });
    await runPostPoll(d);
    assert.equal(saved[0]!.pendingRunId, null);
  });

  it("posts with no text at all are not 'sendable', so they do not keep the run", async () => {
    const { d, saved } = deps({ posts: [{ postUrl: OWN, text: "  " }], relevant: () => undefined });
    await runPostPoll(d);
    assert.equal(saved[0]!.pendingRunId, null);
  });

  it("the deadline is taken BEFORE the gate: time spent in the gate counts against the budget", async () => {
    let t = 0;
    const { d, saved } = deps({ clock: () => t, gate: async () => { t += POST_POLL_BUDGET_MS + 1; return { ok: true }; } });
    const s = await runPostPoll(d);
    assert.equal(saved.length, 0);
    assert.ok(s.status === "ok" && s.stoppedEarly);
  });

  it("leads and the summary are written to the logs, and a refusal is logged too", async () => {
    const lines: string[] = [];
    const orig = console.log;
    console.log = (...a: unknown[]) => void lines.push(a.join(" "));
    try {
      await runPostPoll(deps({ posts: [{ postUrl: RESHARE, text: "b" }] }).d);
      await runPostPoll(deps({ gate: async () => ({ ok: false, reason: "cap_reached" }) }).d);
    } finally {
      console.log = orig;
    }
    assert.ok(lines.some((l) => l.startsWith("post-poll lead") && l.includes(RESHARE) && l.includes("other-manager")));
    assert.ok(lines.some((l) => l.startsWith("post-poll summary") && l.includes("cap_reached")));
  });
});
