/**
 * DB glue for the 08:30 ART daily task-reminder digest
 * (src/app/api/tasks/digest/route.ts). Imports `db` (side-effecting,
 * requires DATABASE_URL) so — same convention as
 * src/lib/contacts/manualSignalDb.ts — this file is not unit-tested
 * directly; the tested logic lives in src/lib/tasks/digest.ts (pure
 * grouping/rendering) and src/lib/tasks/argentinaDate.ts (pure day math).
 */
import { and, asc, desc, eq, gte, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { activity, bd, company, followUpQueueItem, person, task, taskDigestSend } from "@/db/schema";
import { FOLLOW_UP_EXPIRY_DAYS } from "@/lib/followUp/cycle";
import { openCycleRowSql } from "@/lib/followUp/openCycle";
import { EXPIRY_WARNING_DAYS, type DigestFollowUpRow, type DigestTask } from "@/lib/tasks/digest";
import { addDaysToDateString } from "@/lib/tasks/argentinaDate";
import { abandonedClaimCutoff } from "@/lib/tasks/digestClaim";
import { type DigestBounceDbRow } from "@/lib/tasks/digestBounces";

export interface DigestTaskRow extends DigestTask {
  bdId: string;
  bdEmail: string;
  bdName: string;
}

/**
 * One batched read for every BD's due-or-overdue open tasks (engineering
 * rule: "Batched reads — one query for all BDs' open tasks, not one per
 * BD"). Bounded by `before` (ART "tomorrow starts", so nothing due in the
 * future is ever fetched) and `limit` (data-builder rule: every read has a
 * LIMIT, even though this table is small today). Ordered by `bdId` so the
 * caller can group consecutive rows per BD in one pass without a Map lookup
 * per row, though a Map is used anyway for clarity.
 */
export async function getDigestTasksForAllBds(before: Date, limit = 5000): Promise<DigestTaskRow[]> {
  const rows = await db
    .select({
      id: task.id,
      title: task.title,
      dueAt: task.dueAt,
      personId: task.personId,
      companyKey: task.companyKey,
      subjectPersonFirstName: person.firstName,
      subjectPersonLastName: person.lastName,
      subjectPersonCompany: person.company,
      subjectCompanyName: company.displayName,
      bdId: bd.id,
      bdEmail: bd.email,
      bdName: bd.name,
    })
    .from(task)
    .innerJoin(bd, eq(task.assignedToBdId, bd.id))
    .leftJoin(person, eq(task.personId, person.id))
    .leftJoin(company, eq(task.companyKey, company.companyKey))
    .where(and(eq(task.status, "open"), isNotNull(task.dueAt), lt(task.dueAt, before)))
    .orderBy(asc(bd.id), asc(task.dueAt))
    .limit(limit);

  // `dueAt` is NOT NULL by the WHERE clause above, but the column itself is
  // nullable in the schema, so drizzle's inferred type is `Date | null` —
  // narrow it here once instead of forcing every caller to re-check.
  return rows.map((row) => ({ ...row, dueAt: row.dueAt! }));
}

export interface DigestFollowUpDbRow extends DigestFollowUpRow {
  bdId: string;
  bdEmail: string;
  bdName: string;
}

/**
 * One batched read for every BD's queue items that are still open and about to expire (the follow-up warning in the digest).
 * "Still open" is `openCycleRowSql()`, the SAME predicate the day-10 expiry job uses (dropQueries.ts), so the email never warns
 * about an item the job would not drop. The cycle-date window keeps only items with `EXPIRY_WARNING_DAYS` or fewer days left
 * (cycle began 7-10 days before `today`, an ART date) and uses the (bd_id, queue_date) neighbourhood of a small table; capped by
 * `limit`. The page's own `selectExpiringFollowUps` re-applies the exact threshold, so this window only bounds the read.
 */
export async function getExpiringFollowUpsForAllBds(
  today: string,
  limit = 5000,
  executor: Pick<typeof db, "select"> = db,
): Promise<DigestFollowUpDbRow[]> {
  const oldest = addDaysToDateString(today, -FOLLOW_UP_EXPIRY_DAYS);
  const newest = addDaysToDateString(today, -(FOLLOW_UP_EXPIRY_DAYS - EXPIRY_WARNING_DAYS));
  const rows = await executor
    .select({
      personId: person.id,
      firstName: person.firstName,
      lastName: person.lastName,
      company: sql<string | null>`coalesce(${company.displayName}, ${person.company})`,
      cycleStartedOn: followUpQueueItem.cycleStartedOn,
      bdId: bd.id,
      bdEmail: bd.email,
      bdName: bd.name,
    })
    .from(followUpQueueItem)
    .innerJoin(bd, eq(followUpQueueItem.bdId, bd.id))
    .innerJoin(person, eq(followUpQueueItem.personId, person.id))
    .leftJoin(company, eq(person.companyKey, company.companyKey))
    .where(
      and(
        sql`${followUpQueueItem.cycleStartedOn} >= ${oldest}::date`,
        sql`${followUpQueueItem.cycleStartedOn} <= ${newest}::date`,
        openCycleRowSql(),
      ),
    )
    .orderBy(asc(bd.id), asc(followUpQueueItem.cycleStartedOn))
    .limit(limit);
  return rows.map((r) => ({ ...r, cycleStartedOn: r.cycleStartedOn! }));
}

/**
 * Claims one BD's digest send for one Argentina calendar date — the
 * idempotency gate (idempotency rule: "the cron claims the row BEFORE
 * sending"). Returns the claimed row's id when this call may send, `null`
 * when it must not (already `sent`, a deliberately-unretried `failed`, or
 * legitimately claimed by a still-running invocation) — the caller must
 * send only when it gets an id back.
 *
 * Two paths can produce a claim:
 * 1. A fresh insert (`on conflict (bd_id, send_date) do nothing`) — the
 *    common case, no row existed yet for (bdId, sendDate).
 * 2. A reclaim of an abandoned row (digest-hardening backlog): if a row
 *    already exists, it can only be because the fresh insert above
 *    conflicted, so this reaches an atomic `UPDATE ... WHERE status =
 *    'pending' AND created_at < abandonedClaimCutoff(now)`. Setting
 *    `created_at` to `now` in that same UPDATE both re-arms the
 *    abandonment clock for this new attempt and makes the race safe: two
 *    concurrent runs hitting this UPDATE for the same row can never both
 *    get an id back, because whichever commits first moves `created_at`
 *    past the other's cutoff before it re-evaluates the WHERE clause.
 */
export async function claimDigestSend(bdId: string, sendDate: string, now: Date): Promise<string | null> {
  const [inserted] = await db
    .insert(taskDigestSend)
    .values({ bdId, sendDate, status: "pending" })
    .onConflictDoNothing({ target: [taskDigestSend.bdId, taskDigestSend.sendDate] })
    .returning({ id: taskDigestSend.id });
  if (inserted) return inserted.id;

  const cutoff = abandonedClaimCutoff(now);
  const [reclaimed] = await db
    .update(taskDigestSend)
    .set({ createdAt: now })
    .where(
      and(
        eq(taskDigestSend.bdId, bdId),
        eq(taskDigestSend.sendDate, sendDate),
        eq(taskDigestSend.status, "pending"),
        lt(taskDigestSend.createdAt, cutoff),
      ),
    )
    .returning({ id: taskDigestSend.id });
  return reclaimed?.id ?? null;
}

export interface DigestSendCounts {
  subject: string;
  todayCount: number;
  overdueCount: number;
  yesterdayCount: number;
}

export async function markDigestSent(id: string, info: DigestSendCounts): Promise<void> {
  await db
    .update(taskDigestSend)
    .set({
      status: "sent",
      subject: info.subject,
      todayCount: info.todayCount,
      overdueCount: info.overdueCount,
      yesterdayCount: info.yesterdayCount,
      sentAt: new Date(),
    })
    .where(eq(taskDigestSend.id, id));
}

/** `error` must already be sanitized — see src/lib/tasks/sendErrorSanitizer.ts. */
export async function markDigestFailed(id: string, error: string): Promise<void> {
  await db.update(taskDigestSend).set({ status: "failed", error }).where(eq(taskDigestSend.id, id));
}

/** When each BD's last `sent` digest went out; a BD with none is absent. One grouped read over a table with a row per BD per day. */
export async function getLastSentDigestAtByBd(): Promise<Map<string, Date>> {
  const rows = await db
    .select({ bdId: taskDigestSend.bdId, lastSentAt: sql<Date | string | null>`max(${taskDigestSend.sentAt})` })
    .from(taskDigestSend)
    .where(eq(taskDigestSend.status, "sent"))
    .groupBy(taskDigestSend.bdId);
  // Raw aggregates come back as strings; normalize here.
  return new Map(rows.flatMap((r) => (r.lastSentAt === null ? [] : [[r.bdId, new Date(r.lastSentAt)] as const])));
}

/**
 * Every `email_bounced` activity recorded since `since`, with the BD whose mailbox saw the notification
 * (`activity.actor_bd_id`, so a BD is only ever told about their own) and the contact. One batched read; the per-BD
 * window is then applied by `selectBounceRowsByBd`. Merged-away contacts are skipped: their record is not the live one.
 *
 * `since` is the EARLIEST window across the BDs (`earliestBounceWindowStart`), not a flat 7 days. A flat 7 days made the
 * row cap below bite up to seven times sooner for nothing, because most BDs only ever read 24 hours.
 *
 * TWO THINGS ABOUT THE CAP, both of which were silent before. The order is `created_at desc` ACROSS all BDs, so hitting
 * the cap drops the oldest rows overall instead of amputating whichever BDs sort last by id — the previous
 * `asc(bd.id)` ordering meant one mass bounce could cost a whole BD their entire digest while nothing was logged.
 * And reaching the cap is now logged, because "a BD quietly got no digest" is not something to discover from a user
 * report. One bounce writes one activity per contact holding the address, so a single dead domain can produce hundreds
 * of rows and this is reachable.
 */
export async function getRecentBounceRowsForAllBds(since: Date, limit = 2000): Promise<DigestBounceDbRow[]> {
  const rows = await db
    .select({
      personId: person.id,
      firstName: person.firstName,
      lastName: person.lastName,
      company: sql<string | null>`coalesce(${company.displayName}, ${person.company})`,
      createdAt: activity.createdAt,
      metadata: activity.metadata,
      bdId: bd.id,
      bdEmail: bd.email,
      bdName: bd.name,
    })
    .from(activity)
    .innerJoin(bd, eq(activity.actorBdId, bd.id))
    .innerJoin(person, eq(activity.personId, person.id))
    .leftJoin(company, eq(person.companyKey, company.companyKey))
    .where(and(eq(activity.type, "email_bounced"), gte(activity.createdAt, since), isNull(person.mergedIntoId)))
    .orderBy(desc(activity.createdAt))
    .limit(limit);
  if (rows.length === limit) {
    console.error(`[tasks-digest] bounce_read_hit_cap ${JSON.stringify({ limit, since: since.toISOString() })}`);
  }
  return rows.map((r) => ({ ...r, metadata: (r.metadata ?? null) as Record<string, unknown> | null }));
}
