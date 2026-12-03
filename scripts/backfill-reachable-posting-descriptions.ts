/**
 * One-off backfill: fetch and store the job-ad text for the companies the outreach
 * producer can write to, so a draft stops being generic for lack of data.
 *
 * WHY THIS EXISTS. The draft path fills descriptions lazily, and only for the
 * companies a run planned (AUTO_PROSPECTING_DAILY_CAP, 4/day). Measured on
 * production 2026-12-03: of the 67 companies with a reachable leader and a live
 * fresh posting, only 26 had any stored ad text. The prompt work that landed in
 * #502-#509 cannot apply to a company whose postings have no text, so coverage —
 * not the prompt — was the binding constraint on draft quality.
 *
 * SCOPE. Which POSTINGS get text is never decided here: both the count and the
 * fetch go through the draft path's own selector (readStoredPostingDescriptions
 * and fillCompanyPostingDescriptions, which share selectCompanyPostings). An
 * earlier version of this script re-derived that window in SQL and got it wrong
 * twice over — it ordered by `posted_at` where the selector orders by
 * `coalesce(posted_at, first_seen), id`, and it never filtered `is_it`, so
 * non-IT postings could fill the window and mask IT ones that had no text. That
 * silently SKIPPED companies whose real window had gaps. Never restate the
 * window; ask the selector.
 *
 * Which COMPANIES are in scope is the producer's gate — `verifiedLeaderAtSql`
 * plus a live fresh IT posting at a known company — imported, not restated. It
 * is deliberately a SUPERSET of what the planner will draft: the serviceable
 * market gate (plan.ts, `no_serviceable_market`) is NOT applied here, because a
 * company that fails it today can pass it tomorrow when a US or LATAM posting
 * appears, and stored text costs nothing to keep.
 *
 * COST. Only Greenhouse URLs are fetchable (fetchGreenhousePostingDescription
 * rejects every other host before making a request, so a non-Greenhouse posting
 * costs nothing); Lever, Ashby and Teamtailor arrive in bulk at sync time, and
 * self-hosted careers sites are out of reach. A posting that already has text is
 * never re-fetched, so a re-run is cheap. A Greenhouse 404 is NOT cached and
 * costs one request on every run.
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/backfill-reachable-posting-descriptions.ts
 *   npx tsx --env-file=.env scripts/backfill-reachable-posting-descriptions.ts --execute
 *   npx tsx --env-file=.env scripts/backfill-reachable-posting-descriptions.ts --execute --limit=10
 *
 * The default is a dry run: it reads stored text and makes NO request.
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { verifiedLeaderAtSql } from "@/lib/prospecting/producer";
import { openFreshPostingSql } from "@/lib/hiring/openPosting";
import { fillCompanyPostingDescriptions, readStoredPostingDescriptions } from "@/lib/hiring/postingDescriptionFill";

type Row = Record<string, unknown>;

/** The producer's own gate (producer.ts): a reachable leader, a live fresh IT posting, a known company. */
async function reachableCompanies(): Promise<string[]> {
  const r = await db.execute<Row>(sql`
    select distinct jp.company_key
    from job_posting jp
    where ${openFreshPostingSql("jp")}
      and jp.is_it = true
      and exists (select 1 from company c where c.company_key = jp.company_key)
      and exists (select 1 from person p where ${verifiedLeaderAtSql("p", "jp.company_key")})
    order by 1
  `);
  return (r as unknown as Row[]).map((x) => String(x.company_key));
}

function parseLimit(): number {
  const arg = process.argv.find((a) => a.startsWith("--limit="));
  const n = arg ? Number.parseInt(arg.slice("--limit=".length), 10) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? n : Number.POSITIVE_INFINITY;
}

async function main() {
  const execute = process.argv.includes("--execute");
  const limit = parseLimit();
  const all = await reachableCompanies();
  const keys = Number.isFinite(limit) ? all.slice(0, limit) : all;
  console.log(`${all.length} reachable companies${keys.length < all.length ? `, taking ${keys.length} (--limit)` : ""}`);

  if (!execute) {
    let missing = 0;
    let gapped = 0;
    for (const key of keys) {
      // The selector itself, one SELECT, no request: the true window the prompt reads.
      const rows = await readStoredPostingDescriptions(key);
      const none = rows.filter((p) => p.description === null).length;
      if (none > 0) {
        gapped += 1;
        missing += none;
        console.log(`  ${key.padEnd(34)} ${none}/${rows.length} without text`);
      }
    }
    console.log(`\nDRY RUN — no request made. ${gapped} companies with gaps, ${missing} postings without text.`);
    return;
  }

  let fetched = 0;
  let stillMissing = 0;
  for (const key of keys) {
    const out = await fillCompanyPostingDescriptions(key);
    const got = out.filter((p) => p.fetched).length;
    const none = out.filter((p) => p.description === null).length;
    fetched += got;
    stillMissing += none;
    if (got > 0 || none > 0) console.log(`  ${key.padEnd(34)} +${got} fetched, ${none} still without text`);
  }
  console.log(`\nfetched=${fetched}  still_without_text=${stillMissing}`);
}

main().then(() => process.exit(0)).catch((e) => {
  console.error(e);
  process.exit(1);
});
