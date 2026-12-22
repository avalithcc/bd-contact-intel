import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createMonidClient, type FetchLike } from "@/lib/monid/client";

const KEY = "monid_live_FAKEKEY0000";
const config = { apiKey: KEY, baseUrl: "https://api.example.test" };

type Step = Response | Error;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function script(steps: Step[]) {
  const calls: Array<{ signal: AbortSignal | undefined; url: string; method: string; headers: Record<string, string>; body: unknown }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ signal: init.signal ?? undefined, url, method: init.method ?? "GET", headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const step = steps.shift();
    if (!step) throw new Error("script exhausted");
    if (step instanceof Error) throw step;
    return step;
  }) as unknown as FetchLike;
  return { calls, fetchImpl };
}

const run = (status: string, extra: Record<string, unknown> = {}) => ({ runId: "run-1", status, ...extra });
const base = { provider: "p", endpoint: "e" };

function clock() {
  let t = 0;
  const sleeps: number[] = [];
  return { sleeps, now: () => t, sleep: async (ms: number) => { sleeps.push(ms); t += ms; } };
}

describe("startRun", () => {
  it("POSTs /v1/run with a bearer key and omits input when there is none", async () => {
    const s = script([json(run("RUNNING"))]);
    const r = await createMonidClient({ config, fetchImpl: s.fetchImpl }).startRun(base);
    assert.equal(r.kind, "started");
    assert.equal(s.calls[0].url, "https://api.example.test/v1/run");
    assert.equal(s.calls[0].method, "POST");
    assert.equal(s.calls[0].headers.Authorization, `Bearer ${KEY}`);
    assert.deepEqual(s.calls[0].body, { provider: "p", endpoint: "e" });
    assert.ok(!("input" in (s.calls[0].body as object)));
  });

  it("keeps body, queryParams and pathParams in their own slots", async () => {
    const s = script([json(run("RUNNING"))]);
    const input = { body: { a: 1 }, queryParams: { q: "x" }, pathParams: { id: "7" } };
    await createMonidClient({ config, fetchImpl: s.fetchImpl }).startRun({ ...base, input });
    assert.deepEqual((s.calls[0].body as { input: unknown }).input, input);
  });

  it("429 on start means nothing ran", async () => {
    const s = script([json({}, 429)]);
    const r = await createMonidClient({ config, fetchImpl: s.fetchImpl }).startRun(base);
    assert.deepEqual(r, { kind: "rate_limited", runCreated: false });
  });

  it("a network failure on start says the run MAY exist and is not retried", async () => {
    const s = script([new TypeError("socket hang up")]);
    const r = await createMonidClient({ config, fetchImpl: s.fetchImpl }).startRun(base);
    assert.deepEqual(r, { kind: "unknown", runCreated: "maybe", status: null });
    assert.equal(s.calls.length, 1);
  });

  it("a 5xx on start is also unknown, a 4xx is a rejection that created nothing", async () => {
    const a = script([json({}, 502)]);
    assert.equal((await createMonidClient({ config, fetchImpl: a.fetchImpl }).startRun(base)).kind, "unknown");
    const b = script([json({ error: "bad input" }, 422)]);
    const r = await createMonidClient({ config, fetchImpl: b.fetchImpl }).startRun(base);
    assert.deepEqual(r, { kind: "rejected", runCreated: false, status: 422, body: { error: "bad input" } });
  });
});

