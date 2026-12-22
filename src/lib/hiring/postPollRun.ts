/**
 * DB-FREE ON PURPOSE, like src/lib/tenders/portalRun.ts and src/lib/prospecting/cronRun.ts: importing `@/db` here makes loading the
 * module throw without a DATABASE_URL, and the unit test only looks green when one happens to be set. The wiring is in postPollRunDeps.ts.
 *
 * The run behind /api/hiring/post-poll: read each due leader's recent LinkedIn posts through Monid, judge them, record the ones the person
 * wrote themselves as signals, report the rest as discovery leads.
 *
 * PACING IS THE REFRESH WINDOW, NOT THE SPEND CAP. The sweep covers the full population (5546 people measured). With a 30-day window the
 * first pass drains the backlog, then only 5546 / 30 = ~185 people a day fall due: 5546 people x $0.003 a call / 30 days = ~$16.64 a month
 * on its own. A calendar-month cap cannot be the throttle (hit on the 3rd it stops the flow for 27 days); it is the BACKSTOP.
 *
 * TIMING. The route has maxDuration 300 (like hiring/sync). The deadline is checked only BEFORE starting a person (see
 * src/lib/hiring/syncQueue.ts), so one person in flight always runs to completion. Worst case for one person:
 *   Monid wait    60s  maxWaitMs, counted from before startRun
 * + last poll     30s  (the client timeout; the deadline is read before each poll, so one poll can outlive it) + 2s poll interval
 * + judge call    45s  (aborted by the deps; the model has no other bound)
 * + writes         3s
 * = ~140s. POST_POLL_BUDGET_MS = 140s, so the latest a person can start is 140s and the latest the run can end is ~280s < 300s.
 * A paid run that outlives maxWaitMs is NOT lost: its id is persisted as pending_run_id and the next pass resumes it with getRun.
 *
 * SERIAL, ON PURPOSE. The spend guard (monid/spend.ts) is soft: it reads spend before a run, cannot see runs in flight, and the usage
 * endpoint lags ~5s. Only serial processing bounds the overshoot to about one run's cost; a parallel burst is bounded by the wallet alone.
 * Never run two Monid calls concurrently.
 */
import { NextResponse } from "next/server";
import { isValidBearer } from "@/lib/cronAuth";
import type { JudgeResult, PostToJudge } from "@/lib/hiring/postJudge";
import { buildPostSignalRows, type JudgedPost, type PostLead } from "@/lib/hiring/postPoll";
import type { NewSignal } from "@/db/schema";

export const POST_POLL_BUDGET_MS = 140_000;
/** A DURATION handed to runToCompletion as `maxWaitMs` (never an instant). */
export const POST_POLL_MAX_WAIT_MS = 60_000;
export const POST_POLL_REFRESH_HOURS = 720;
/** People read per run; the budget is the real limit (a run is typically ~5s). */
export const POST_POLL_MAX_PER_RUN = 40;
/** Posts requested per person. */
export const POST_POLL_POSTS_LIMIT = 10;
/**
 * Circuit breaker. Halts the sweep after this many CONSECUTIVE read errors (a read that returned posts, even none, resets it). It exists
 * because a systematic fault (ploid changes its shape, a run kind that keeps failing) would otherwise bill the whole population: every
 * person is paid for, fails, and is stamped done for 30 days with nothing recorded, and only the monthly cap would stop it.
 */
export const POST_POLL_MAX_CONSECUTIVE_ERRORS = 5;

/**
 * A paid run was created but its id could NOT be recorded (the database is unreachable). Creating more paid runs would bill people we
 * cannot track, so the sweep HALTS on this. `runId` is logged by whoever throws it, so the money is traceable from the logs.
 */
export class PaidRunUnrecordedError extends Error {
  constructor(readonly runId: string, cause: unknown) {
    super(`paid run ${runId} was created but its id could not be recorded: ${cause instanceof Error ? cause.message : String(cause)}`.slice(0, 300));
  }
}

export interface DuePerson {
  personId: string;
  profileKey: string;
  /** A paid run still finishing server-side: resume it, never start another. */
  pendingRunId: string | null;
}
/**
 * A Monid run completes in 1 to 120 seconds, so a "pending" run that still cannot be read a day later is not pending, it is lost.
 * Pending-first ordering would otherwise let a person whose run can never be read sort first on every pass and crowd out everyone.
 */
export const POST_POLL_PENDING_ABANDON_HOURS = 24;

/**
 * Past the cutoff the pending id is dropped (the person is polled fresh, and that outcome's save overwrites the stale id). The age is
 * `polled_at`, which the onStart save stamps when the run is created. Returns new objects; never mutates `rows`.
 */
