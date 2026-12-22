/**
 * DB half of the LinkedIn post poll: who is due, what a poll attempt left behind, and the idempotent signal writer.
 * Imports `db`, so it is covered by tests/db/linkedinPostPoll.test.ts (scratch database), not by test:unit.
 */
import { and, eq, isNull, like, sql } from "drizzle-orm";
import { db } from "@/db";
import { hiringDiscoveryLead, person, personPostPoll, type NewSignal } from "@/db/schema";
import { LEADERSHIP_ROLE_GROUPS } from "@/lib/hiring/leadership";
import type { PostLead } from "@/lib/hiring/postPoll";

/**
 * The population the sweep may poll: live, with a LinkedIn profile key, in a leadership role group. The same predicate
 * scripts/measure/linkedin-repoll-population.ts sized; keep the two in step.
 */
export const pollablePersonSql = and(
  isNull(person.mergedIntoId),
  like(person.profileKey, "linkedin.com/in/%"),
  sql`${person.roleGroup} in (${sql.join(LEADERSHIP_ROLE_GROUPS.map((g) => sql`${g}`), sql`, `)})`,
);

/**
 * The persons worth polling, stalest attempt first, in ONE round trip. A person with no `person_post_poll` row (never polled) sorts
 * first, except that a person holding a pending paid run goes before everyone. Due means: never polled, OR last attempted more than `refreshHours` ago, OR a paid run is still pending (resume it now: it is already billed;
 * the caller drops one older than POST_POLL_PENDING_ABANDON_HOURS, measured from the run's creation). Ordering on the last ATTEMPT, not the last success, so a failing person cannot starve the
 * rest. `count(*) over ()` is the total due before the limit, so the run can say what it left.
 */
export async function selectDuePersons(limit: number, refreshHours: number, database: Pick<typeof db, "select"> = db) {
  if (!Number.isInteger(refreshHours) || refreshHours <= 0) throw new Error(`selectDuePersons: refreshHours must be a positive integer, got ${refreshHours}`);
  const rows = await database
    .select({
      personId: person.id,
      profileKey: person.profileKey,
      pendingRunId: personPostPoll.pendingRunId,
      polledAt: personPostPoll.polledAt,
      total: sql<string>`count(*) over ()`,
    })
    .from(person)
    .leftJoin(personPostPoll, eq(personPostPoll.personId, person.id))
    .where(
      and(
        pollablePersonSql,
        sql`(${personPostPoll.polledAt} is null or ${personPostPoll.pendingRunId} is not null or ${personPostPoll.polledAt} < now() - make_interval(hours => ${refreshHours}::int))`,
      ),
    )
    // A pending run is already PAID (and may expire server-side), so finishing it is cheaper than starting anything else: it goes
    // ahead of every never-polled person (bounded: abandonStalePending gives up on a run after 24h). Then stalest attempt first.
    .orderBy(sql`(${personPostPoll.pendingRunId} is not null) desc`, sql`${personPostPoll.polledAt} asc nulls first`, person.id)
    .limit(limit);
  return {
    rows: rows.map((r) => ({ personId: r.personId, profileKey: r.profileKey as string, pendingRunId: r.pendingRunId, polledAt: r.polledAt })),
    total: rows[0] ? Number(rows[0].total) : 0,
  };
}

export interface PollOutcome {
  personId: string;
  /** The id of a paid run that outlived our deadline; null once it was read, or when there never was one. */
  pendingRunId: string | null;
  /** Null when the attempt succeeded. */
  pollError: string | null;
}

/** Stamps the attempt for every person in ONE statement. Each outcome replaces the previous one whole: the run id and the error are never carried over. */
export async function savePollOutcomes(outcomes: readonly PollOutcome[], at: Date, database: Pick<typeof db, "insert"> = db): Promise<void> {
  if (outcomes.length === 0) return;
  await database
    .insert(personPostPoll)
    .values(outcomes.map((o) => ({ personId: o.personId, polledAt: at, pendingRunId: o.pendingRunId, pollError: o.pollError })))
    .onConflictDoUpdate({
      target: personPostPoll.personId,
      // polled_at is the AGE of an unread run: re-saving the SAME pending id leaves it alone, so the abandon cutoff (abandonStalePending)
      // counts from the run's creation and a retry loop cannot keep it young. A new id, or no pending run, stamps the attempt.
      set: { polledAt: sql`case when excluded.pending_run_id is not null and excluded.pending_run_id = ${personPostPoll.pendingRunId} then ${personPostPoll.polledAt} else excluded.polled_at end`, pendingRunId: sql`excluded.pending_run_id`, pollError: sql`excluded.poll_error` },
    });
}

/**
 * Records the signals in ONE statement and returns how many were NEW. Idempotent by the database: signal_linkedin_post_unique is
 * the arbiter, so a re-poll, a duplicate inside the batch and two overlapping runs all land as no-ops. The conflict target is
 * explicit (the expression and the predicate of that index, as in src/lib/prospecting/producer.ts), so a unique index added to
 * signal later still fails loudly instead of being swallowed. Raw SQL because drizzle cannot name an expression index as a target.
 */
