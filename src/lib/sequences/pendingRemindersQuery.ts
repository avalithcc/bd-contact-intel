/**
 * Pure builder and view shaping for the Follow-ups "Recordatorios de secuencia" section. Schema-free (no `@/db`) so it
 * is unit-testable without DATABASE_URL, same split as followUp/candidateQuery.ts vs queueQueries.ts.
 *
 * One aggregate, one round trip: a sequence per row, counts via FILTER. Overdue is judged by Postgres' own now(), never
 * a JS Date in the template.
 */
import { sql, type SQL } from "drizzle-orm";
import { daysOverdueReminderSql, overdueReminderSql, pendingReminderSql } from "./pendingReminderSql";

export interface PendingReminderRow {
  sequenceId: string;
  name: string;
  pending: number;
  written: number;
  notWritten: number;
  overdue: number;
  /** Whole days past due for the oldest overdue reminder; 0 when none is overdue. */
  oldestOverdueDays: number;
}

export function buildPendingRemindersQuery(bdId: string): SQL {
  return sql`
    select s.id::text as id, s.name,
           count(*)::int as pending,
           (count(*) filter (where d2.id is not null))::int as written,
           (count(*) filter (where d2.id is null))::int as not_written,
           (count(*) filter (where ${overdueReminderSql("sm")}))::int as overdue,
           coalesce(max(${daysOverdueReminderSql("sm")}) filter (where ${overdueReminderSql("sm")}), 0)::int as oldest_overdue_days
    from sequence s
    join sequence_member sm on sm.sequence_id = s.id
    left join sequence_draft d2 on d2.sequence_member_id = sm.id and d2.step = 2
    where s.owner_bd_id = ${bdId}::uuid and ${pendingReminderSql("sm", "d2")}
    group by s.id, s.name
    order by oldest_overdue_days desc, pending desc, s.name, s.id`;
}

type Raw = Record<string, unknown>;

/** Raw driver rows to typed rows; aggregates arrive as numbers or strings depending on the driver. */
export function toPendingReminderRows(raw: Raw[]): PendingReminderRow[] {
  return raw.map((r) => ({
    sequenceId: String(r.id), name: String(r.name), pending: Number(r.pending), written: Number(r.written),
    notWritten: Number(r.not_written), overdue: Number(r.overdue), oldestOverdueDays: Number(r.oldest_overdue_days),
  }));
}

export interface PendingRemindersSummary {
  total: number;
  written: number;
  notWritten: number;
  oldestOverdueDays: number;
}

export function summarizePendingReminders(rows: PendingReminderRow[]): PendingRemindersSummary {
  return rows.reduce<PendingRemindersSummary>(
    (a, r) => ({ total: a.total + r.pending, written: a.written + r.written, notWritten: a.notWritten + r.notWritten, oldestOverdueDays: Math.max(a.oldestOverdueDays, r.oldestOverdueDays) }),
    { total: 0, written: 0, notWritten: 0, oldestOverdueDays: 0 },
  );
}

/** Picks the singular form at exactly 1, so "1 recordatorios" cannot render. `many` carries an {n} placeholder. */
export const pluralize = (n: number, one: string, many: string): string => (n === 1 ? one : many.replace("{n}", String(n)));

/** Plain strings only: this crosses no client boundary today, but must stay safe if it ever does. */
export interface PendingReminderLabels {
  remPendingOne: string; remPendingMany: string; remOverdueOne: string; remOverdueMany: string;
  remWrittenOne: string; remWrittenMany: string; remNotWrittenOne: string; remNotWrittenMany: string;
  remOldest: string; remDaysOne: string; remDaysMany: string;
  remAlertWrittenOne: string; remAlertWrittenMany: string; remAlertNotWrittenOne: string; remAlertNotWrittenMany: string;
  remAlertClosingOne: string; remAlertClosingMany: string;
}

export const daysText = (n: number, l: PendingReminderLabels): string => pluralize(n, l.remDaysOne, l.remDaysMany);

/** The two count badges of a row; the overdue badge exists only when something is overdue. */
export function rowBadges(r: PendingReminderRow, l: PendingReminderLabels): { pending: string; overdue: string | null } {
  return { pending: pluralize(r.pending, l.remPendingOne, l.remPendingMany), overdue: r.overdue > 0 ? pluralize(r.overdue, l.remOverdueOne, l.remOverdueMany) : null };
}

/** The grey line of a row: written, not written, and the oldest overdue; each part appears only when it is not zero. */
export function rowMeta(r: PendingReminderRow, l: PendingReminderLabels): string {
  const parts: string[] = [];
  if (r.written > 0) parts.push(pluralize(r.written, l.remWrittenOne, l.remWrittenMany));
  if (r.notWritten > 0) parts.push(pluralize(r.notWritten, l.remNotWrittenOne, l.remNotWrittenMany));
  if (r.oldestOverdueDays > 0) parts.push(l.remOldest.replace("{days}", daysText(r.oldestOverdueDays, l)));
  return parts.join(" · ");
}

/** The alert sentences before the "oldest" fragment (which carries markup and is rendered by the page). */
export function alertSentences(s: PendingRemindersSummary, l: PendingReminderLabels): string {
  const parts: string[] = [];
  if (s.written > 0) parts.push(pluralize(s.written, l.remAlertWrittenOne, l.remAlertWrittenMany));
  if (s.notWritten > 0) parts.push(pluralize(s.notWritten, l.remAlertNotWrittenOne, l.remAlertNotWrittenMany));
  return parts.join(" ");
}

/** The sentence after the oldest fragment; singular when exactly one reminder is pending in total. */
export const alertClosing = (s: PendingRemindersSummary, l: PendingReminderLabels): string => pluralize(s.total, l.remAlertClosingOne, l.remAlertClosingMany);
