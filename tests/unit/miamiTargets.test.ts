import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SIGNAL_MARKER,
  TARGETS,
  appendSignal,
  buildAuditMetadata,
  buildHistoryRows,
  buildLegacySignalNote,
  buildSignalNote,
  planNotesRepair,
  planTarget,
  runLoadTransaction,
  targetKey,
  type ExistingCompany,
  type PlanChecks,
  type TargetPlan,
  type UpdatePlan,
} from "@/lib/companies/miamiTargets";

const OWNER = "00000000-0000-4000-8000-000000000001";
const OTHER_BD = "00000000-0000-4000-8000-000000000002";
const WHEN = new Date("2026-11-02T10:00:00.000Z");
const spec = (name: string) => TARGETS.find((t) => t.displayName === name)!;
const CLEAN: PlanChecks = { aliasKeys: new Set(), personCounts: new Map() };
const existing = (over: Partial<ExistingCompany> = {}): ExistingCompany => ({
  companyKey: "amdocs",
  displayName: "Amdocs",
  city: null,
  country: null,
  industry: null,
  ownerBdId: null,
  notes: null,
  updatedAt: WHEN,
  updatedByBdId: OTHER_BD,
  ...over,
});
const asUpdate = (p: TargetPlan): UpdatePlan => {
  if (p.action !== "update") throw new Error(`expected update, got ${p.action}`);
  return p;
};
/** Apply an insert plan the way the database would, so fixtures come from the real producer. */
const rowFromInsert = (p: TargetPlan): ExistingCompany => {
  if (p.action !== "insert") throw new Error(`expected insert, got ${p.action}`);
  const r = p.row;
  return {
    companyKey: r.companyKey as string,
    displayName: r.displayName as string,
    city: (r.city as string | null) ?? null,
    country: (r.country as string | null) ?? null,
    industry: (r.industry as string | null) ?? null,
    ownerBdId: (r.ownerBdId as string | null) ?? null,
    notes: (r.notes as string | null) ?? null,
    updatedAt: WHEN,
    updatedByBdId: OWNER,
  };
};

test("no row's expectedKey contradicts normalizeCompanyKey", () => {
  const mismatched = TARGETS.filter((t) => targetKey(t) !== t.expectedKey).map((t) => t.displayName);
  assert.deepEqual(mismatched, []);
  // 'corporation' is in COMPANY_SUFFIX_RE: Carnival's key is "carnival", not "carnival corporation".
  assert.equal(spec("Carnival Corporation").expectedKey, "carnival");
});

test("blocks a row whose helper key contradicts the brief instead of guessing", () => {
  const contradictory = { ...spec("Atlas Air"), expectedKey: "atlas air cargo" };
  const plan = planTarget(contradictory, null, OWNER, CLEAN);
  assert.equal(plan.action, "blocked");
});

test("inserts a new row without relationship_stage or domain", () => {
  const plan = planTarget(spec("Atlas Air"), null, OWNER, CLEAN);
  if (plan.action !== "insert") throw new Error("expected insert");
  assert.equal(plan.row.companyKey, "atlas air");
  assert.equal(plan.row.country, "United States");
  assert.equal(plan.row.ownerBdId, OWNER);
  assert.equal(plan.row.createdByBdId, OWNER);
  assert.ok(!("relationshipStage" in plan.row));
  assert.ok(!("domain" in plan.row));
  assert.ok(plan.row.notes?.includes(SIGNAL_MARKER));
});

test("enrich with no existing row is blocked, not turned into an insert", () => {
  const plan = planTarget(spec("Amdocs"), null, OWNER, CLEAN);
  assert.equal(plan.action, "blocked");
  assert.match((plan as { reason: string }).reason, /expected an existing row/);
});

test("an insert whose key is already a company_alias.alias_key is blocked", () => {
  const checks: PlanChecks = { aliasKeys: new Set(["atlas air"]), personCounts: new Map() };
  const plan = planTarget(spec("Atlas Air"), null, OWNER, checks);
  assert.equal(plan.action, "blocked");
  assert.match((plan as { reason: string }).reason, /alias/);
  // another key being an alias does not block this one
  const unrelated: PlanChecks = { aliasKeys: new Set(["something else"]), personCounts: new Map() };
  assert.equal(planTarget(spec("Atlas Air"), null, OWNER, unrelated).action, "insert");
});

test("an insert is blocked while live person rows already carry the key", () => {
  const checks: PlanChecks = { aliasKeys: new Set(), personCounts: new Map([["atlas air", 3]]) };
  const plan = planTarget(spec("Atlas Air"), null, OWNER, checks);
  assert.equal(plan.action, "blocked");
  assert.match((plan as { reason: string }).reason, /3 live person/);
  assert.equal(planTarget(spec("Atlas Air"), null, OWNER, { aliasKeys: new Set(), personCounts: new Map([["atlas air", 0]]) }).action, "insert");
});

test("create: a re-run over a row this load produced is a noop, not blocked", () => {
  const produced = rowFromInsert(planTarget(spec("Atlas Air"), null, OWNER, CLEAN));
  assert.equal(planTarget(spec("Atlas Air"), produced, OWNER, CLEAN).action, "noop");
});

