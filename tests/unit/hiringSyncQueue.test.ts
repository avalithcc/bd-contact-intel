import assert from "node:assert/strict";
import { test } from "node:test";
import { ATS_SYNC_BUDGET_MS, SYNC_DELAY_MS, runSyncQueue } from "../../src/lib/hiring/syncQueue";

const keys = ["a", "b", "c", "d", "e"];
const load = async () => keys.map((k) => ({ k }));

test("stops before starting a company once the deadline has passed, and counts the ones never reached", async () => {
  let clock = 0;
  const started: string[] = [];
  const out = await runSyncQueue({
    load,
    now: () => clock,
    deadlineMs: 100,
    delayMs: 0,
    syncOne: async (c) => {
      started.push(c.k);
      clock += 40; // each company takes 40ms: starts at 0, 40, 80, then 120 >= 100
      return c.k;
    },
  });
  assert.deepEqual(started, ["a", "b", "c"]);
  assert.deepEqual(out.results, ["a", "b", "c"]);
  assert.equal(out.skipped, 2);
  assert.equal(out.truncated, true);
});

test("a company in flight when the deadline passes still runs to completion", async () => {
  let clock = 0;
  let finished = false;
  const out = await runSyncQueue({
    load,
    now: () => clock,
    deadlineMs: 10,
    delayMs: 0,
    syncOne: async (c) => {
      clock += 1000; // deadline passes DURING this company
      await Promise.resolve();
      if (c.k === "a") finished = true;
      return c.k;
    },
  });
  assert.equal(finished, true);
  assert.deepEqual(out.results, ["a"]);
  assert.equal(out.skipped, 4);
});

test("with a generous deadline nothing is skipped and the run is not truncated", async () => {
  const out = await runSyncQueue({ load, now: () => 0, deadlineMs: 1_000_000, delayMs: 0, syncOne: async (c) => c.k });
  assert.deepEqual(out.results, keys);
  assert.equal(out.skipped, 0);
  assert.equal(out.truncated, false);
});

test("the default deadline is now plus the ATS budget", async () => {
  let clock = 5_000;
  const out = await runSyncQueue({
    load,
    now: () => clock,
    delayMs: 0,
    syncOne: async (c) => {
      clock += ATS_SYNC_BUDGET_MS / 2; // starts at 5000, 120000, 235000; the deadline is 235000
      return c.k;
    },
  });
  assert.deepEqual(out.results, ["a", "b"]);
  assert.equal(out.truncated, true);
});

test("sleeps delayMs after each company that ran, and not for companies skipped by the deadline", async () => {
  let clock = 0;
  const slept: number[] = [];
  await runSyncQueue({
    load,
    now: () => clock,
    deadlineMs: 15,
    delayMs: 200,
    syncOne: async (c) => {
      clock += 10; // starts at 0, 10, then 20 >= 15
      return c.k;
    },
    sleep: async (ms) => void slept.push(ms),
  });
  assert.deepEqual(slept, [200, 200]);
});

test("the budget and the politeness delay are pinned to their documented values", () => {
  assert.equal(ATS_SYNC_BUDGET_MS, 215_000);
  assert.equal(SYNC_DELAY_MS, 200);
});

test("the deadline is measured from after load(), so loading time is not charged to the budget", async () => {
  let clock = 0;
  const out = await runSyncQueue({
    load: async () => {
      clock += ATS_SYNC_BUDGET_MS - 1; // a slow load that would eat the whole budget if charged
      return [{ k: "a" }, { k: "b" }];
    },
    now: () => clock,
    delayMs: 0,
    syncOne: async (c) => c.k,
  });
  assert.deepEqual(out.results, ["a", "b"]);
  assert.equal(out.truncated, false);
});

test("sleeps between companies but not after the last one", async () => {
  const slept: number[] = [];
  await runSyncQueue({
    load: async () => [{ k: "a" }, { k: "b" }, { k: "c" }],
    now: () => 0,
    deadlineMs: 1_000,
    delayMs: 200,
    syncOne: async (c) => c.k,
    sleep: async (ms) => void slept.push(ms),
  });
  assert.deepEqual(slept, [200, 200]);
});