describe("runToCompletion", () => {
  it("polls until COMPLETED, sleeping between polls, with billing units and cost separate from the output", async () => {
    const done = run("COMPLETED", { cost: { value: 0.003, currency: "USD" }, resultCount: 1, providerResponse: { httpStatus: 200 }, output: { any: "payload" } });
    const s = script([json(run("RUNNING")), json(run("RUNNING")), json(done)]);
    const c = clock();
    const r = await createMonidClient({ config, fetchImpl: s.fetchImpl }).runToCompletion({ ...base, maxWaitMs: 60_000, sleep: c.sleep, now: c.now });
    assert.equal(r.kind, "completed");
    if (r.kind !== "completed") return;
    assert.equal(r.billingUnits, 1);
    assert.deepEqual(r.cost, { value: 0.003, currency: "USD" });
    assert.equal(s.calls[1].url, "https://api.example.test/v1/runs/run-1");
    assert.equal(s.calls[1].method, "GET");
    assert.equal(c.sleeps.length, 2);
  });

  it("the client does not interpret provider output: two different shapes come back byte-identical", async () => {
    const shapes: unknown[] = [
      { data: { items: [{ n: 1 }, { n: 2 }, { n: 3 }], cursor: "c" } },
      { billed: 1, company: { name: "Acme" }, posts: [{ url: "u", text: "t" }], search_parameters: {} },
    ];
    for (const output of shapes) {
      const s = script([json(run("COMPLETED", { providerResponse: { httpStatus: 200 }, output }))]);
      const c = clock();
      const r = await createMonidClient({ config, fetchImpl: s.fetchImpl }).runToCompletion({ ...base, maxWaitMs: 1000, sleep: c.sleep, now: c.now });
      assert.equal(r.kind, "completed");
      if (r.kind !== "completed") return;
      assert.equal(JSON.stringify(r.output), JSON.stringify(output));
      assert.ok(!("items" in r));
    }
  });

  it("returns immediately when the start response is already terminal", async () => {
    const s = script([json(run("COMPLETED", { providerResponse: { httpStatus: 200 }, output: { data: { items: [] } } }))]);
    const c = clock();
    const r = await createMonidClient({ config, fetchImpl: s.fetchImpl }).runToCompletion({ ...base, maxWaitMs: 1000, sleep: c.sleep, now: c.now });
    assert.equal(r.kind, "completed");
    assert.equal(s.calls.length, 1);
  });

  it("COMPLETED with a provider 4xx is a provider error with its body, not a result", async () => {
    const s = script([json(run("COMPLETED", { providerResponse: { httpStatus: 404 }, output: { error: "not found" } }))]);
    const c = clock();
    const r = await createMonidClient({ config, fetchImpl: s.fetchImpl }).runToCompletion({ ...base, maxWaitMs: 1000, sleep: c.sleep, now: c.now });
    assert.deepEqual(r, { kind: "provider_error", runId: "run-1", httpStatus: 404, providerBody: { error: "not found" }, billed: false });
  });

  it("BLOCKED is terminal, reports the control, and is never retried", async () => {
    const controls = [{ controlType: "DAILY_SPEND_LIMIT", limit: 1, spent: 1 }];
    const s = script([json(run("BLOCKED", { controls }))]);
    const c = clock();
    const r = await createMonidClient({ config, fetchImpl: s.fetchImpl }).runToCompletion({ ...base, maxWaitMs: 1000, sleep: c.sleep, now: c.now });
    assert.deepEqual(r, { kind: "blocked", runId: "run-1", controls });
    assert.equal(s.calls.length, 1);
    assert.equal(c.sleeps.length, 0);
  });

  it("FAILED, TIMED_OUT and STOPPED are each terminal and distinct", async () => {
    for (const [status, kind] of [["FAILED", "failed"], ["TIMED_OUT", "timed_out"], ["STOPPED", "stopped"]] as const) {
      const s = script([json(run("RUNNING")), json(run(status))]);
      const c = clock();
      const r = await createMonidClient({ config, fetchImpl: s.fetchImpl }).runToCompletion({ ...base, maxWaitMs: 60_000, sleep: c.sleep, now: c.now });
      assert.deepEqual(r, { kind, runId: "run-1", cost: null });
    }
  });

  it("FAILED, TIMED_OUT and STOPPED carry the cost Monid reported, validated, so billing can be observed", async () => {
    for (const [status, kind] of [["FAILED", "failed"], ["TIMED_OUT", "timed_out"], ["STOPPED", "stopped"]] as const) {
      const s = script([json(run(status, { cost: { value: 0.00015, currency: "USD" } }))]);
      const c = clock();
      const r = await createMonidClient({ config, fetchImpl: s.fetchImpl }).runToCompletion({ ...base, maxWaitMs: 1000, sleep: c.sleep, now: c.now });
      assert.deepEqual(r, { kind, runId: "run-1", cost: { value: 0.00015, currency: "USD" } });
    }
    for (const bad of [{ value: null, currency: "USD" }, { value: -1, currency: "USD" }, { value: 1 }, "free"]) {
      const s = script([json(run("FAILED", { cost: bad }))]);
      const c = clock();
      const r = await createMonidClient({ config, fetchImpl: s.fetchImpl }).runToCompletion({ ...base, maxWaitMs: 1000, sleep: c.sleep, now: c.now });
      assert.deepEqual(r, { kind: "failed", runId: "run-1", cost: null }, JSON.stringify(bad));
    }
  });

  it("a 429 while polling keeps polling the same run and never POSTs a second one", async () => {
    const done = run("COMPLETED", { providerResponse: { httpStatus: 200 }, output: { data: { items: [] } } });
    const s = script([json(run("RUNNING")), json({}, 429), json(done)]);
    const c = clock();
    const r = await createMonidClient({ config, fetchImpl: s.fetchImpl }).runToCompletion({ ...base, maxWaitMs: 60_000, sleep: c.sleep, now: c.now });
    assert.equal(r.kind, "completed");
    assert.equal(s.calls.filter((x) => x.method === "POST").length, 1);
  });

  it("at the deadline it reports the run still exists, with its id, and does not start another", async () => {
    const s = script(Array.from({ length: 50 }, () => json(run("RUNNING"))));
    const c = clock();
    const r = await createMonidClient({ config, fetchImpl: s.fetchImpl }).runToCompletion({ ...base, maxWaitMs: 5000, pollIntervalMs: 2000, sleep: c.sleep, now: c.now });
    assert.deepEqual(r, { kind: "deadline", runId: "run-1", runStillExists: true, lastStatus: "RUNNING", sawRateLimit: false });
    assert.equal(s.calls.filter((x) => x.method === "POST").length, 1);
  });

  it("a network error while polling is not fatal: the run exists, so it polls again", async () => {
    const done = run("COMPLETED", { providerResponse: { httpStatus: 200 }, output: { data: { items: [] } } });
    const s = script([json(run("RUNNING")), new TypeError("reset"), json(done)]);
    const c = clock();
    const r = await createMonidClient({ config, fetchImpl: s.fetchImpl }).runToCompletion({ ...base, maxWaitMs: 60_000, sleep: c.sleep, now: c.now });
    assert.equal(r.kind, "completed");
  });

  it("a 5xx while polling is retried on the same run, never turned into a new start", async () => {
    const done = run("COMPLETED", { providerResponse: { httpStatus: 200 }, output: { data: { items: [] } } });
    const s = script([json(run("RUNNING")), json({}, 503), json(done)]);
    const c = clock();
    const r = await createMonidClient({ config, fetchImpl: s.fetchImpl }).runToCompletion({ ...base, maxWaitMs: 60_000, sleep: c.sleep, now: c.now });
    assert.equal(r.kind, "completed");
    assert.equal(s.calls.filter((x) => x.method === "POST").length, 1);
  });

  it("an unrecognised status is not treated as finished", async () => {
    const s = script([json(run("SOMETHING_NEW")), json(run("SOMETHING_NEW"))]);
    const c = clock();
    const r = await createMonidClient({ config, fetchImpl: s.fetchImpl }).runToCompletion({ ...base, maxWaitMs: 2500, pollIntervalMs: 2000, sleep: c.sleep, now: c.now });
    assert.equal(r.kind, "deadline");
  });

  it("start failures pass through without a runId", async () => {
    const s = script([json({}, 429)]);
    const c = clock();
    const r = await createMonidClient({ config, fetchImpl: s.fetchImpl }).runToCompletion({ ...base, maxWaitMs: 1000, sleep: c.sleep, now: c.now });
    assert.equal(r.kind, "rate_limited");
    assert.equal(r.runId, undefined);
  });
});

