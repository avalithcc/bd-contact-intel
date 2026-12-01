/**
 * A wall-clock bound for work a serverless function must not outlive.
 *
 * Deliberately its own module with NO imports: `src/lib/hiring/discovery.ts`
 * pulls in `@/db`, which throws when DATABASE_URL is unset and otherwise opens
 * a client against whatever that variable points at — so a unit test of this
 * helper could not live next to it without either failing to import or
 * connecting to production. Same treatment as the other pure helpers here
 * (markets.ts, classify.ts, openPosting.ts).
 */

/** Returned by `withBudget` when the budget ran out before the work finished. */
export const OUT_OF_TIME = Symbol("out-of-time");

/**
 * `setTimeout` stores its delay as a signed 32-bit int. A larger value
 * overflows and fires on the NEXT TICK instead of later, which would turn a
 * generous budget into an instant OUT_OF_TIME — the exact silent failure this
 * module exists to prevent, inverted. `scripts/discover-backlog.ts` already
 * passes an hour, so a caller reaching for "effectively no limit" is a real
 * possibility rather than a hypothetical.
 */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * Resolves with `work`'s value, or with OUT_OF_TIME once `ms` has passed —
 * whichever happens first.
 *
 * WHY THIS EXISTS. `runDiscovery`'s deadline used to be a gate BETWEEN
 * companies (`if (Date.now() >= deadline) break`), which bounds how many
 * companies a run starts but not how long any one of them may take. A single
 * company runs up to 3 slug rounds and every fetch underneath carries
 * `AbortSignal.timeout(15_000)` (see src/lib/hiring/{lever,greenhouse,ashby,
 * smartrecruiters,recruitee,teamtailor}.ts), so one company can legitimately
 * burn 45s. A company that started just under the 50s deadline therefore ran
 * past the route's `maxDuration` of 60 and the function was HARD-KILLED, so
 * neither the success nor the error path ever wrote `finished_at` — the run row
 * stayed at "0 probed, 0 hits" forever while the probes it had already written
 * were real. Measured 2026-12-01: the 12:00 run probed 9 companies and found
 * Lean Tech's board, and Vercel logged "Vercel Runtime Timeout Error: Task
 * timed out after 60 seconds" at 12:01:02.977Z. 9 of 173 runs all-time are
 * stuck the same way, every one of them a run that had real work to do.
 *
 * Racing each company against the budget that is actually left bounds the part
 * that could overrun — the probe's HTTP work — rather than merely gating it, so
 * the run always reaches its own bookkeeping. It does NOT bound everything the
 * loop does: `recordProbe`'s single upsert runs unbudgeted after a probe wins,
 * as it always did. That is a ~270ms indexed write against the 10s left between
 * the 50s deadline and the route's 60s `maxDuration`, so it is covered by
 * headroom rather than by a timeout.
 *
 * The abandoned work is NOT cancelled — this helper takes a promise, not an
 * AbortSignal, so its fetches keep running until the function exits. That is
 * acceptable for discovery specifically: a probe only writes on a hit
 * (`upsertBoardCandidate`, an upsert), and an abandoned company gets no
 * `company_probe` row, so the next run simply looks at it again.
 *
 * `Promise.race` attaches a handler to `work`, so a rejection arriving after
 * the budget won has already been handled and cannot surface as an unhandled
 * rejection — which matters here, since an unhandled rejection is the same
 * class of silent process death this helper exists to stop.
 */
export function withBudget<T>(work: Promise<T>, ms: number): Promise<T | typeof OUT_OF_TIME> {
  if (ms <= 0) return Promise.resolve(OUT_OF_TIME);
  const delay = Math.min(ms, MAX_TIMER_MS);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<typeof OUT_OF_TIME>((resolve) => {
    timer = setTimeout(() => resolve(OUT_OF_TIME), delay);
  });
  // clearTimeout matters in a serverless function: a pending timer keeps the
  // invocation alive after the work it was guarding is already done.
  return Promise.race([work, budget]).finally(() => clearTimeout(timer));
}
