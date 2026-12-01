/**
 * Thin DB layer for the per-BD daily follow-up queue — touches `@/db`, so
 * (unlike queueSelection.ts/candidateQuery.ts) this file needs a live
 * DATABASE_URL and is not unit-tested directly (same split as
 * src/lib/identity/resolveDb.ts vs. resolve.ts).
 *
 * The sidebar badge count used to live here (`getFollowUpQueueBadgeCount`)
 * but was folded into `src/lib/shell/appShellBadgeCounts.ts` (fresh-review
 * fix: AppLayout was running it as a SEPARATE round trip from the task
 * badge — see that module's doc comment) — deleted here rather than kept
 * as unused dead code.
 */
import { and, asc, eq, exists, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { activity, company, followUpQueueItem, person } from "@/db/schema";
import { addDaysToDateString, argentinaCalendarDate, argentinaInstantDayWindow } from "@/lib/tasks/argentinaDate";
import { WORKED_ACTIVITY_TYPES, workedTodayAtSql } from "@/lib/followUp/queueSelection";
import { notActiveClientCompanySql } from "@/lib/followUp/activeClientExclusion";
import { buildFollowUpInsertQuery, buildFollowUpReentryQuery } from "@/lib/followUp/candidateQuery";
import { shouldAttemptPageBuild, type PageBuildState } from "@/lib/followUp/pageBuildBackoff";
import { carriedOpenItemSql } from "@/lib/followUp/openCycle";
import { rateEventActivityTypesSql, rateReplyActivitySql } from "@/lib/reports/replyRateEvidence";

export interface FollowUpQueueRow {
  id: string;
  personId: string;
  /** The day this row was written. An earlier day than the page's means the item is carried over. */
  queueDate: string;
  /** The ART date the contact entered the queue in this cycle; null only for a row written before follow-up-expiry. */
  cycleStartedOn: string | null;
  position: number;
  state: "pending" | "postponed" | "skipped";
  dueStatus: "replied" | "contacted";
  lastTouchAt: Date;
  firstName: string | null;
  lastName: string | null;
  jobTitle: string | null;
  roleGroup: string | null;
  companyKey: string | null;
  companyName: string | null;
  workedToday: boolean;
  /** True when the queue's own BD has a personal (non-sequence) email_sent to this contact. */
  emailedByMe: boolean;
  /**
   * True when the queue's own BD has a Gmail THREAD with this contact — the
   * only question the email button needs, and deliberately NOT `emailedByMe`.
   * A sequence send goes out through the BD's own mailbox and carries a real
   * `gmailThreadId`, so it is perfectly repliable; `emailedByMe` excludes it
   * because that flag answers "did you write this yourself" for the
   * "Le escribiste" badge. Reusing it made the button offer a cold "Correo"
   * on a thread that was already open (Federico Carossino, 2026-12-01).
   */
  hasOwnThread: boolean;
  /**
   * True when a DATED reply was recorded through a channel this CRM tracks.
   * `dueStatus === "replied"` on its own does not mean that — see
   * `repliedToUsExists`: it can come from an imported LinkedIn conversation
   * with no date and no channel.
   */
  repliedToUs: boolean;
}

/**
 * Correlated EXISTS ("worked today"), reused by both the page read and the
 * badge count — never a per-row query (rule 7). Uses
 * `workedTodayAtSql()` (queueSelection.ts), NOT the raw `activity.created_at`
 * (email-sync brief follow-up fix): for most types the raw log time IS the
 * right signal — a `call` logged today about an event from yesterday still
 * counts, since LOGGING it is the BD's action today — but a synced
 * `email_sent`/`reply_received` row's `created_at` is only when the
 * automated Gmail sync/backfill happened to run, not when the BD did
 * anything. `workedTodayAtSql()` redirects those two types to
 * `metadata.occurredAt` (the real send/receive time) while leaving `call`
 * and everything else on `created_at` — see its doc comment for the full
 * rationale.
 *
 * Fresh-review fix: this used to also require `activity.actorBdId = bdId`
 * (the viewing BD specifically). The approved decision is "ANY activity
 * logged on that contact today, by any BD" — a contact can be worked by a
 * teammate (e.g. covering while the owner is out) and it still counts, same
 * as every other "worked" signal in this app is contact-scoped, not
 * actor-scoped. `WORKED_ACTIVITY_TYPES` (queueSelection.ts) still gates
 * which activity types count.
 *
 * Bug fixed here (2026-09-30, launch-readiness audit): this used to bound
 * `workedAt` — a REAL instant — against `argentinaDayBoundaries(now)`'s
 * `todayStartUtc`/`tomorrowStartUtc`, which are the naive 00:00-UTC scheme
 * built only for `due_at` (see argentinaDate.ts's module doc comment). ART
 * is UTC-3, so an activity logged between ~21:00 and 24:00 ART landed AFTER
 * `tomorrowStartUtc` (tomorrow's date at 00:00 UTC is only 21:00 ART) and
 * failed this window entirely — the BD's own just-logged activity still
 * showed as "not worked today". Fixed by switching to
 * `argentinaInstantDayWindow`, the shared real-instant window helper also
 * used by `appShellBadgeCounts.ts`'s follow-up badge subquery.
 */
function workedTodayExists(now: Date) {
  const { fromUtc, toUtc } = argentinaInstantDayWindow(now);
  const workedAt = workedTodayAtSql();
  return exists(
    db
      .select({ one: sql`1` })
      .from(activity)
      .where(
        and(
          eq(activity.personId, followUpQueueItem.personId),
          inArray(activity.type, [...WORKED_ACTIVITY_TYPES]),
          sql`${workedAt} >= ${fromUtc.toISOString()}::timestamptz`,
          sql`${workedAt} < ${toUtc.toISOString()}::timestamptz`,
        ),
      ),
  );
}

/**
 * Correlated EXISTS ("emailed by me"), same style as `workedTodayExists` — one select, never a per-row query (rule 7).
 * A personal email is an `email_sent` activity with NO `metadata.sequenceId` (a sequence send is not personal), whose
 * actor is the BD this queue row belongs to (`follow_up_queue_item.bd_id`), so every BD sees their own mail only.
 */
function emailedByMeExists() {
  return exists(
    db
      .select({ one: sql`1` })
      .from(activity)
      .where(
        and(
          eq(activity.personId, followUpQueueItem.personId),
          eq(activity.type, "email_sent"),
          eq(activity.actorBdId, followUpQueueItem.bdId),
          sql`${activity.metadata} ->> 'sequenceId' is null`,
        ),
      ),
  );
}

/**
 * Correlated EXISTS ("I have a Gmail thread with this contact"), same style as
 * `emailedByMeExists` — one select, never a per-row query (rule 7).
 *
 * WHY THIS IS NOT `emailedByMeExists`. The two differ on exactly one row kind:
 * a sequence send. `emailedByMeExists` rejects it (`sequenceId is null`),
 * because it answers "did YOU write this, personally" for the "Le escribiste"
 * badge. This one accepts it, because a sequence send leaves through the BD's
 * OWN mailbox (buildReleaseMessage takes an `accountEmail` and its step 2
 * already replies in-thread) and stores a real `gmailThreadId` — so the thread
 * is open and repliable. Measured in production 2026-12-01: swapping the
 * button to this flag gives "Insistir" to 2 people who were being offered a
 * cold "Correo", and takes it from nobody — the "personal mail but no thread"
 * bucket, which today shows an Insistir that silently falls back to a plain
 * compose, is empty.
 *
 * Requiring `actor_bd_id = follow_up_queue_item.bd_id` is what makes the
 * thread repliable AT ALL and not just present: Gmail replies are sent from
 * the signed-in BD's mailbox, and `latestOwnThreadId` on the record page
 * applies the same `actorBdId === meId` test.
 */
function ownThreadExists() {
  return exists(
    db
      .select({ one: sql`1` })
      .from(activity)
      .where(
        and(
          eq(activity.personId, followUpQueueItem.personId),
          eq(activity.type, "email_sent"),
          eq(activity.actorBdId, followUpQueueItem.bdId),
          sql`${activity.metadata} ->> 'gmailThreadId' is not null`,
        ),
      ),
  );
}

/**
 * Correlated EXISTS ("there is a DATED reply we recorded"), same style as
 * `emailedByMeExists` — one select, never a per-row query (rule 7).
 *
 * WHY THE STORED `due_status` IS NOT ENOUGH. `due_status` faithfully records
 * what `person.status` said when the row was selected, and `person.status` is
 * a cache whose `replied` stage can come from a LinkedIn connection:
 * `deriveStatus` promotes a person as soon as any `person_bd_connection` has
 * `received_count > 0` (see its header: `connections(person).{receivedCount>0
 * -> replied}`), carrying no date and no channel. Measured 2026-12-01: of the
 * 3,096 people at `replied`, 2,889 have no reply activity at all and 2,854 of
 * those are explained by a LinkedIn connection — the oldest exchange dated
 * 2015. In the live queue that was 874 of 2,113 rows labelled "Respondió" with
 * nothing inbound ever recorded, against 172 that really replied.
 *
 * The owner reported it from the other end: a contact whose last LinkedIn
 * message was 2024-03-26 and whose two emails (2026-10-06, 2026-11-16) went
 * unanswered was shown as having replied.
 *
 * `rateReplyActivitySql()` is reused rather than restated — it is the same
 * definition "Tasa de respuesta" settled on (replyRateEvidence.ts, owner
 * decision 2026-11-06, "LinkedIn is OUT of this metric, on both sides"), and
 * it reads `activity` ONLY, so LinkedIn history cannot reach it by
 * construction. Not scoped to one BD: a reply to a colleague is still a reply
 * from this person, the same reasoning `workedTodayExists` already applies.
 */
function repliedToUsExists() {
  return exists(
    db
      .select({ one: sql`1` })
      .from(activity)
      .where(
        and(
          eq(activity.personId, followUpQueueItem.personId),
          sql`activity.type in (${rateEventActivityTypesSql()})`,
          rateReplyActivitySql(),
        ),
      ),
  );
}

/** Exported for tests, which pass a rolled-back transaction as `executor`. */
export async function readQueueRows(
  bdId: string,
  queueDate: string,
  now: Date,
  executor: Pick<typeof db, "select"> = db,
): Promise<FollowUpQueueRow[]> {
  const rows = await executor
    .select({
      id: followUpQueueItem.id,
      personId: followUpQueueItem.personId,
      queueDate: followUpQueueItem.queueDate,
      cycleStartedOn: followUpQueueItem.cycleStartedOn,
      position: followUpQueueItem.position,
      state: followUpQueueItem.state,
      dueStatus: followUpQueueItem.dueStatus,
      lastTouchAt: followUpQueueItem.lastTouchAt,
      firstName: person.firstName,
      lastName: person.lastName,
      jobTitle: person.jobTitle,
      // follow-up-role-groups: the card shows which group a contact is in, so a BD can tell at a glance why someone is
      // in today's queue - and spot a group they meant to exclude. Already an indexed column on person; no join added.
      roleGroup: person.roleGroup,
      companyKey: person.companyKey,
      companyName: company.displayName,
      workedToday: workedTodayExists(now),
      emailedByMe: emailedByMeExists(),
      hasOwnThread: ownThreadExists(),
      repliedToUs: repliedToUsExists(),
    })
    .from(followUpQueueItem)
    .innerJoin(person, eq(person.id, followUpQueueItem.personId))
    .leftJoin(company, eq(company.companyKey, person.companyKey))
    .where(
      and(
        // Today's rows, plus every unworked item still open from an earlier day (follow-up-expiry): the Vencidos and the
        // days 1-2 carried items. `carriedOpenItemSql` is the one definition shared with the badge and the expiry job.
        or(
          and(eq(followUpQueueItem.bdId, bdId), eq(followUpQueueItem.queueDate, queueDate)),
          carriedOpenItemSql(bdId, queueDate, argentinaInstantDayWindow(now).fromUtc.toISOString()),
        ),
        // Defense in depth: a person queued this morning could be merged
        // away later the same day (a duplicate cleanup can run any time) —
        // merged persons are hidden from every read in this app (design
        // D1/D6), including a day's already-materialized queue rows.
        isNull(person.mergedIntoId),
        // Owner decision 2026-10-26: rows already materialized today for a
        // company that is (now) an active client are hidden at read time.
        notActiveClientCompanySql(sql`${person.companyKey}`),
      ),
    )
    .orderBy(asc(followUpQueueItem.position));

  return rows.map((r) => ({
    ...r,
    // A carried row whose snooze has lapsed is pending again, whatever state its opening day left it in.
    state: (r.queueDate < queueDate ? "pending" : r.state) as FollowUpQueueRow["state"],
    dueStatus: r.dueStatus as FollowUpQueueRow["dueStatus"],
    workedToday: Boolean(r.workedToday),
    emailedByMe: Boolean(r.emailedByMe),
    hasOwnThread: Boolean(r.hasOwnThread),
    repliedToUs: Boolean(r.repliedToUs),
  }));
}

/**
 * Race-safety: `pg_advisory_xact_lock(hashtextextended(bd_id || ':' ||
 * queue_date, 0))` serializes concurrent first-loads for the SAME (bd, day)
 * — the lock key is computed IN SQL from the two identifying values, so
 * there is no separate JS-side hash function that could drift from it. Two
 * tabs opening at once both call this; the first to acquire the lock
 * re-checks "does today's queue already have rows?" (the caller's own
 * pre-check, done before taking the lock, is only a fast-path hint — it can
 * be stale by the time the lock is granted) and, finding none, computes and
 * inserts the day's up-to-10 rows; the second waits, then acquires the same
 * lock, re-checks, finds the rows the first just committed, and no-ops. The
 * `ON CONFLICT (bd_id, queue_date, person_id) DO NOTHING` on the insert
 * itself (candidateQuery.ts) is the belt-and-suspenders backstop — without
 * the lock it alone would NOT be enough, since two concurrent computations
 * could each independently decide on a different top-10 (e.g. if
 * eligibility data changes between the two reads) and, combined, insert
 * more than 10 rows for the day; the lock guarantees only one computation
 * ever runs.
 */
export async function ensureTodayFollowUpQueue(bdId: string, now: Date, executor: Pick<typeof db, "transaction"> = db): Promise<void> {
  const queueDate = argentinaCalendarDate(now);
  await executor.transaction((tx) => materializeQueueInTx(tx, bdId, queueDate));
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** `ensureTodayFollowUpQueue`'s body on a caller-owned transaction (exported so the scratch-database tests can drive any day). */
export async function materializeQueueInTx(tx: Tx, bdId: string, queueDate: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${bdId} || ':' || ${queueDate}, 0))`);
  const existing = await tx.execute(
    sql`select 1 from ${followUpQueueItem} where bd_id = ${bdId}::uuid and queue_date = ${queueDate}::date limit 1`,
  );
  if (existing.length > 0) return;
  await tx.execute(buildFollowUpInsertQuery(bdId, queueDate));
  await tx.execute(buildFollowUpReentryQuery(bdId, queueDate));
}

/**
 * Read side of the follow-up queue page: a fast path that reads today's
 * already-materialized rows (the common case — one round trip); only on
 * the first view of the Argentina calendar day does it fall through to
 * `ensureTodayFollowUpQueue` (a few extra round trips, but this runs once
 * per BD per day, not once per page view) and re-reads.
 */
export async function getFollowUpQueuePage(
  bdId: string,
  now: Date,
  executor: Pick<typeof db, "select" | "transaction"> = db,
): Promise<FollowUpQueueRow[]> {
  const queueDate = argentinaCalendarDate(now);
  const rows = await readQueueRows(bdId, queueDate, now, executor);
  // "Has today's queue been built?" asks for a row WRITTEN today. The read now also returns items carried over from earlier days
  // (follow-up-expiry), so any non-empty read says nothing about today; a BD with only Vencidos must still get today's entries.
  if (rows.some((r) => r.queueDate === queueDate)) return rows;
  // A BD with nothing new due keeps `rows` free of today's date all day: build once per instance and day (like the shell badge),
  // not on every visit, because the selection scans every person.
  const attemptKey = `${bdId}:${queueDate}`;
  if (!shouldAttemptPageBuild(pageBuildState.get(attemptKey), now.getTime())) return rows;
  try {
    await ensureTodayFollowUpQueue(bdId, now, executor);
  } catch (err) {
    // Same as the shell badge: a failed build must not take the page down. A later visit retries, at most once per
    // PAGE_BUILD_RETRY_MS; logged (BD id, error class and message, no PII) so it lands in the Vercel logs.
    const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    console.error(`[follow-ups] today's queue build failed for bd ${bdId}: ${detail}`);
    pageBuildState.set(attemptKey, { status: "failed", at: now.getTime() });
    return rows;
  }
  pageBuildState.set(attemptKey, { status: "built" });
  return readQueueRows(bdId, queueDate, now, executor);
}

