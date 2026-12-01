/**
 * The Follow-ups "Recordatorios de secuencia" section: the shared SQL rule, the aggregate's shape, and the row/alert text.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import { es } from "@/lib/i18n/dictionaries/es";
import { daysOverdueReminderSql, overdueReminderSql, pendingReminderSql } from "@/lib/sequences/pendingReminderSql";
import { alertClosing, alertSentences, buildPendingRemindersQuery, pluralize, rowBadges, rowMeta, summarizePendingReminders, toPendingReminderRows, type PendingReminderRow } from "@/lib/sequences/pendingRemindersQuery";

const dialect = new PgDialect();
const L = es.followUpsPage;
const row = (o: Partial<PendingReminderRow>): PendingReminderRow => ({ sequenceId: "s", name: "S", pending: 0, written: 0, notWritten: 0, overdue: 0, oldestOverdueDays: 0, ...o });
const raw = (id: string, name: string, pending: number, written: number, nw: number, overdue: number, days: number) => ({ id, name, pending, written, not_written: nw, overdue, oldest_overdue_days: days });

describe("shared pending-reminder SQL", () => {
  it("states sent and an unapproved step 2 draft, with the caller's aliases", () => {
    assert.equal(dialect.sqlToQuery(pendingReminderSql("sm", "d2")).sql, "(sm.state = 'sent' and d2.approved_at is null)");
  });
  it("the aggregate embeds that same fragment and filters by owner", () => {
    const q = dialect.sqlToQuery(buildPendingRemindersQuery("00000000-0000-0000-0000-000000000001"));
    assert.ok(q.sql.includes("(sm.state = 'sent' and d2.approved_at is null)"));
    assert.ok(q.sql.includes("s.owner_bd_id = $1::uuid"));
    assert.ok(q.sql.includes(dialect.sqlToQuery(overdueReminderSql("sm")).sql), "overdue comes from the shared fragment");
    assert.ok(q.sql.includes(dialect.sqlToQuery(daysOverdueReminderSql("sm")).sql), "days overdue comes from the shared fragment");
    assert.ok(q.sql.includes("order by oldest_overdue_days desc, pending desc, s.name, s.id"));
    assert.deepEqual(q.params, ["00000000-0000-0000-0000-000000000001"]);
  });
});

describe("toPendingReminderRows", () => {
  it("coerces string aggregates to numbers", () => {
    const [r] = toPendingReminderRows([{ id: "a", name: "A", pending: "13", written: "7", not_written: "6", overdue: "10", oldest_overdue_days: "4" }]);
    assert.deepEqual(r, { sequenceId: "a", name: "A", pending: 13, written: 7, notWritten: 6, overdue: 10, oldestOverdueDays: 4 });
  });
  it("keeps the order the query returned (most overdue first)", () => {
    const rows = toPendingReminderRows([raw("b", "B", 6, 3, 3, 6, 8), raw("a", "A", 13, 7, 6, 10, 4)]);
    assert.deepEqual(rows.map((r) => r.sequenceId), ["b", "a"]);
  });
});

describe("row text", () => {
  it("a sequence with only never-written reminders has no written part", () => {
    assert.equal(rowMeta(row({ pending: 3, notWritten: 3 }), L), "3 todavía sin escribir");
  });
  it("a sequence with only written reminders has no not-written part", () => {
    assert.equal(rowMeta(row({ pending: 2, written: 2 }), L), "2 escritos esperando tu aprobación");
  });
  it("a mix lists both and the oldest overdue", () => {
    assert.equal(rowMeta(row({ pending: 13, written: 7, notWritten: 6, overdue: 10, oldestOverdueDays: 4 }), L), "7 escritos esperando tu aprobación · 6 todavía sin escribir · el más viejo, hace 4 días");
  });
  it("shows no overdue badge when nothing is overdue", () => {
    assert.equal(rowBadges(row({ pending: 2, notWritten: 2 }), L).overdue, null);
  });
  it("uses the singular at exactly 1 and the plural otherwise", () => {
    const one = row({ pending: 1, written: 1, overdue: 1, oldestOverdueDays: 1 });
    assert.deepEqual(rowBadges(one, L), { pending: "1 pendiente", overdue: "1 vencido" });
    assert.equal(rowMeta(one, L), "1 escrito esperando tu aprobación · el más viejo, hace 1 día");
    assert.equal(rowMeta(row({ pending: 2, notWritten: 2 }), L), "2 todavía sin escribir");
    assert.equal(pluralize(2, "uno", "{n} varios"), "2 varios");
  });
});

describe("alert text", () => {
  const rows = [row({ sequenceId: "a", pending: 13, written: 7, notWritten: 6, overdue: 10, oldestOverdueDays: 4 }), row({ sequenceId: "b", pending: 6, written: 3, notWritten: 3, overdue: 6, oldestOverdueDays: 8 })];
  it("sums every sequence and takes the largest overdue", () => {
    assert.deepEqual(summarizePendingReminders(rows), { total: 19, written: 10, notWritten: 9, oldestOverdueDays: 8 });
  });
  it("words the written and not-written sentences", () => {
    assert.equal(alertSentences(summarizePendingReminders(rows), L), "10 recordatorios están escritos y esperan tu aprobación. 9 todavía no se escribieron.");
  });
  it("is singular only when exactly one reminder is pending", () => {
    const one = summarizePendingReminders([row({ pending: 1, notWritten: 1 })]);
    assert.equal(alertSentences(one, L), "Uno todavía no se escribió.");
    assert.equal(alertClosing(one, L), L.remAlertClosingOne);
    assert.equal(alertClosing(summarizePendingReminders(rows), L), L.remAlertClosingMany);
  });
  // Named for what it checks. The page's own "render nothing" guard is
  // `reminderRows.length > 0` in page.tsx, which this does not reach.
  it("an empty list sums to zero", () => {
    assert.equal(summarizePendingReminders([]).total, 0);
  });
});
