/**
 * `withBudget` is the bound that keeps a discovery run inside its own wall
 * clock. Before it existed, `runDiscovery`'s deadline was a gate between
 * companies, so one company — up to 3 slug rounds, each fetch carrying
 * `AbortSignal.timeout(15_000)`, i.e. 45s of legitimate worst case — could
 * start just under the 50s deadline and run past the route's `maxDuration` of
 * 60. Vercel then HARD-KILLED the function, so neither the success nor the
 * error path wrote `finished_at` and the run row read "0 probed, 0 hits"
 * forever while its probes had really happened (observed 2026-12-01 12:01:02Z,
 * "Task timed out after 60 seconds"; 9 of 173 runs all-time).
 *
 * WHAT THIS FILE CANNOT TEST: the hard kill itself. It arrives from outside the
 * process, so nothing in-process can reproduce it — only the bound that keeps
 * the process from getting there is testable, and that bound is this helper.
 * tests/db/discoveryRunFinalizes.test.ts covers the other half, that a run
 * whose budget is gone still writes its own bookkeeping.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { OUT_OF_TIME, withBudget } from "@/lib/hiring/budget";

/**
 * A timer the test AWAITS, so it must keep the event loop alive. An earlier
 * version called `.unref()` on every timer here to stop a 5s one holding the
 * file open — and that cancelled two tests on Node 22 while passing on Node 24,
 * because an unref'd timer lets the process exit out from under a test that is
 * still waiting on it (`failureType: 'cancelledByParent'`). Only work that is
 * MEANT to be abandoned gets `unref`; see `abandoned` below.
 */
const after = <T,>(ms: number, value: T) => new Promise<T>((r) => setTimeout(() => r(value), ms));

/**
 * Work the budget is expected to abandon. Nothing ever awaits its result, so
 * `unref` is correct here and is what keeps the file from idling for its full
 * duration after the assertions are done.
 */
const abandoned = <T,>(ms: number, value: T) =>
  new Promise<T>((r) => {
    setTimeout(() => r(value), ms).unref();
  });

const isOutOfTime = (v: unknown) => v === OUT_OF_TIME;

test("work that finishes inside the budget resolves with its own value", async () => {
  assert.equal(await withBudget(after(1, "done"), 1_000), "done");
});

test("a falsy result is passed through, not mistaken for a timeout", async () => {
  // probeCompany resolves `false` on a miss, which is the common case: a helper
  // that conflated false with "no time left" would stop every run on its first
  // company that has no job board.
  assert.equal(await withBudget(after(1, false), 1_000), false);
  assert.equal(await withBudget(Promise.resolve(0), 1_000), 0);
});

test("work slower than the budget yields OUT_OF_TIME instead of waiting for it", async () => {
  const started = Date.now();
  const result = await withBudget(abandoned(5_000, "too late"), 20);
  assert.ok(isOutOfTime(result), `expected OUT_OF_TIME, got ${String(result)}`);
  // The point of the helper: it returns on the budget, not on the work.
  assert.ok(Date.now() - started < 1_000, "must not have waited for the slow work");
});

test("a budget of zero or less yields OUT_OF_TIME", async () => {
  // `remaining` is computed as `deadline - Date.now()`, so a run that is
  // already past its deadline hands this helper a non-positive number.
  assert.ok(isOutOfTime(await withBudget(abandoned(5_000, "x"), 0)));
  assert.ok(isOutOfTime(await withBudget(abandoned(5_000, "x"), -1)));
});

test("a budget past setTimeout's 32-bit limit is clamped, not fired immediately", async () => {
  // Unclamped, setTimeout overflows and fires on the next tick, so "effectively
  // no limit" would become an instant OUT_OF_TIME — this module's own failure
  // mode, inverted. scripts/discover-backlog.ts already passes an hour.
  //
  // The work must take clearly LONGER than a tick or this proves nothing: with
  // a 1ms work timer both timers land in the same millisecond and the work wins
  // on scheduling order alone, which is how an earlier version of this test
  // passed with the clamp deleted.
  assert.equal(await withBudget(after(60, "done"), 2_147_483_648), "done");
  assert.equal(await withBudget(after(60, "done"), Number.MAX_SAFE_INTEGER), "done");
});

test("work that rejects inside the budget still rejects, it is not swallowed", async () => {
  // The run loop's catch counts the company as probed; it can only do that if
  // the rejection actually reaches it.
  await assert.rejects(withBudget(Promise.reject(new Error("boom")), 1_000), /boom/);
});

test("a rejection arriving AFTER the budget expired does not become unhandled", async () => {
  // This is the failure this helper exists to prevent, one layer down: an
  // unhandled rejection kills the process exactly as the timeout did, and the
  // run row would stay unfinished again. Promise.race has already attached a
  // handler to the abandoned work, so the late rejection is handled and ignored.
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    const slowFailure = new Promise((_, reject) => setTimeout(() => reject(new Error("late")), 30));
    assert.ok(isOutOfTime(await withBudget(slowFailure, 5)));
    // Past the rejection, plus a turn for the unhandled-rejection check to fire.
    await after(80, null);
    assert.deepEqual(unhandled, [], "the abandoned work's rejection must not surface");
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("the timer is cleared, so a finished run is not held open by it", async () => {
  // In a serverless function a pending timer keeps the invocation alive after
  // the work it guarded is already done.
  //
  // Measured with process.getActiveResourcesInfo(), NOT process._getActiveHandles():
  // the latter does not list timers at all, so an earlier version of this test
  // passed with `clearTimeout` deleted from the helper. Verified by deleting it
  // again — this version fails.
  const timeouts = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
  const before = timeouts();
  await withBudget(Promise.resolve("fast"), 60_000);
  assert.equal(timeouts(), before, "a 60s timer was left pending after the work resolved");
});