test("create: a row that exists WITHOUT the marker is blocked (the key was taken)", () => {
  const taken = existing({ companyKey: "atlas air", displayName: "Atlas Air", notes: "someone else's row" });
  assert.equal(planTarget(spec("Atlas Air"), taken, OWNER, CLEAN).action, "blocked");
  assert.equal(planTarget(spec("Atlas Air"), existing({ companyKey: "atlas air", notes: null }), OWNER, CLEAN).action, "blocked");
});

test("update fills only NULL columns and never overwrites a value", () => {
  const plan = asUpdate(planTarget(spec("Amdocs"), existing({ industry: "Telecomunicaciones", ownerBdId: OTHER_BD }), OWNER, CLEAN));
  assert.ok(!("industry" in plan.set));
  assert.ok(!("ownerBdId" in plan.set));
  assert.equal(plan.set.country, "United States");
  assert.ok(!("relationshipStage" in plan.set));
});

test("update never overwrites a non-null city, and fills a null one", () => {
  const royal = spec("Royal Caribbean Group"); // payload city: Miami
  const kept = asUpdate(planTarget(royal, existing({ companyKey: "royal caribbean group", city: "Tampa" }), OWNER, CLEAN));
  assert.ok(!("city" in kept.set));
  assert.ok(!("city" in kept.previous));
  const filled = asUpdate(planTarget(royal, existing({ companyKey: "royal caribbean group", city: null }), OWNER, CLEAN));
  assert.equal(filled.set.city, "Miami");
  assert.equal(filled.previous.city, null);
});

test("update records the revert data: every filled column's old value, updated_by and the replaced updated_at/updated_by", () => {
  const plan = asUpdate(planTarget(spec("Royal Caribbean Group"), existing({ companyKey: "royal caribbean group" }), OWNER, CLEAN));
  for (const col of ["city", "country", "industry", "ownerBdId"] as const) {
    assert.equal(plan.previous[col], null, `previous.${col} must record NULL`);
    assert.ok(plan.set[col], `set.${col} must be filled`);
  }
  assert.equal(plan.set.updatedByBdId, OWNER);
  assert.equal(plan.previousUpdatedAt, WHEN.toISOString());
  assert.equal(plan.previousUpdatedByBdId, OTHER_BD);
});

test("update appends the signal after what a BD wrote", () => {
  const plan = asUpdate(planTarget(spec("Amdocs"), existing({ notes: "Met at conference" }), OWNER, CLEAN));
  assert.ok(plan.set.notes!.startsWith("Met at conference\n\n"));
  assert.equal(plan.previous.notes, "Met at conference");
});

test("re-running after the plan was applied is a noop (null notes)", () => {
  const first = asUpdate(planTarget(spec("Amdocs"), existing(), OWNER, CLEAN));
  const applied = existing({ ...first.set } as Partial<ExistingCompany>);
  assert.equal(planTarget(spec("Amdocs"), applied, OWNER, CLEAN).action, "noop");
});

test("re-running is a noop when a BD wrote notes BEFORE the signal (the production case)", () => {
  const first = asUpdate(planTarget(spec("Amdocs"), existing({ notes: "Met at conference" }), OWNER, CLEAN));
  assert.ok(!first.set.notes!.startsWith(SIGNAL_MARKER), "the marker is mid-text, not at the start");
  const applied = existing({ ...first.set, notes: first.set.notes } as Partial<ExistingCompany>);
  assert.equal(planTarget(spec("Amdocs"), applied, OWNER, CLEAN).action, "noop");
});

test("a marked row is never refilled: a BD who cleared the owner, city, industry or country on purpose is not overruled", () => {
  const cleared = existing({ companyKey: "royal caribbean group", notes: `${SIGNAL_MARKER} loaded earlier`, city: null, country: null, industry: null, ownerBdId: null });
  assert.equal(planTarget(spec("Royal Caribbean Group"), cleared, OWNER, CLEAN).action, "noop");
  // the same shape without the marker IS refilled, so the test bites on the marker alone
  const unmarked = asUpdate(planTarget(spec("Royal Caribbean Group"), { ...cleared, notes: null }, OWNER, CLEAN));
  assert.equal(unmarked.set.ownerBdId, OWNER);
});

test("does not mutate its inputs and returns the same plan twice", () => {
  const row = Object.freeze(existing({ notes: "x" }));
  const a = planTarget(spec("Amdocs"), row, OWNER, CLEAN);
  const b = planTarget(spec("Amdocs"), row, OWNER, CLEAN);
  assert.deepEqual(b, a);
  assert.equal(row.notes, "x");
  const checks: PlanChecks = { aliasKeys: new Set(["a"]), personCounts: new Map([["a", 1]]) };
  const c1 = planTarget(spec("Atlas Air"), null, OWNER, checks);
  const c2 = planTarget(spec("Atlas Air"), null, OWNER, checks);
  assert.deepEqual(c2, c1);
  assert.deepEqual([...checks.aliasKeys], ["a"]);
});

