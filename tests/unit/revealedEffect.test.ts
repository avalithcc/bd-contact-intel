import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildAuditFills, describeFillMismatch, effectOfFill, FILL_COLUMNS, snapshotFromRow, type PersonSnapshot } from "@/lib/identity/revealedEffect";

const ID = "11111111-1111-4111-8111-111111111111";
const OWNER = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";

function snap(over: Partial<PersonSnapshot["columns"]> = {}, meta: Partial<Pick<PersonSnapshot, "updatedAt" | "updatedByBdId" | "mergedIntoId">> = {}): PersonSnapshot {
  const columns = Object.fromEntries(FILL_COLUMNS.map((c) => [c.key, null])) as PersonSnapshot["columns"];
  return { id: ID, mergedIntoId: null, columns: { ...columns, emailStatus: "none", ...over }, updatedAt: "2026-01-01 10:00:00.123456+00", updatedByBdId: OTHER, ...meta };
}
const planned = { email: "a@x.test", emailNormalized: "a@x.test", emailStatus: "probable", city: "Lima", ownerBdId: OWNER };

describe("effectOfFill", () => {
  it("records every planned column with its real old and new value when all of them landed", () => {
    const after = snap({ ...planned }, { updatedAt: "2026-02-02 10:00:00+00", updatedByBdId: OWNER });
    const e = effectOfFill({ plannedSet: planned, before: snap(), after });
    assert.deepEqual(e.set, planned);
    assert.deepStrictEqual({ email: e.previous.email, emailStatus: e.previous.emailStatus, city: e.previous.city, ownerBdId: e.previous.ownerBdId }, { email: null, emailStatus: "none", city: null, ownerBdId: null });
    assert.equal(e.history.length, 5);
    const st = e.history.find((h) => h.property === "emailStatus");
    assert.deepStrictEqual({ oldValue: st?.oldValue, newValue: st?.newValue }, { oldValue: "none", newValue: "probable" });
    assert.deepEqual(e.plannedNotLanded, []);
  });

  it("drops a planned column the guard kept: no history row, absent from set and previous, listed as not landed", () => {
    // another writer set city to "Quito" between the re-plan and the UPDATE; our "Lima" was ignored
    const before = snap({ city: "Quito" });
    const after = snap({ ...planned, city: "Quito" });
    const e = effectOfFill({ plannedSet: planned, before, after });
    assert.ok(!("city" in e.set));
    assert.ok(!("city" in e.previous));
    assert.ok(!e.history.map((h) => h.property).includes("city"));
    assert.deepEqual(e.plannedNotLanded, ["city"]);
    assert.equal(e.set.email, "a@x.test");
  });

  it("reports nothing as landed when no planned column changed, but still captures the previous metadata", () => {
    const before = snap({ email: "kept@x.test", emailStatus: "verified", emailNormalized: "kept@x.test", city: "Quito", ownerBdId: OTHER });
    const e = effectOfFill({ plannedSet: planned, before, after: before });
    assert.deepEqual(e.set, {});
    assert.deepEqual(e.history, []);
    assert.deepEqual([...e.plannedNotLanded].sort(), ["city", "email", "emailNormalized", "emailStatus", "ownerBdId"]);
  });

  it("captures the previous updatedAt and updatedByBdId verbatim so a revert can restore them", () => {
    const e = effectOfFill({ plannedSet: planned, before: snap(), after: snap({ ...planned }, { updatedAt: "2026-02-02 10:00:00+00", updatedByBdId: OWNER }) });
    assert.equal(e.previous.updatedAt, "2026-01-01 10:00:00.123456+00");
    assert.equal(e.previous.updatedByBdId, OTHER);
  });

  it("does not mutate its inputs and gives the same answer when called twice", () => {
    const before = snap();
    const after = snap({ ...planned });
    const input = { ...planned };
    const copies = JSON.stringify([input, before, after]);
    const first = effectOfFill({ plannedSet: input, before, after });
    const second = effectOfFill({ plannedSet: input, before, after });
    assert.deepEqual(second, first);
    assert.equal(JSON.stringify([input, before, after]), copies);
  });
});

describe("snapshotFromRow", () => {
  it("maps snake_case columns and keeps updated_at as the text the database produced", () => {
    const s = snapshotFromRow({ id: ID, email: "a@x.test", email_status: "probable", owner_bd_id: OWNER, updated_at: "2026-01-01 10:00:00.123456+00", updated_by_bd_id: OTHER, merged_into_id: null });
    assert.deepStrictEqual({ email: s.columns.email, emailStatus: s.columns.emailStatus, ownerBdId: s.columns.ownerBdId, city: s.columns.city }, { email: "a@x.test", emailStatus: "probable", ownerBdId: OWNER, city: null });
    assert.equal(s.updatedAt, "2026-01-01 10:00:00.123456+00");
    assert.equal(s.updatedByBdId, OTHER);
  });
});

describe("describeFillMismatch", () => {
  it("accepts a blank, live row", () => assert.equal(describeFillMismatch(ID, snap()), null));
  it("names the writer evidence when an address appeared", () => {
    const msg = describeFillMismatch(ID, snap({ email: "b@x.test", emailSource: "gmail_sync" }));
    assert.match(msg!, /now holds an address/);
    assert.match(msg!, /gmail_sync/);
  });
  it("distinguishes a merged row from a missing one", () => {
    assert.match(describeFillMismatch(ID, snap({}, { mergedIntoId: OTHER }))!, /merged into/);
    assert.match(describeFillMismatch(ID, undefined)!, /no longer exists/);
  });
});

describe("buildAuditFills", () => {
  it("builds the audit entry from the landed effect, joining history row ids by person", () => {
    const e = effectOfFill({ plannedSet: planned, before: snap({ city: "Quito" }), after: snap({ ...planned, city: "Quito" }) });
    const [f] = buildAuditFills([e], { [ID]: ["h1", "h2"] });
    assert.deepEqual(f, { personId: ID, set: e.set, previous: e.previous, plannedNotLanded: ["city"], historyRowIds: ["h1", "h2"] });
    assert.deepEqual(buildAuditFills([e], {})[0]!.historyRowIds, []);
  });
});
