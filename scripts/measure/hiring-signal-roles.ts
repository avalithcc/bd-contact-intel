/**
 * Read-only: which roles do our target companies ACTUALLY advertise?
 *
 * Written to fix a mis-trained external config, not to answer a CRM question. Sellbird's "hiring" discovery preset
 * searches for companies whose own careers page lists one of its configured hiring_signals roles, and FALLS BACK to
 * the ICP titles when that list is empty. Its trained ICP titles are the decision makers (CTO, VP of Engineering,
 * Head of Talent Acquisition), so an empty hiring_signals list would have searched for companies recruiting
 * EXECUTIVES - the opposite of the signal we want, which is a company opening engineering capacity it could
 * subcontract.
 *
 * So the roles have to come from what our targets actually post, not from a guess. This prints them.
 *
 * WHICH POSTINGS COUNT, and why each predicate is here rather than implied:
 *  - closed_at is null  : an open requisition. A closed one is history, and history does not tell us what to search
 *                         for now.
 *  - is_it = true       : computed from the title by src/lib/hiring/classify.ts. Non-IT postings (sales, finance)
 *                         are not capacity we sell.
 *  - market in latam,us : src/lib/hiring/markets.ts classifies this from `location`. It is the owner's hard gate
 *                         (serviceable market), so a role that only ever appears outside it is not a role to search
 *                         for. NULL market is functionally "other" per the schema comment, so it is excluded by the
 *                         IN list rather than by a separate test.
 *
 * Titles are lowercased and collapsed on whitespace only. Deliberately NOT stemmed or bucketed into role groups:
 * the output feeds a web-search phrase, so the exact words a careers page uses are the point. Bucketing would
 * average away the very wording the search needs.
 *
 * GUARD SCOPE: the read-only guard covers the one connection it is set on, not the pool; every read here is
 * sequential and issues no write.
 *
 * Usage: npx tsx --env-file=.env scripts/measure/hiring-signal-roles.ts
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { openPostingSql } from "@/lib/hiring/openPosting";

const TOP_N = 60;

async function main() {
  await db.execute(sql`set session characteristics as transaction read only`);

  const titles = [
    ...(await db.execute<{ title: string; postings: number; companies: number }>(sql`
      select lower(regexp_replace(btrim(title), '\\s+', ' ', 'g')) as title,
             count(*)::int as postings,
             count(distinct company_key)::int as companies
      from job_posting
      where ${openPostingSql("job_posting")}
        and is_it = true
        and market in ('latam', 'us')
      group by 1
      order by companies desc, postings desc
      limit ${TOP_N}
    `)),
  ];

  const [totals] = [
    ...(await db.execute<{ postings: number; companies: number; distinct_titles: number }>(sql`
      select count(*)::int as postings,
             count(distinct company_key)::int as companies,
             count(distinct lower(regexp_replace(btrim(title), '\\s+', ' ', 'g')))::int as distinct_titles
      from job_posting
      where ${openPostingSql("job_posting")}
        and is_it = true
        and market in ('latam', 'us')
    `)),
  ];

  // The split matters for the search phrase: a role that many companies post is a pattern worth searching for; one
  // that a single company posts 40 times is that company's hiring spree, not a market signal.
  console.log(`open IT postings in latam+us: ${totals?.postings ?? 0} across ${totals?.companies ?? 0} companies`);
  console.log(`distinct normalized titles  : ${totals?.distinct_titles ?? 0}\n`);
  console.log(`top ${TOP_N} titles by HOW MANY COMPANIES post them (not by posting count):\n`);
  console.log(`  companies  postings  title`);
  for (const t of titles) {
    console.log(`  ${String(t.companies).padStart(9)}  ${String(t.postings).padStart(8)}  ${t.title}`);
  }

  if (titles.length === 0) {
    console.log(`\n  No open IT postings in the serviceable market. Nothing to derive: do NOT invent a role list.`);
  }

  process.exit(0);
}

void main();
