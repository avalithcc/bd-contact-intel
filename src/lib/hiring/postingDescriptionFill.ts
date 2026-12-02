import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { jobPosting } from "@/db/schema";
import { openFreshPostingCondition } from "./openPosting";
import { fetchGreenhousePostingDescription } from "./postingDescriptionFetch";

/**
 * Why 5, and why per company: the useful thing to tell a prospect is the
 * PATTERN across a company's open roles (four Clara postings were all
 * Staff/Lead IC and three said "hands-on, not people-management", which no
 * single posting shows). So the unit is the company's few most recent live IT
 * roles, not one posting. The cap bounds both the outgoing calls and the text
 * that will end up in a prompt; beyond five, extra roles add length, not signal.
 */
export const MAX_POSTINGS_PER_COMPANY = 5;

export interface PostingWithDescription {
  id: string;
  title: string;
  url: string;
  description: string | null;
  /** True when this call fetched the text (false: already stored, or nothing could be fetched). */
  fetched: boolean;
}

/** The company's live IT postings to describe (newest first, capped), straight from the table. One SELECT. */
async function selectCompanyPostings(companyKey: string) {
  return db
    .select({
      id: jobPosting.id,
      title: jobPosting.title,
      url: jobPosting.url,
      description: jobPosting.description,
    })
    .from(jobPosting)
    .where(and(eq(jobPosting.companyKey, companyKey), eq(jobPosting.isIt, true), openFreshPostingCondition()))
    // Ranking is "newest first" by coalesce(posted_at, first_seen); ELIGIBILITY
    // (openFreshPostingCondition, above) uses least(posted_at, first_seen).
    // They answer different questions: which roles are the current picture of
    // the company's hiring, versus is this posting old enough to be stale.
    .orderBy(desc(sql`coalesce(${jobPosting.postedAt}, ${jobPosting.firstSeen})`), jobPosting.id)
    .limit(MAX_POSTINGS_PER_COMPANY);
}

/**
 * Stored descriptions only: one SELECT and NO outgoing request, so the draft path can use it without a time budget. Postings whose
 * text was never fetched come back with `description: null` (buildPostingNotes skips them).
 */
export async function readStoredPostingDescriptions(companyKey: string): Promise<Array<{ title: string; description: string | null }>> {
  return selectCompanyPostings(companyKey);
}

/**
 * Returns up to MAX_POSTINGS_PER_COMPANY live IT postings for the company,
 * newest first, fetching any missing description. Postings that already have
 * one cost zero network calls, so a repeat draft makes none. With
 * `persist: false` it fetches but writes nothing.
 *
 * Two limits to know about, both deliberate. (1) Negative results are not
 * cached: a stale posting we still hold open whose board now returns 404 costs
 * one call on EVERY fill, up to 5 per draft (measured on prod: 177 such
 * postings across 17 companies; one company alone has 77 from a dead Lever
 * slug). Whoever wires this into the draft path should care. (2) A stored
 * description is never refreshed when the posting is edited: the list adapter
 * leaves it undefined and sync.ts coalesces, so the first text we got stays.
 * Acceptable for a prompt signal; it is a choice, not an oversight.
 *
 * The description is optional enrichment, so a failed write is logged and the
 * fetched texts are still returned: a draft must never fail because a
 * bookkeeping write did (same stance as recordSyncRun in sync.ts).
 *
 * Reads: one SELECT. Writes: at most one batched UPDATE, guarded by
 * `description is null` so a concurrent fill is never overwritten. Fetches
 * run concurrently; they are network calls, not pool work.
 */
export async function fillCompanyPostingDescriptions(
  companyKey: string,
  opts: { persist?: boolean } = {},
): Promise<PostingWithDescription[]> {
  const persist = opts.persist ?? true;
  const rows = await selectCompanyPostings(companyKey);

  const out: PostingWithDescription[] = await Promise.all(
    rows.map(async (r) => {
      if (r.description !== null) return { ...r, fetched: false };
      const text = await fetchGreenhousePostingDescription(r.url);
      return { ...r, description: text, fetched: text !== null };
    }),
  );

  const toStore = out.filter((p) => p.fetched && p.description !== null);
  if (persist && toStore.length > 0) {
    try {
      const values = sql.join(
        toStore.map((p) => sql`(${p.id}::uuid, ${p.description}::text)`),
        sql`, `,
      );
      await db.execute(sql`
        update job_posting set description = v.pd_text
        from (values ${values}) as v(pd_id, pd_text)
        where job_posting.id = v.pd_id and job_posting.description is null
      `);
    } catch (err) {
      console.error(`job_posting description write failed for ${companyKey}:`, err);
    }
  }
  return out;
}