export function abandonStalePending(rows: readonly (DuePerson & { polledAt: Date | null })[], nowMs: number): DuePerson[] {
  const cutoff = nowMs - POST_POLL_PENDING_ABANDON_HOURS * 3_600_000;
  return rows.map(({ personId, profileKey, pendingRunId, polledAt }) => ({
    personId,
    profileKey,
    pendingRunId: pendingRunId !== null && polledAt !== null && polledAt.getTime() >= cutoff ? pendingRunId : null,
  }));
}

export interface RawPost {
  postUrl: string;
  text: string;
}
/** What reading one person's posts came to. `pending` and `posts` carry the id of a run that is already billed. */
export type FetchOutcome =
  | { kind: "posts"; posts: RawPost[]; runId: string; message?: never }
  | { kind: "pending"; runId: string; message?: never }
  | { kind: "error"; message: string; runId?: never }
  /** Stop the whole sweep (rate limited, blocked by a workspace control); this person stays due. */
  | { kind: "halt"; message: string; runId?: never };

export interface PollOutcomeRow {
  personId: string;
  pendingRunId: string | null;
  pollError: string | null;
}

export interface PostPollRunDeps {
  clock: () => number;
  /** Config gate plus the spend guard, called ONCE before the sweep. */
  gate: () => Promise<{ ok: true } | { ok: false; reason: string }>;
  selectDue: (limit: number, refreshHours: number) => Promise<{ rows: DuePerson[]; total: number }>;
  /** Must not throw; a throw is still handled as that person's failure. */
  fetchPosts: (person: DuePerson) => Promise<FetchOutcome>;
  judge: (posts: PostToJudge[]) => Promise<JudgeResult>;
  recordSignals: (rows: readonly NewSignal[]) => Promise<number>;
  /** Persists one person's discovery leads, returning how many were new. May throw: the run absorbs it (see settle). */
  recordLeads: (foundViaPersonId: string, leads: readonly PostLead[]) => Promise<number>;
  /** REPLACES the stored pending_run_id and error whole: pass the id back whenever a run is still unread. */
  saveOutcome: (outcome: PollOutcomeRow, at: Date) => Promise<void>;
}

export type PostPollSummary =
  | { status: "refused"; reason: string }
  | {
      status: "ok";
      attempted: number;
      postsSeen: number;
      hiringPosts: number;
      /** Posts the judge gave no verdict: NOT "not hiring". */
      unjudged: number;
      signalsNew: number;
      /** Discovery leads stored for the first time, and leads whose write failed (still in the logs). */
      leadsNew: number;
      leadsUnsaved: number;
      leads: Pick<PostLead, "postUrl" | "authorship" | "authorSlug" | "reason">[];
      pending: number;
      failed: number;
      stoppedEarly: boolean;
      haltReason: string | null;
      leftForNextRun: number;
    };

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 200);

/** The summary lives only in an HTTP response pg_net purges within hours, so it is also written to the logs. */
export async function runPostPoll(deps: PostPollRunDeps): Promise<PostPollSummary> {
  // Taken BEFORE the gate: its usage read can take up to the 30s client timeout, which the 300s route limit must also cover.
  const deadline = deps.clock() + POST_POLL_BUDGET_MS;
  const summary = await sweep(deps, deadline);
  const { leads, ...rest } = summary.status === "ok" ? summary : { ...summary, leads: [] };
  console.log("post-poll summary", JSON.stringify(rest));
  for (const lead of leads) console.log("post-poll lead", JSON.stringify(lead));
  return summary;
}

async function sweep(deps: PostPollRunDeps, deadline: number): Promise<PostPollSummary> {
  const gate = await deps.gate();
  if (!gate.ok) return { status: "refused", reason: gate.reason };
  const { rows, total } = await deps.selectDue(POST_POLL_MAX_PER_RUN, POST_POLL_REFRESH_HOURS);
  const s = { attempted: 0, postsSeen: 0, hiringPosts: 0, unjudged: 0, signalsNew: 0, leadsNew: 0, leadsUnsaved: 0, pending: 0, failed: 0 };
  const leads: Extract<PostPollSummary, { status: "ok" }>["leads"] = [];
  let stoppedEarly = false;
  let haltReason: string | null = null;
  let consecutiveErrors = 0;

  for (const person of rows) {
    if (deps.clock() >= deadline) {
      stoppedEarly = true;
      break;
    }
    let fetched: FetchOutcome;
    try {
      fetched = await deps.fetchPosts(person);
    } catch (err) {
      if (err instanceof PaidRunUnrecordedError) {
        console.error("post-poll HALT: paid run not recorded", err.runId);
        haltReason = "paid_run_unrecorded";
        break;
      }
      // A throw must not drop a run id we already hold: the next pass resumes it for free.
      fetched = person.pendingRunId !== null ? { kind: "pending", runId: person.pendingRunId } : { kind: "error", message: messageOf(err) };
    }
    if (fetched.kind === "halt") {
      haltReason = fetched.message;
      break;
    }
    s.attempted++;
    if (fetched.kind === "error") consecutiveErrors++;
    else if (fetched.kind === "posts") consecutiveErrors = 0;
    const outcome = await settle(deps, person, fetched, s, leads);
    try {
      await deps.saveOutcome(outcome, new Date(deps.clock()));
    } catch (err) {
      // Log it: a swallowed save is indistinguishable from a quiet success, and when the outcome carried a pending run id
      // this line is the only record that a PAID run went unrecorded for this person.
      console.error(`post-poll: outcome save failed, person ${person.personId}, pending run ${outcome.pendingRunId ?? "none"}: ${messageOf(err)}`);
      s.failed++;
    }
    if (consecutiveErrors >= POST_POLL_MAX_CONSECUTIVE_ERRORS) {
      haltReason = "consecutive_errors";
      break;
    }
  }
  return { status: "ok", ...s, leads, stoppedEarly, haltReason, leftForNextRun: Math.max(0, total - s.attempted) };
}