test("appendSignal leaves notes unchanged when the marker is already there", () => {
  const once = appendSignal(null, `${SIGNAL_MARKER} a`);
  assert.equal(appendSignal(once, `${SIGNAL_MARKER} a`), once);
  // BD-written text before the marker: the marker is mid-notes, still recognised
  const withBd = `Met at conference\n\n${SIGNAL_MARKER} a`;
  assert.equal(appendSignal(withBd, `${SIGNAL_MARKER} a`), withBd);
});

test("the note is Spanish and carries no path from another workspace", () => {
  for (const t of TARGETS) {
    const note = buildSignalNote(t);
    assert.ok(note.startsWith(SIGNAL_MARKER));
    assert.match(note, /Fuente: datos de ofertas de empleo de LinkedIn/);
    assert.doesNotMatch(note, /estrategias\/|\.md|Source:|Employees:|Engineering reqs|Buying function/);
  }
});

test("history rows carry old and new values, one per filled column, none for notes", () => {
  const u = asUpdate(planTarget(spec("Royal Caribbean Group"), existing({ companyKey: "royal caribbean group", notes: "x" }), OWNER, CLEAN));
  const rows = buildHistoryRows([u], OWNER);
  assert.deepEqual(rows.map((r) => r.property).sort(), ["city", "country", "industry", "ownerBdId"]);
  assert.ok(rows.every((r) => r.oldValue === null && r.source === "import" && r.changedByBdId === OWNER && r.companyKey === u.key));
  assert.equal(rows.find((r) => r.property === "industry")!.newValue, u.set.industry);
});

test("audit metadata alone is enough to revert: previous values, updated_at/by and history ids", () => {
  const u = asUpdate(planTarget(spec("Royal Caribbean Group"), existing({ companyKey: "royal caribbean group", notes: "x" }), OWNER, CLEAN));
  const meta = buildAuditMetadata({
    insertedKeys: ["atlas air"],
    updates: [u],
    historyRows: [
      { id: "h1", companyKey: u.key },
      { id: "h2", companyKey: u.key },
      { id: "h-other", companyKey: "elsewhere" },
    ],
    deferred: ["DHL"],
    blocked: [],
  });
  assert.deepEqual(meta.insertedKeys, ["atlas air"]);
  const [entry] = meta.updated;
  assert.equal(entry.previousUpdatedAt, WHEN.toISOString());
  assert.equal(entry.previousUpdatedByBdId, OTHER_BD);
  assert.deepEqual(entry.historyRowIds, ["h1", "h2"]);
  assert.equal(entry.previous.notes, "x");
  assert.equal(entry.previous.ownerBdId, null);
  // the metadata is a copy: editing it cannot rewrite the plan
  entry.previous.city = "mutated";
  assert.equal(u.previous.city, null);
});

test("runLoadTransaction: a rehearsal rolls back, a normal run commits, an error is not swallowed", async () => {
  const log: string[] = [];
  const transaction = async (fn: (tx: string) => Promise<void>) => {
    try {
      await fn("tx");
      log.push("commit");
    } catch (e) {
      log.push("rollback");
      throw e;
    }
  };
  assert.equal(await runLoadTransaction(transaction, true, async () => void log.push("body")), "rolled-back");
  assert.deepEqual(log, ["body", "rollback"]);
  log.length = 0;
  assert.equal(await runLoadTransaction(transaction, false, async () => void log.push("body")), "committed");
  assert.deepEqual(log, ["body", "commit"]);
  log.length = 0;
  await assert.rejects(runLoadTransaction(transaction, false, async () => { throw new Error("boom"); }), /boom/);
  assert.deepEqual(log, ["rollback"]);
});

test("repair: rewrites only the legacy block and keeps what a BD wrote before and after it", () => {
  const t = spec("Royal Caribbean Group");
  const notes = `Met at conference\n\n${buildLegacySignalNote(t)}\n\nFollow up in Q1`;
  const r = planNotesRepair(t, notes);
  if (r.action !== "repair") throw new Error("expected repair");
  assert.equal(r.notes, `Met at conference\n\n${buildSignalNote(t)}\n\nFollow up in Q1`);
  assert.notEqual(buildLegacySignalNote(t), buildSignalNote(t));
});

test("repair is idempotent and refuses to guess", () => {
  const t = spec("Amdocs");
  const once = planNotesRepair(t, buildLegacySignalNote(t));
  if (once.action !== "repair") throw new Error("expected repair");
  assert.equal(planNotesRepair(t, once.notes).action, "noop");
  assert.equal(planNotesRepair(t, "no marker here").action, "skipped");
  assert.equal(planNotesRepair(t, null).action, "skipped");
  // a BD edited inside the block: not verbatim, so it is left alone
  const edited = buildLegacySignalNote(t).replace("Employees", "Staff");
  assert.equal(planNotesRepair(t, edited).action, "skipped");
});

test("repair covers every target with its real legacy text", () => {
  for (const t of TARGETS) assert.equal(planNotesRepair(t, buildLegacySignalNote(t)).action, "repair", t.displayName);
});
