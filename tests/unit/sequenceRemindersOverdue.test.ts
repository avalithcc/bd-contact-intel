/**
 * The overdue dimension of the Sequences list reminders: how many pending reminders are already late and how late the
 * oldest is. Rows go through groupListRows (the real producer of the members) into listView, so a column the mapping
 * drops fails here. Overdue is a dimension of PENDING only.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import { listView } from "@/lib/sequences/listView";
import { groupListRows, type ListDbRow } from "@/lib/sequences/pageReads";
import { daysOverdueReminderSql, overdueReminderSql } from "@/lib/sequences/pendingReminderSql";

const at = new Date("2026-11-20T13:00:00Z");
const dialect = new PgDialect();

const dbRow = (o: Partial<ListDbRow>): ListDbRow => ({ id: "s", name: "S", created_at: at, daily_send_cap: 5, schedule: null, state: "sent", has_draft: true, scheduled_for: null, sent_at: at, discard_reason: null, company: null, ...o });
const view = (...rows: Partial<ListDbRow>[]) => listView(groupListRows(rows.map(dbRow))).rows[0]!;

describe("overdue reminders on the list", () => {
  it("counts overdue only among pending reminders: an approved one is in neither number", () => {
    const r = view(
      { reminder_to_review: true, reminder_overdue: true, reminder_overdue_days: 3 },
      { reminder_to_review: false, reminder_overdue: true, reminder_overdue_days: 40 },
    );
    assert.equal(r.remindersOverdue, 1);
    assert.equal(r.remindersOldestOverdueDays, 3, "the approved reminder's 40 days must not leak into the max");
  });

  it("takes the maximum days across members, not the last or the sum", () => {
    const r = view(
      { reminder_to_review: true, reminder_overdue: true, reminder_overdue_days: 4 },
      { reminder_to_review: true, reminder_overdue: true, reminder_overdue_days: 9 },
      { reminder_to_review: true, reminder_overdue: true, reminder_overdue_days: 2 },
    );
    assert.deepEqual([r.remindersOverdue, r.remindersOldestOverdueDays], [3, 9]);
  });

  it("pending but not overdue yields zero in both, so the badge hides", () => {
    const r = view({ reminder_to_review: true, reminder_overdue: false, reminder_overdue_days: 0 }, { reminder_to_review: true });
    assert.deepEqual([r.remindersToReview, r.remindersOverdue, r.remindersOldestOverdueDays], [2, 0, 0]);
  });

  it("a single overdue reminder is exactly 1, the boundary the singular label keys on", () => {
    const r = view({ reminder_to_review: true, reminder_overdue: true, reminder_overdue_days: 1 });
    assert.deepEqual([r.remindersOverdue, r.remindersOldestOverdueDays], [1, 1]);
  });

  it("reads a days value the driver returned as a string", () => {
    assert.equal(view({ reminder_to_review: true, reminder_overdue: true, reminder_overdue_days: "7" }).remindersOldestOverdueDays, 7);
  });

  it("is idempotent: reading the same rows twice gives the same numbers", () => {
    const rows = [dbRow({ reminder_to_review: true, reminder_overdue: true, reminder_overdue_days: 5 })];
    const a = listView(groupListRows(rows)).rows[0]!;
    const b = listView(groupListRows(rows)).rows[0]!;
    assert.deepEqual([a.remindersOverdue, a.remindersOldestOverdueDays], [b.remindersOverdue, b.remindersOldestOverdueDays]);
  });

  it("a Sequence with no members has no overdue", () => {
    const r = view({ state: null });
    assert.deepEqual([r.remindersOverdue, r.remindersOldestOverdueDays], [0, 0]);
  });
});

describe("shared overdue SQL", () => {
  it("states due-before-now and whole days, with the caller's alias", () => {
    assert.equal(dialect.sqlToQuery(overdueReminderSql("sm")).sql, "(sm.reminder_due_at < now())");
    assert.equal(dialect.sqlToQuery(daysOverdueReminderSql("sm")).sql, "floor(extract(epoch from (now() - sm.reminder_due_at)) / 86400)");
  });
});