describe("completed runs that prove nothing", () => {
  const go = async (r: Response) => {
    const s = script([r]);
    const c = clock();
    return createMonidClient({ config, fetchImpl: s.fetchImpl }).runToCompletion({ ...base, maxWaitMs: 1000, sleep: c.sleep, now: c.now });
  };

  it("COMPLETED with no output is completed_unclear, never a completed with nothing in it", async () => {
    for (const body of [run("COMPLETED", { providerResponse: { httpStatus: 200 } }), run("COMPLETED", { providerResponse: { httpStatus: 200 }, output: null })]) {
      const r = await go(json(body));
      assert.equal(r.kind, "completed_unclear");
      assert.equal(r.kind === "completed_unclear" && r.reason, "no_output");
    }
  });

  it("COMPLETED with no provider status is completed_unclear even when output exists", async () => {
    const r = await go(json(run("COMPLETED", { output: { posts: [1] } })));
    assert.deepEqual(r, { kind: "completed_unclear", reason: "no_provider_status", runId: "run-1", output: { posts: [1] }, billingUnits: null, cost: null });
  });

  it("a provider status plus an output is a plain completed", async () => {
    assert.equal((await go(json(run("COMPLETED", { providerResponse: { httpStatus: 200 }, output: [] })))).kind, "completed");
  });
});

