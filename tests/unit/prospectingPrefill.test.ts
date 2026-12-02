import assert from "node:assert/strict";
import { test } from "node:test";
import { PREFILL_BUDGET_MS, prefillCompanies } from "../../src/lib/prospecting/prefill";

/** A clock the fill itself advances, like real fetches do. */
function world(costMs: number) {
  let t = 0;
  const filled: string[] = [];
  return { clock: () => t, filled, fill: async (k: string) => { filled.push(k); t += costMs; } };
}

test("the deadline is checked before each company and the one in flight completes (catches a check inside, or none)", async () => {
  const w = world(5_000);
  const s = await prefillCompanies(["a", "b", "c", "d"], w.fill, 12_000, w.clock);
  // a: 0->5s, b: 5->10s, c starts at 10s < 12s and finishes at 15s (past the slice), d is refused at 15s.
  assert.deepEqual(w.filled, ["a", "b", "c"]);
  assert.deepEqual(s, { filled: 3, failed: 0, skippedForTime: 1 });
});

test("an exhausted slice fills nothing further and counts every skipped company (catches a counter that stops at the first)", async () => {
  const w = world(0);
  const s = await prefillCompanies(["a", "b", "c"], w.fill, 0, w.clock);
  assert.deepEqual(w.filled, []);
  assert.deepEqual(s, { filled: 0, failed: 0, skippedForTime: 3 });
});

test("a duplicate company key is filled once (catches iterating the raw list)", async () => {
  const w = world(1);
  const s = await prefillCompanies(["a", "b", "a", "a"], w.fill, PREFILL_BUDGET_MS, w.clock);
  assert.deepEqual(w.filled, ["a", "b"]);
  assert.equal(s.filled, 2);
});

test("a failing fill is counted and the next company still runs (catches an uncaught throw ending the phase)", async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    const seen: string[] = [];
    const s = await prefillCompanies(["a", "b"], async (k) => { seen.push(k); if (k === "a") throw new Error("db"); }, PREFILL_BUDGET_MS, () => 0);
    assert.deepEqual(seen, ["a", "b"]);
    assert.deepEqual(s, { filled: 1, failed: 1, skippedForTime: 0 });
  } finally {
    console.error = quiet;
  }
});
