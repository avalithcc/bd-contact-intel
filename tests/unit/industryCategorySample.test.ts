import assert from "node:assert/strict";
import { test } from "node:test";
import type { CompanyCategoryKey } from "../../src/lib/companyCategories";
import {
  compareSampleOrder,
  industryMix,
  type SampleItem,
  md5Hex,
  planCopies,
  planSampleWrites,
  writtenButInvisible,
  selectSample,
  type FrameInput,
} from "../../src/lib/companies/industryCategorySample";

const EXCLUDED: CompanyCategoryKey[] = ["independent", "other", "unclassified", "no_company", "software_services"];

/** Synthetic keys only. Industries: Seguros -> banking_insurance, Restaurantes -> ecommerce_retail (both eligible),
 * Diseño -> software_services (excluded), Banca -> ambiguous, null -> unmapped. */
function fixture(n: number): FrameInput[] {
  const cycle = ["Seguros", "Restaurantes", "Diseño", "Banca", null];
  return Array.from({ length: n }, (_, i) => ({ companyKey: `synthetic co ${i}`, industry: cycle[i % cycle.length], isTarget: false }));
}

test("md5Hex matches the well-known md5 of 'abc'", () => {
  assert.equal(md5Hex("abc"), "900150983cd24fb0d6963f7d28e17f72");
});

test("md5Hex hashes the UTF-8 bytes, matching Postgres md5() on accented, ampersand, empty and double-space input", () => {
  // Values verified equal to `select md5(...)` on production.
  assert.equal(md5Hex("Diseño"), "6bc4688d611b0da5e2b0d348ccdb1e1f");
  assert.equal(md5Hex("café & co"), "36cd0cc03fa1246a60bd8a49838f635a");
  assert.equal(md5Hex(""), "d41d8cd98f00b204e9800998ecf8427e");
  assert.equal(md5Hex("a  b"), "b5cf57e329bd2a219a57cd31692c2d69");
});

test("compareSampleOrder orders by hash, then by key when the hashes are equal", () => {
  assert.ok(compareSampleOrder({ hash: "a", key: "z" }, { hash: "b", key: "a" }) < 0);
  assert.ok(compareSampleOrder({ hash: "b", key: "a" }, { hash: "a", key: "z" }) > 0);
  assert.ok(compareSampleOrder({ hash: "x", key: "alpha" }, { hash: "x", key: "beta" }) < 0);
  assert.ok(compareSampleOrder({ hash: "x", key: "beta" }, { hash: "x", key: "alpha" }) > 0);
  assert.equal(compareSampleOrder({ hash: "x", key: "same" }, { hash: "x", key: "same" }), 0);
});

test("the frame holds only decided categories outside the excluded list", () => {
  const { frame } = selectSample(fixture(50), EXCLUDED, 10);
  assert.equal(frame.length, 20); // 10 Seguros + 10 Restaurantes; Diseño, Banca and null never qualify
  assert.ok(frame.every((f) => f.industry === "Seguros" || f.industry === "Restaurantes"));
  assert.ok(frame.every((f) => !EXCLUDED.includes(f.category)));
});

test("the sample is the first N frame keys by md5 and does not depend on input order", () => {
  const rows = fixture(60);
  const a = selectSample(rows, EXCLUDED, 7).sample.map((s) => s.companyKey);
  const b = selectSample([...rows].reverse(), EXCLUDED, 7).sample.map((s) => s.companyKey);
  assert.deepEqual(a, b);
  const expected = rows
    .filter((r) => r.industry === "Seguros" || r.industry === "Restaurantes")
    .map((r) => r.companyKey)
    .sort((x, y) => (md5Hex(x) < md5Hex(y) ? -1 : 1))
    .slice(0, 7);
  assert.deepEqual(a, expected);
});

test("selectSample does not mutate its input and gives the same answer twice", () => {
  const rows = fixture(40);
  const snapshot = JSON.stringify(rows);
  const excludedSnapshot = JSON.stringify(EXCLUDED);
  const first = selectSample(rows, EXCLUDED, 5);
  assert.equal(JSON.stringify(rows), snapshot, "input changed after one call");
  assert.equal(JSON.stringify(EXCLUDED), excludedSnapshot, "excluded list changed after one call");
  const second = selectSample(rows, EXCLUDED, 5);
  assert.equal(JSON.stringify(rows), snapshot);
  assert.equal(JSON.stringify(EXCLUDED), excludedSnapshot);
  assert.deepEqual(first, second);
});