/** (bd, ART day) -> outcome of this server instance's last attempt to build from the page. */
const pageBuildState = new Map<string, PageBuildState>();

/**
 * "Posponer a mañana" / "Omitir hoy" (mockup README decision 5): both leave
 * today's active list without being counted as worked and without logging
 * an activity or needing a reason — the only difference is the `state`
 * value stored, kept for display/analytics. `snoozedUntil` is set to
 * tomorrow's ART calendar date either way — `buildFollowUpInsertQuery`
 * (candidateQuery.ts) excludes this person from selection on any day before
 * `snoozedUntil` arrives, then re-includes them once it does (still subject
 * to every other eligibility rule). Scoped to `bdId` too — defense in depth
 * against a BD acting on another BD's row via a guessed id.
 */
async function setFollowUpItemState(
  itemId: string,
  bdId: string,
  now: Date,
  state: "postponed" | "skipped",
): Promise<void> {
  const snoozedUntil = addDaysToDateString(argentinaCalendarDate(now), 1);
  await db
    .update(followUpQueueItem)
    .set({ state, snoozedUntil, updatedAt: now })
    .where(and(eq(followUpQueueItem.id, itemId), eq(followUpQueueItem.bdId, bdId)));
}

export function postponeFollowUpItem(itemId: string, bdId: string, now: Date): Promise<void> {
  return setFollowUpItemState(itemId, bdId, now, "postponed");
}

export function skipFollowUpItem(itemId: string, bdId: string, now: Date): Promise<void> {
  return setFollowUpItemState(itemId, bdId, now, "skipped");
}
