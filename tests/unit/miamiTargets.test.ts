import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SIGNAL_MARKER,
  TARGETS,
  appendSignal,
  planTarget,
  targetKey,
  type ExistingCompany,
  type TargetPlan,
} from "@/lib/companies/miamiTargets";

const OWNER = "00000000-0000-4000-8000-000000000001";
const spec = (name: string) => TARGETS.find((t) => t.displayName === name)!;
const existing = (over: Partial<ExistingCompany> = {}): ExistingCompany => ({
  companyKey: "amdocs",
  displayName: "Amdocs",
  city: null,
  country: null,
  industry: null,
  ownerBdId: null,
  notes: null,
  ...over,
});

test("no row's expectedKey contradicts normalizeCompanyKey", () => {
    const mismatched = TARGETS.filter((t) => targetKey(t) !== t.expectedKey).map((t) => t.displayName);
    assert.deepEqual(mismatched, []);
    // 'corporation' is in COMPANY_SUFFIX_RE, which is why Carnival's key is "carnival"
    // and not "carnival corporation". The payload follows the helper, not the brief.
    assert.equal(targetKey(spec("Carnival Corporation")), "carnival");
    assert.equal(spec("Carnival Corporation").expectedKey, "carnival");
  });

test("blocks a row whose helper key contradicts the brief instead of guessing", () => {
    // Synthetic contradiction, so this guard does not depend on any real row staying broken.
    const contradictory = { ...spec("Atlas Air"), expectedKey: "atlas air cargo" };
    assert.notEqual(targetKey(contradictory), contradictory.expectedKey);
    const plan = planTarget(contradictory, null, OWNER);
    assert.equal(plan.action, "blocked");
  });

test("inserts a new row without relationship_stage or domain", () => {
    const plan = planTarget(spec("Atlas Air"), null, OWNER);
    if (plan.action !== "insert") throw new Error("expected insert");
    assert.equal(plan.row.companyKey, "atlas air");
    assert.equal(plan.row.country, "United States");
    assert.equal(plan.row.ownerBdId, OWNER);
    assert.equal(plan.row.createdByBdId, OWNER);
    assert.ok(!("relationshipStage" in plan.row));
    assert.ok(!("domain" in plan.row));
    assert.ok(plan.row.notes?.includes(SIGNAL_MARKER));
  });

test("update fills only NULL columns and never overwrites a value", () => {
    const plan = planTarget(spec("Amdocs"), existing({ industry: "Telecomunicaciones", ownerBdId: "other-bd" }), OWNER);
    if (plan.action !== "update") throw new Error("expected update");
    assert.ok(!("industry" in plan.set));
    assert.ok(!("ownerBdId" in plan.set));
    assert.equal(plan.set.country, "United States");
    assert.ok(!("relationshipStage" in plan.set));
  });

test("update appends the signal after what a BD wrote", () => {
    const plan = planTarget(spec("Amdocs"), existing({ notes: "Met at conference" }), OWNER);
    if (plan.action !== "update") throw new Error("expected update");
    assert.ok(plan.set.notes.startsWith("Met at conference\n\n"));
    assert.equal(plan.previous.notes, "Met at conference");
  });

test("re-running after the plan was applied is a no-op", () => {
    const first = planTarget(spec("Amdocs"), existing(), OWNER) as Extract<TargetPlan, { action: "update" }>;
    const applied = existing({ ...first.set } as Partial<ExistingCompany>);
    assert.equal(planTarget(spec("Amdocs"), applied, OWNER).action, "noop");
  });

test("does not mutate its inputs and returns the same plan twice", () => {
    const row = Object.freeze(existing({ notes: "x" }));
    const a = planTarget(spec("Amdocs"), row, OWNER);
    const b = planTarget(spec("Amdocs"), row, OWNER);
    assert.deepEqual(b, a);
    assert.equal(row.notes, "x");
  });

test("appendSignal leaves notes unchanged when the marker is already there", () => {
    const once = appendSignal(null, `${SIGNAL_MARKER} a`);
    assert.equal(appendSignal(once, `${SIGNAL_MARKER} a`), once);
  });
