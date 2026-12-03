/**
 * The deadline guard on the bulk "Generar mensajes" run. Fake clock, fake generator: no model call, no waiting.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BULK_GENERATE_BUDGET_MS, BULK_RUN_OUT_OF_TIME, runBulkGenerate } from "@/lib/contacts/bulkGenerateRun";
import { MAX_BULK_GENERATE_MESSAGES } from "@/lib/contacts/bulkMessages";
import { t } from "@/lib/i18n/dictionaries";

const DONE = "done";
const SKIPPED = "skipped";

function harness(opts: { costPerDraftMs: number; deadlineMs: number }) {
  let clock = 0;
  const started: string[] = [];
  const generate = async (id: string) => {
    started.push(id);
    clock += opts.costPerDraftMs;
    return DONE;
  };
  const run = (ids: string[]) => runBulkGenerate({ ids, generate, skipped: SKIPPED, deadlineMs: opts.deadlineMs, now: () => clock });
  return { run, started };
}

test("a batch that fits before the deadline generates every contact and skips none", async () => {
  const h = harness({ costPerDraftMs: 10, deadlineMs: 1_000 });
  const out = await h.run(["a", "b", "c"]);
  assert.deepEqual(h.started, ["a", "b", "c"]);
  assert.deepEqual(out, [
    { id: "a", result: DONE },
    { id: "b", result: DONE },
    { id: "c", result: DONE },
  ]);
});

test("contacts past the deadline are never started and come back skipped, in order; earlier ones still generate", async () => {
  // Each draft costs 40ms, deadline at 100ms: starts at t=0, 40, 80 run; t=120 is past it.
  const h = harness({ costPerDraftMs: 40, deadlineMs: 100 });
  const out = await h.run(["a", "b", "c", "d", "e"]);
  assert.deepEqual(h.started, ["a", "b", "c"]);
  assert.deepEqual(
    out.map((o) => [o.id, o.result]),
    [["a", DONE], ["b", DONE], ["c", DONE], ["d", SKIPPED], ["e", SKIPPED]],
  );
});

test("a draft already in flight when it crosses the deadline still finishes and keeps its real result", async () => {
  // One draft takes 500ms against a 100ms deadline. It starts at t=0 (before the deadline), so it must complete for real.
  const h = harness({ costPerDraftMs: 500, deadlineMs: 100 });
  const out = await h.run(["a", "b"]);
  assert.deepEqual(h.started, ["a"]);
  assert.deepEqual(out, [
    { id: "a", result: DONE },
    { id: "b", result: SKIPPED },
  ]);
});

test("a deadline already passed skips everything and never calls the generator", async () => {
  const h = harness({ costPerDraftMs: 10, deadlineMs: 0 });
  const out = await h.run(["a", "b"]);
  assert.deepEqual(h.started, []);
  assert.equal(out.length, 2);
  assert.ok(out.every((o) => o.result === SKIPPED));
});

test("without an explicit deadline the budget runs from the clock at call start", async () => {
  let clock = 5_000;
  const started: string[] = [];
  const out = await runBulkGenerate({
    ids: ["a", "b"],
    generate: async (id) => {
      started.push(id);
      clock += BULK_GENERATE_BUDGET_MS;
      return DONE;
    },
    skipped: SKIPPED,
    now: () => clock,
  });
  assert.deepEqual(started, ["a"]);
  assert.equal(out[1].result, SKIPPED);
});

test("once the deadline trips, later contacts stay skipped even if the clock reads earlier again (the latch)", async () => {
  const reads = [500, 0, 0]; // first check is past the deadline, then the clock goes BACKWARD
  const started: string[] = [];
  const out = await runBulkGenerate({
    ids: ["a", "b", "c"],
    generate: async (id) => {
      started.push(id);
      return DONE;
    },
    skipped: SKIPPED,
    deadlineMs: 100,
    now: () => reads.shift() ?? 0,
  });
  assert.deepEqual(started, []);
  assert.deepEqual(out.map((o) => o.result), [SKIPPED, SKIPPED, SKIPPED]);
});

test("the skipped outcome is a failed result with the runOutOfTime key, and both locales label it", () => {
  assert.deepEqual(BULK_RUN_OUT_OF_TIME, { ok: false, errorKey: "runOutOfTime" });
  assert.match(t("es").outreach.generateMessageErrors.runOutOfTime, /Seleccioná solo estos contactos, a mano/);
  assert.ok(t("en").outreach.generateMessageErrors.runOutOfTime.length > 0);
});

test("BULK_GENERATE_BUDGET_MS is 225s (75% of the 300s page ceiling)", () => {
  assert.equal(BULK_GENERATE_BUDGET_MS, 225_000);
});

test("the cap stays at 25: the budget, not the cap, protects the run", () => {
  assert.equal(MAX_BULK_GENERATE_MESSAGES, 25);
});

test("/contacts declares maxDuration = 300 (the page hosts the bulk action and a server action inherits it)", () => {
  const src = readFileSync("src/app/(app)/contacts/page.tsx", "utf8");
  assert.match(src, /^export const maxDuration = 300;$/m);
});

test("the bulk action loops through runBulkGenerate and passes the out-of-time outcome", () => {
  const src = readFileSync("src/app/(app)/contacts/bulkMessageActions.ts", "utf8");
  assert.match(src, /runBulkGenerate\(/);
  assert.match(src, /skipped: BULK_RUN_OUT_OF_TIME/);
});

test("the bulk action never generates concurrently: no Promise.all in code (owner decision, comments excluded)", () => {
  const src = readFileSync("src/app/(app)/contacts/bulkMessageActions.ts", "utf8");
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(code, /Promise\.all/);
});