describe("timeouts", () => {
  const hang = (okAfterMs: number) => ((async (_url: string, init: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      if (!init.signal) return void setTimeout(() => resolve(json(run("RUNNING"))), okAfterMs); // no signal: nothing bounds the hang
      init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "TimeoutError")));
    })) as unknown as FetchLike);

  it("every request carries an abort signal", async () => {
    const s = script([json(run("RUNNING"))]);
    await createMonidClient({ config, fetchImpl: s.fetchImpl }).startRun(base);
    assert.ok(s.calls[0].signal instanceof AbortSignal);
  });

  it("a timeout on start is unknown/maybe, like a network error", async () => {
    const r = await createMonidClient({ config, fetchImpl: hang(200), timeoutMs: 10 }).startRun(base);
    assert.deepEqual(r, { kind: "unknown", runCreated: "maybe", status: null });
  });

  it("a timeout while polling asks again on the same run and never starts another", async () => {
    let posts = 0;
    let gets = 0;
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      if (init.method === "POST") { posts++; return json(run("RUNNING")); }
      gets++;
      if (gets === 1) {
        // Without a signal nothing would end this request: fall back to a late answer so the test fails instead of hanging.
        if (!init.signal) return new Promise<Response>((resolve) => setTimeout(() => resolve(json(run("RUNNING"))), 100));
        return new Promise<Response>((_, rej) => init.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "TimeoutError"))));
      }
      return json(run("COMPLETED", { providerResponse: { httpStatus: 200 }, output: {} }));
    }) as unknown as FetchLike;
    const c = clock();
    const r = await createMonidClient({ config, fetchImpl, timeoutMs: 10 }).runToCompletion({ ...base, maxWaitMs: 60_000, sleep: c.sleep, now: c.now });
    assert.equal(r.kind, "completed");
    assert.equal(posts, 1);
    assert.equal(gets, 2, "the hung poll was cut off by the timeout, not answered late");
  });
});