export async function recordPostSignals(rows: readonly NewSignal[], database: Pick<typeof db, "execute"> = db): Promise<number> {
  if (rows.length === 0) return 0;
  const values = sql.join(
    rows.map((r) => sql`(${r.personId}::uuid, ${r.source}, ${JSON.stringify(r.data)}::jsonb, null)`),
    sql`, `,
  );
  const inserted = await database.execute(sql`
    insert into signal (person_id, source, data, actor_bd_id)
    values ${values}
    on conflict ((data->>'postUrl')) where source = 'linkedin_post' do nothing
    returning id::text as id
  `);
  return Array.from(inserted).length;
}

/**
 * Stores the discovery leads of ONE polled person and returns how many were NEW. Idempotent by the database on the normalised post URL
 * (the leads come from buildPostSignalRows, which normalises). The conflict target is explicit, so a unique index added to the table
 * later still fails loudly instead of being swallowed.
 *
 * A repeat sighting changes NOTHING: DO NOTHING keeps the status, the text, the reason and the first finder. A lead somebody dismissed
 * must stay dismissed, and the post is the same post however many people reshare it.
 */
export async function recordDiscoveryLeads(foundViaPersonId: string, leads: readonly PostLead[], database: Pick<typeof db, "insert"> = db): Promise<number> {
  if (leads.length === 0) return 0;
  const inserted = await database
    .insert(hiringDiscoveryLead)
    .values(leads.map((l) => ({ postUrl: l.postUrl, authorSlug: l.authorSlug, authorProfileKey: l.authorProfileKey, authorship: l.authorship, foundViaPersonId, postText: l.text, reason: l.reason })))
    .onConflictDoNothing({ target: hiringDiscoveryLead.postUrl })
    .returning({ id: hiringDiscoveryLead.id });
  return inserted.length;
}

export interface LeadAuthorRow {
  /** Decoded, display only. The author's identity (grouping and CRM match) is the normalised profile key. */
  authorSlug: string;
  /** Posts of this author still 'new'. */
  newPosts: number;
  /** When the newest of those posts was found. */
  newestAt: Date;
  latestPostUrl: string;
  latestReason: string;
  /** The live person row for this author (a merged row resolves to what it was merged into); null when the author is not in the CRM. */
  crmPersonId: string | null;
}

/** Read-time CRM check; person.profile_key is unique; author_profile_key was made by the same normaliser (see PostLead.authorProfileKey), so no format is restated here. */
const notInCrmSql = sql`and not exists (select 1 from person p where p.profile_key = l.author_profile_key)`;

/**
 * The discovery queue: authors with at least one 'new' lead, newest first, with whether each is already in the CRM. ONE round trip.
 * Leads with no author cannot be grouped by author and are left out. The CRM check is read-time (person.profile_key is unique, so
 * the join cannot fan out) and `excludeInCrm` applies it BEFORE the limit, so the limit counts only authors a BD can act on.
 * The raw rows come back as strings for counts and timestamps (postgres-js), so they are normalised here.
 */
export async function selectLeadAuthors(limit: number, o: { excludeInCrm?: boolean } = {}, database: Pick<typeof db, "execute"> = db): Promise<LeadAuthorRow[]> {
  const n = Math.min(Math.max(Math.trunc(limit), 1), 200);
  const rows = await database.execute<{ dl_key: string; dl_slug: string; dl_posts: string | number; dl_newest: Date | string; dl_url: string; dl_reason: string; crm_person_id: string | null }>(sql`
    with dl_authors as (
      select
        l.author_profile_key as dl_key,
        min(l.author_slug) as dl_slug,
        count(*) as dl_posts,
        max(l.created_at) as dl_newest,
        (array_agg(l.post_url order by l.created_at desc, l.id))[1] as dl_url,
        (array_agg(l.reason order by l.created_at desc, l.id))[1] as dl_reason
      from hiring_discovery_lead l
      where l.status = 'new' and l.author_profile_key is not null
        ${o.excludeInCrm === true ? notInCrmSql : sql``}
      group by l.author_profile_key
      order by max(l.created_at) desc, l.author_profile_key
      limit ${n}
    )
    select a.dl_key, a.dl_slug, a.dl_posts, a.dl_newest, a.dl_url, a.dl_reason, coalesce(p.merged_into_id, p.id)::text as crm_person_id
    from dl_authors a
    left join person p on p.profile_key = a.dl_key
    order by a.dl_newest desc, a.dl_key
  `);
  return Array.from(rows).map((r) => ({
    authorSlug: r.dl_slug,
    newPosts: Number(r.dl_posts),
    newestAt: new Date(r.dl_newest),
    latestPostUrl: r.dl_url,
    latestReason: r.dl_reason,
    crmPersonId: r.crm_person_id,
  }));
}