/** Turns one fetch outcome into the row to store, judging and recording signals on the way. Never throws. */
async function settle(deps: PostPollRunDeps, person: DuePerson, fetched: Exclude<FetchOutcome, { kind: "halt" }>, s: { postsSeen: number; hiringPosts: number; unjudged: number; signalsNew: number; leadsNew: number; leadsUnsaved: number; pending: number; failed: number }, leads: Extract<PostPollSummary, { status: "ok" }>["leads"]): Promise<PollOutcomeRow> {
  if (fetched.kind === "pending") {
    s.pending++;
    return { personId: person.personId, pendingRunId: fetched.runId, pollError: null };
  }
  if (fetched.kind === "error") {
    s.failed++;
    return { personId: person.personId, pendingRunId: null, pollError: fetched.message };
  }
  try {
    const toJudge = fetched.posts.map((p, id) => ({ id, text: p.text }));
    const judged = await deps.judge(toJudge);
    // Nothing judged although something was sendable (a judge timeout or outage): the paid read is not a clean "no hiring posts".
    // Keep the run id so the next pass re-reads it for free and retries the judging; abandonStalePending bounds the retries.
    if (toJudge.some((p) => p.text.trim() !== "") && judged.verdicts.size === 0) {
      s.failed++;
      return { personId: person.personId, pendingRunId: fetched.runId, pollError: "unjudged" };
    }
    const hiring: JudgedPost[] = [];
    fetched.posts.forEach((p, id) => {
      const verdict = judged.verdicts.get(id);
      if (verdict?.relevant) hiring.push({ postUrl: p.postUrl, text: p.text, reason: verdict.reason });
    });
    // Own posts only become signals; the rest are reported, never recorded and never dropped.
    const plan = buildPostSignalRows(person.personId, person.profileKey, hiring);
    s.signalsNew += await deps.recordSignals(plan.rows);
    s.postsSeen += fetched.posts.length;
    s.hiringPosts += hiring.length;
    s.unjudged += judged.unjudged.length;
    for (const l of plan.leads) leads.push({ postUrl: l.postUrl, authorship: l.authorship, authorSlug: l.authorSlug, reason: l.reason });
    // Its OWN try/catch, after the signals are stored: a failed lead write must not reach the catch below, which would turn a clean paid
    // read into a retry (pending run id + error) and re-judge it every pass (a missing table would re-poll everyone). The leads are
    // still in the logs; the next poll of this person is 30 days away, so the count is how a lost write is noticed.
    if (plan.leads.length > 0) {
      try {
        s.leadsNew += await deps.recordLeads(person.personId, plan.leads);
      } catch (err) {
        s.leadsUnsaved += plan.leads.length;
        console.error(`post-poll: lead save failed, person ${person.personId}, ${plan.leads.length} lead(s): ${messageOf(err)}`);
      }
    }
    return { personId: person.personId, pendingRunId: null, pollError: null };
  } catch (err) {
    // The run is paid and its output is lost to us: keep its id so the next pass re-reads it with getRun instead of buying it again.
    s.failed++;
    return { personId: person.personId, pendingRunId: fetched.runId, pollError: messageOf(err) };
  }
}

/** Auth first: a wrong or missing bearer gets a 401 and `run` is never called. */
export async function handlePostPollRequest(request: Request, o: { secret: string | undefined; enabled?: boolean; run: () => Promise<PostPollSummary> }): Promise<Response> {
  if (!isValidBearer(request.headers.get("authorization"), o.secret)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!(o.enabled ?? true)) return NextResponse.json({ status: "disabled" });
  return NextResponse.json(await o.run());
}