describe("free reads", () => {
  it("getBalance returns the wallet balance", async () => {
    const s = script([json({ balance: { value: 12.5, currency: "USD" }, held: {}, topup: {} })]);
    const r = await createMonidClient({ config, fetchImpl: s.fetchImpl }).getBalance();
    assert.deepEqual(r, { ok: true, value: { value: 12.5, currency: "USD" } });
    assert.equal(s.calls[0].url, "https://api.example.test/v1/wallet/balance");
  });

  it("getUsage sends the range and returns totals", async () => {
    const s = script([json({ range: "7d", to: "2026-12-21", totals: { runs: 4, cost: 0.0123 } })]);
    const r = await createMonidClient({ config, fetchImpl: s.fetchImpl }).getUsage("7d");
    assert.deepEqual(r, { ok: true, value: { runs: 4, cost: 0.0123, to: "2026-12-21" } });
    assert.equal(s.calls[0].url, "https://api.example.test/v1/usage?range=7d");
  });

  it("a failed read says so instead of returning zeros", async () => {
    const a = script([json({}, 500)]);
    assert.deepEqual(await createMonidClient({ config, fetchImpl: a.fetchImpl }).getUsage("7d"), { ok: false, status: 500 });
    const b = script([new TypeError("down")]);
    assert.deepEqual(await createMonidClient({ config, fetchImpl: b.fetchImpl }).getBalance(), { ok: false, status: null });
    const c = script([json({ unexpected: true })]);
    assert.equal((await createMonidClient({ config, fetchImpl: c.fetchImpl }).getUsage("7d")).ok, false);
  });

  it("usage bodies that carry no readable cost are a failed read, never a zero", async () => {
    for (const totals of [{ runs: 1, cost: null }, { runs: 1 }, { runs: 1, cost: "" }, { runs: 1, cost: "abc" }, { runs: 1, cost: -1 }, null]) {
      const s = script([json({ to: "2026-12-31", totals })]);
      assert.deepEqual(await createMonidClient({ config, fetchImpl: s.fetchImpl }).getUsage("month"), { ok: false, status: 200 }, JSON.stringify(totals));
    }
  });

  it("a string cost is normalised to a number and a missing `to` becomes null", async () => {
    const s = script([json({ totals: { runs: 1, cost: "0.5" } })]);
    assert.deepEqual(await createMonidClient({ config, fetchImpl: s.fetchImpl }).getUsage("month"), { ok: true, value: { runs: 1, cost: 0.5, to: null } });
  });
});

describe("resumeRun", () => {
  it("reads a run with ONE GET and never starts one", async () => {
    const s = script([json(run("COMPLETED", { providerResponse: { httpStatus: 200 }, output: { x: 1 } }))]);
    const out = await createMonidClient({ config, fetchImpl: s.fetchImpl }).resumeRun("run-1");
    assert.equal(out.kind, "completed");
    assert.deepEqual(s.calls.map((c) => c.method), ["GET"]);
  });

  for (const [name, step] of [["a dropped connection", new Error("net")], ["a 500", json({}, 500)], ["a 429", json({}, 429)], ["a still-running run", json(run("RUNNING"))], ["an unreadable body", json({ nope: true })]] as const) {
    it(`${name} is pending with the same run id, not a failure`, async () => {
      const out = await createMonidClient({ config, fetchImpl: script([step]).fetchImpl }).resumeRun("run-1");
      assert.deepEqual(out, { kind: "pending", runId: "run-1" });
    });
  }

  it("a 404 is poll_failed: the run is gone", async () => {
    const out = await createMonidClient({ config, fetchImpl: script([json({}, 404)]).fetchImpl }).resumeRun("run-1");
    assert.deepEqual(out, { kind: "poll_failed", runId: "run-1", status: 404 });
  });
});

describe("onStart", () => {
  it("fires with the run id after the start and before the first poll", async () => {
    const s = script([json(run("RUNNING")), json(run("COMPLETED", { providerResponse: { httpStatus: 200 }, output: {} }))]);
    const events: string[] = [];
    const c = clock();
    await createMonidClient({ config, fetchImpl: s.fetchImpl }).runToCompletion({ ...base, maxWaitMs: 60_000, now: c.now, sleep: async (ms) => { events.push(`sleep`); await c.sleep(ms); }, onStart: async (id) => { events.push(`onStart:${id}:calls=${s.calls.length}`); } });
    assert.deepEqual(events, ["onStart:run-1:calls=1", "sleep"]);
  });

  it("a throwing onStart propagates and the run is never polled", async () => {
    const s = script([json(run("RUNNING"))]);
    await assert.rejects(createMonidClient({ config, fetchImpl: s.fetchImpl }).runToCompletion({ ...base, maxWaitMs: 60_000, sleep: async () => {}, onStart: async () => { throw new Error("cannot persist"); } }), /cannot persist/);
    assert.equal(s.calls.length, 1);
  });
});