test("planSampleWrites writes a missing row and an unclassified one", () => {
  const { sample } = selectSample(fixture(20), EXCLUDED, 4);
  const current = new Map([[sample[0].companyKey, "unclassified"]]);
  const { writes, skipped } = planSampleWrites(sample, current, new Map());
  assert.equal(skipped.length, 0);
  assert.equal(writes.length, 4);
  assert.equal(writes[0].from, "unclassified");
  assert.ok(writes.slice(1).every((w) => w.from === null));
  assert.deepEqual(writes.map((w) => w.to), sample.map((s) => s.category));
});

test("a key that gained a real category is skipped, not overwritten, and reported", () => {
  const { sample } = selectSample(fixture(20), EXCLUDED, 4);
  const gained = sample[1];
  const current = new Map([[gained.companyKey, gained.category === "banking_insurance" ? "health" : "banking_insurance"]]);
  const { writes, skipped } = planSampleWrites(sample, current, new Map());
  assert.deepEqual(skipped.map((s) => s.key), [gained.companyKey]);
  assert.equal(skipped[0].current, current.get(gained.companyKey));
  assert.equal(skipped[0].wanted, gained.category);
  assert.equal(writes.length, 3);
  assert.ok(!writes.some((w) => w.key === gained.companyKey));
});

test("a key that already holds the SAME real category is also skipped (nothing to write)", () => {
  const { sample } = selectSample(fixture(20), EXCLUDED, 2);
  const { writes, skipped } = planSampleWrites(sample, new Map([[sample[0].companyKey, sample[0].category]]), new Map());
  assert.equal(skipped.length, 1);
  assert.equal(writes.length, 1);
});

test("planSampleWrites does not mutate its inputs and is repeatable", () => {
  const { sample } = selectSample(fixture(20), EXCLUDED, 4);
  const current = new Map([[sample[2].companyKey, "health"]]);
  const sampleSnapshot = JSON.stringify(sample);
  const first = planSampleWrites(sample, current, new Map());
  const second = planSampleWrites(sample, current, new Map());
  assert.equal(JSON.stringify(sample), sampleSnapshot);
  assert.equal(current.size, 1);
  assert.deepEqual(first, second);
});

test("industryMix counts both sides and flags a sample that over-represents an industry", () => {
  const { frame } = selectSample(fixture(500), EXCLUDED, 1); // frame: 100 Seguros + 100 Restaurantes
  const onlySeguros = frame.filter((f) => f.industry === "Seguros").slice(0, 40);
  const mix = industryMix(onlySeguros, frame);
  const seguros = mix.find((m) => m.industry === "Seguros")!;
  const rest = mix.find((m) => m.industry === "Restaurantes")!;
  assert.equal(seguros.frame, 100);
  assert.equal(seguros.sample, 40);
  assert.equal(rest.sample, 0);
  assert.ok(seguros.flagged && rest.flagged);
  const balanced = industryMix(selectSample(fixture(500), EXCLUDED, 40).sample, frame);
  assert.ok(balanced.every((m) => !m.flagged && Math.abs(m.expected - 20) < 1e-9));
});

test("a target company never enters the frame even when its industry maps cleanly", () => {
  const rows = fixture(20).map((r, i) => ({ ...r, isTarget: i === 0 || i === 1 })); // 0 = Seguros, 1 = Restaurantes
  const { frame } = selectSample(rows, EXCLUDED, 50);
  assert.equal(frame.length, 6); // 4 Seguros + 4 Restaurantes in 20 rows, minus the two targets
  assert.ok(!frame.some((f) => f.companyKey === "synthetic co 0" || f.companyKey === "synthetic co 1"));
});

