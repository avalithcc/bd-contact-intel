/**
 * One-off backfill: fetch and store the job-ad text for the companies the outreach
 * producer can actually write to, so a draft stops being generic for lack of data.
 *
 * WHY THIS EXISTS. The draft path fills descriptions lazily, and only for the
 * companies a run planned (AUTO_PROSPECTING_DAILY_CAP, 4/day). Measured on
 * production 2026-12-03: of the 67 companies with a reachable leader and a live
 * fresh posting, only 26 had any stored ad text. The prompt work that landed in
 * #502-#509 cannot apply to a company whose postings have no text, so coverage —
 * not the prompt — was the binding constraint on draft quality.
 *
 * SCOPE. Exactly the postings the draft path would read: the newest
 * MAX_POSTINGS_PER_COMPANY per company, open and fresh (openFreshPostingSql).
 * The gate is the producer's own `verifiedLeaderAtSql`, imported rather than
 * restated, so this script cannot drift from who the producer will write to.
 *
 * COST. Only Greenhouse URLs are fetchable here (fetchGreenhousePostingDescription
 * rejects every other host); Lever, Ashby and Teamtailor arrive in bulk at sync
 * time instead, and self-hosted career sites are out of reach. Fetches run
 * concurrently per company with a 4s timeout each, and the UPDATE is guarded by
 * `description is null`, so a concurrent fill is never overwritten.
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/backfill-reachable-posting-descriptions.ts
 *   npx tsx --env-file=.env scripts/backfill-reachable-posting-descriptions.ts --execute
 *
 * The default is a dry run: it reports what is missing and makes NO request.
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { verifiedLeaderAtSql } from "@/lib/prospecting/producer";
import { openFreshPostingSql } from "@/lib/hiring/openPosting";
import { fillCompanyPostingDescriptions, MAX_POSTINGS_PER_COMPANY } from "@/lib/hiring/postingDescriptionFill";

type Row = Record<string, unknown>;

async function reachableCompanies(): Promise<Array<{ key: string; missing: number; total: number }>> {
  const r = await db.execute<Row>(sql`
    with reachable as (
      select distinct jp.company_key
      from job_posting jp
      where ${openFreshPostingSql("jp")}
        and exists (select 1 from person p where ${verifiedLeaderAtSql("p", "jp.company_key")})
    ),
    ranked as (
      select jp.company_key, jp.description,
             row_number() over (partition by jp.company_key order by jp.posted_at desc nulls last) as rn
      from job_posting jp
      join reachable r on r.company_key = jp.company_key
      where ${openFreshPostingSql("jp")}
    )
    select company_key,
           count(*) filter (where description is null) as missing,
           count(*) as total
    from ranked
    where rn <= ${MAX_POSTINGS_PER_COMPANY}
    group by company_key
    having count(*) filter (where description is null) > 0
    order by count(*) filter (where description is null) desc, company_key
  `);
  return (r as unknown as Row[]).map((x) => ({
    key: String(x.company_key),
    missing: Number(x.missing),
    total: Number(x.total),
  }));
}

async function main() {
  const execute = process.argv.includes("--execute");
  const companies = await reachableCompanies();
  const missing = companies.reduce((a, c) => a + c.missing, 0);
  console.log(`${companies.length} companies with missing ad text, ${missing} postings in scope`);

  if (!execute) {
    for (const c of companies.slice(0, 15)) console.log(`  ${c.key.padEnd(34)} ${c.missing}/${c.total} missing`);
    if (companies.length > 15) console.log(`  ... and ${companies.length - 15} more`);
    console.log("\nDRY RUN — no request made. Re-run with --execute to fetch and store.");
    return;
  }

  let fetched = 0;
  let stillMissing = 0;
  for (const c of companies) {
    const out = await fillCompanyPostingDescriptions(c.key);
    const got = out.filter((p) => p.fetched).length;
    const none = out.filter((p) => p.description === null).length;
    fetched += got;
    stillMissing += none;
    console.log(`  ${c.key.padEnd(34)} +${got} fetched, ${none} still without text`);
  }
  console.log(`\nfetched=${fetched}  still_without_text=${stillMissing}  (of ${missing} missing)`);
}

main().then(() => process.exit(0)).catch((e) => {
  console.error(e);
  process.exit(1);
});
