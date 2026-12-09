/**
 * Read-only: the companies the CRM already knows are hiring, as a seed list for an external contact finder.
 *
 * WHY THIS DIRECTION. The first Sellbird run discovered 380 companies from scratch and its hiring signal fired on
 * only 7 of them, because only 7 had a readable ATS feed; the other 158 "hiring role" readings were button text
 * scraped off hand-built careers pages ("Apply", "Contact Sales"). The CRM holds the same signal far better: 2,062
 * open IT postings across 134 companies, read from ATS feeds, with the ad text stored. So the useful trade is the
 * reverse of discovery: the CRM supplies the companies and the verified hiring evidence, and the external tool does
 * the one thing it does better, which is finding the decision maker on the company's own website.
 *
 * THE GATE THIS PRINTS. An external tool that reads company websites needs a DOMAIN, and it dedups on one. The
 * schema comment on `company.domain` says plainly that "most existing companies have no domain on file yet", so the
 * size of this seed list is decided by domain coverage, not by how many companies are hiring. Printing the companies
 * WITHOUT a domain separately is the point: they are not a smaller yield, they are a different problem (a missing
 * field), and rolling them into one number would hide it.
 *
 * WHICH POSTINGS COUNT, same predicates as scripts/measure/hiring-signal-roles.ts and for the same reasons:
 * `closed_at is null` (an open requisition), `is_it = true` (computed from the title by src/lib/hiring/classify.ts)
 * and `market in ('latam','us')` (the owner's serviceable-market gate; a NULL market is functionally "other").
 *
 * The evidence travelled WITH each company on purpose: the count of open roles, the newest posting date and the
 * three most common titles. A seed list without its evidence makes the receiving tool re-derive a signal it was
 * just handed, which is how the 158 button-text readings happened in the first place.
 *
 * GUARD SCOPE: the read-only guard covers the one connection it is set on, not the pool; every read here is
 * sequential and issues no write.
 *
 * Usage: npx tsx --env-file=.env scripts/measure/export-hiring-companies.ts [out.json]
 */
import { writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { openPostingSql } from "@/lib/hiring/openPosting";

type Row = {
  company_key: string;
  display_name: string;
  domain: string | null;
  open_roles: number;
  newest_posting: string | null;
  top_titles: string[];
};

async function main() {
  await db.execute(sql`set session characteristics as transaction read only`);

  const rows = [
    ...(await db.execute<Row>(sql`
      with open_it as (
        select jp.company_key,
               jp.title,
               jp.posted_at,
               jp.last_seen
        from job_posting jp
        where ${openPostingSql("jp")}
          and jp.is_it = true
          and jp.market in ('latam', 'us')
      ),
      agg as (
        select company_key,
               count(*)::int as open_roles,
               max(coalesce(posted_at, last_seen))::date::text as newest_posting
        from open_it
        group by company_key
      ),
      titles as (
        select company_key, title, count(*) as n,
               row_number() over (partition by company_key order by count(*) desc, title) as rk
        from open_it
        group by company_key, title
      )
      select a.company_key,
             coalesce(c.display_name, tc.display_name) as display_name,
             c.domain,
             a.open_roles,
             a.newest_posting,
             coalesce((select array_agg(t.title order by t.rk) from titles t
                        where t.company_key = a.company_key and t.rk <= 3), '{}') as top_titles
      from agg a
      left join target_company tc on tc.company_key = a.company_key
      left join company c on c.company_key = a.company_key
      order by a.open_roles desc, a.company_key
    `)),
  ];

  const withDomain = rows.filter((r) => (r.domain ?? "").trim() !== "");
  const withoutDomain = rows.filter((r) => (r.domain ?? "").trim() === "");

  console.log(`companies with an OPEN IT posting in the serviceable market: ${rows.length}`);
  console.log(`  with a domain on file   : ${withDomain.length}   <- the seed list an external tool can actually use`);
  console.log(`  WITHOUT a domain        : ${withoutDomain.length}   <- not a smaller yield: a missing field\n`);

  console.log(`seed list, by open roles:`);
  for (const r of withDomain.slice(0, 40)) {
    console.log(`  ${String(r.open_roles).padStart(4)}  ${(r.domain ?? "").padEnd(28)} ${r.display_name.slice(0, 26).padEnd(26)} ${r.top_titles.slice(0, 2).join(" / ").slice(0, 46)}`);
  }
  if (withDomain.length > 40) console.log(`  ... and ${withDomain.length - 40} more`);

  if (withoutDomain.length > 0) {
    console.log(`\nhiring but no domain on file (${withoutDomain.length}) — an external website reader cannot touch these:`);
    for (const r of withoutDomain.slice(0, 25)) {
      console.log(`  ${String(r.open_roles).padStart(4)}  ${r.company_key.padEnd(28)} ${r.display_name.slice(0, 30)}`);
    }
    if (withoutDomain.length > 25) console.log(`  ... and ${withoutDomain.length - 25} more`);
  }

  const out = process.argv[2];
  if (out) {
    writeFileSync(out, JSON.stringify(withDomain, null, 2));
    console.log(`\nwrote ${withDomain.length} companies (the ones with a domain) to ${out}`);
  }

  process.exit(0);
}

void main();