test("planCopies reports keys with no touchable copy and keys whose copy already holds a real category", () => {
  const { sample } = selectSample(fixture(20), EXCLUDED, 4);
  const { writes } = planSampleWrites(sample, new Map(), new Map());
  const counts = new Map([
    [writes[0].key, { personFree: 2, personBlocked: 0, contactFree: 1, contactBlocked: 0 }],
    [writes[1].key, { personFree: 0, personBlocked: 3, contactFree: 0, contactBlocked: 0 }],
    [writes[2].key, { personFree: 1, personBlocked: 1, contactFree: 0, contactBlocked: 0 }],
  ]); // writes[3] has no person or contact row at all
  const plan = planCopies(writes, counts);
  assert.deepEqual(plan.untouchable, [writes[1].key, writes[3].key]);
  assert.deepEqual(plan.disagreeing, [writes[1].key, writes[2].key]);
  assert.equal(plan.personTouch, 3);
  assert.equal(plan.contactTouch, 1);
});

test("writtenButInvisible lists a written key whose copy update touched nothing", () => {
  const { sample } = selectSample(fixture(20), EXCLUDED, 3);
  const { writes } = planSampleWrites(sample, new Map(), new Map());
  const touched = new Map([[writes[0].key, 2], [writes[2].key, 0]]);
  assert.deepEqual(writtenButInvisible(writes, touched), [writes[1].key, writes[2].key]);
});

test("a key whose person or contact copy already holds a real category is dropped from writes, never written", () => {
  const { sample } = selectSample(fixture(40), EXCLUDED, 6);
  // A competitor shape: one copy already `software_services`, the rest free. Writing the free copies would flip
  // the pool's bool_and and make it probe-able.
  const counts = new Map([
    [sample[1].companyKey, { personFree: 3, personBlocked: 1, contactFree: 0, contactBlocked: 0 }],
    [sample[3].companyKey, { personFree: 0, personBlocked: 0, contactFree: 2, contactBlocked: 1 }],
    [sample[4].companyKey, { personFree: 2, personBlocked: 0, contactFree: 1, contactBlocked: 0 }], // all free: stays
  ]);
  const { writes, blocked, skipped } = planSampleWrites(sample, new Map(), counts);
  assert.ok(!writes.some((w) => w.key === sample[1].companyKey || w.key === sample[3].companyKey));
  assert.deepEqual(blocked.map((b) => [b.key, b.blockedCopies]), [[sample[1].companyKey, 1], [sample[3].companyKey, 1]]);
  assert.equal(blocked[0].wanted, sample[1].category);
  assert.equal(writes.length, 4);
  assert.ok(writes.some((w) => w.key === sample[4].companyKey));
  assert.equal(skipped.length, 0);
});

test("a key that gained a real category in the lookup table is skipped, not also reported as blocked", () => {
  const { sample } = selectSample(fixture(20), EXCLUDED, 2);
  const counts = new Map([[sample[0].companyKey, { personFree: 1, personBlocked: 1, contactFree: 0, contactBlocked: 0 }]]);
  const { writes, skipped, blocked } = planSampleWrites(sample, new Map([[sample[0].companyKey, "health"]]), counts);
  assert.deepEqual(skipped.map((s) => s.key), [sample[0].companyKey]);
  assert.equal(blocked.length, 0);
  assert.equal(writes.length, 1);
});

test("planSampleWrites with copy counts does not mutate its inputs and is repeatable", () => {
  const { sample } = selectSample(fixture(20), EXCLUDED, 4);
  const counts = new Map([[sample[0].companyKey, { personFree: 1, personBlocked: 2, contactFree: 0, contactBlocked: 0 }]]);
  const countsSnapshot = JSON.stringify([...counts]);
  const first = planSampleWrites(sample, new Map(), counts);
  const second = planSampleWrites(sample, new Map(), counts);
  assert.equal(JSON.stringify([...counts]), countsSnapshot);
  assert.deepEqual(first, second);
});

test("industryMix applies the finite-population correction and the z limit", () => {
  const item = (industry: string, i: number): SampleItem => ({ companyKey: `k${industry}${i}`, industry, category: "health", basis: "precedent" });
  const frame = [
    ...Array.from({ length: 50 }, (_, i) => item("A", i)),
    ...Array.from({ length: 50 }, (_, i) => item("B", i)),
  ];
  // n = 50 of N = 100, A over-represented 32 vs expected 25. Binomial sd = sqrt(50*.5*.5) = 3.5355 -> z 1.98;
  // with the correction (N-n)/(N-1) = 50/99 the sd is 2.5126 -> z 2.786.
  const sample = [...frame.slice(0, 32), ...frame.slice(50, 68)];
  const a = industryMix(sample, frame).find((m) => m.industry === "A")!;
  assert.ok(Math.abs(a.z - 7 / Math.sqrt(12.5 * (50 / 99))) < 1e-9);
  assert.ok(Math.abs(a.z - 2.7860) < 1e-3);
  assert.equal(a.flagged, true);
  assert.equal(industryMix(sample, frame, 3).find((m) => m.industry === "A")!.flagged, false);
  assert.equal(industryMix(sample, frame, 2.5).find((m) => m.industry === "A")!.flagged, true);
});

test("planCopies counts a blocked CONTACT copy and exposes perKey", () => {
  const { sample } = selectSample(fixture(20), EXCLUDED, 3);
  const { writes } = planSampleWrites(sample, new Map(), new Map());
  const counts = new Map([
    [writes[0].key, { personFree: 0, personBlocked: 0, contactFree: 2, contactBlocked: 4 }],
    [writes[1].key, { personFree: 5, personBlocked: 1, contactFree: 0, contactBlocked: 2 }],
  ]);
  const plan = planCopies(writes, counts);
  assert.deepEqual(plan.disagreeing, [writes[0].key, writes[1].key]);
  assert.deepEqual(plan.perKey, [
    { key: writes[0].key, personTouch: 0, contactTouch: 2, blocked: 4 },
    { key: writes[1].key, personTouch: 5, contactTouch: 0, blocked: 3 },
    { key: writes[2].key, personTouch: 0, contactTouch: 0, blocked: 0 },
  ]);
});

test("--precedent-only holds back every judgement category and writes only the precedent ones", () => {
  // Seguros/Restaurantes are precedent; Entretenimiento is judgement (telecom_media, no table majority).
  const rows: FrameInput[] = Array.from({ length: 12 }, (_, i) => ({
    companyKey: `synthetic co ${i}`,
    industry: ["Seguros", "Restaurantes", "Entretenimiento"][i % 3],
    isTarget: false,
  }));
  const { sample } = selectSample(rows, EXCLUDED, 12);
  const judgementKeys = sample.filter((s) => s.basis === "judgement").map((s) => s.companyKey);
  assert.equal(judgementKeys.length, 4, "fixture must actually contain judgement rows or the test proves nothing");

  const off = planSampleWrites(sample, new Map(), new Map(), false);
  assert.equal(off.writes.length, 12, "without the flag every eligible key is written");
  assert.equal(off.heldJudgement.length, 0);

  const on = planSampleWrites(sample, new Map(), new Map(), true);
  assert.equal(on.writes.length, 8);
  assert.deepEqual(on.heldJudgement.map((h) => h.key).sort(), [...judgementKeys].sort());
  assert.ok(
    !on.writes.some((w) => judgementKeys.includes(w.key)),
    "a judgement-based category must never reach the write set under --precedent-only",
  );
  assert.ok(on.writes.every((w) => sample.find((s) => s.companyKey === w.key)!.basis === "precedent"));
});

test("--precedent-only is orthogonal to the skip and blocked paths", () => {
  const rows: FrameInput[] = Array.from({ length: 6 }, (_, i) => ({
    companyKey: `synthetic co ${i}`,
    industry: ["Seguros", "Entretenimiento"][i % 2],
    isTarget: false,
  }));
  const { sample } = selectSample(rows, EXCLUDED, 6);
  const judged = sample.find((s) => s.basis === "judgement")!;
  // A judgement key that ALSO gained a real category is reported once, as skipped, never twice.
  const r = planSampleWrites(sample, new Map([[judged.companyKey, "health"]]), new Map(), true);
  assert.deepEqual(r.skipped.map((s) => s.key), [judged.companyKey]);
  assert.ok(!r.heldJudgement.some((h) => h.key === judged.companyKey), "a skipped key is not also held back");
});
