/**
 * Read-only: can the missing `company.domain` be DERIVED from evidence instead of guessed?
 *
 * 88 of the 134 companies with an open IT posting have no domain on file, and they include the twelve biggest
 * hirers (Databricks with 272 open roles, Speechify 143, Reddit 80, Scale AI 52). Any external tool that reads a
 * company's website is blocked on that one field.
 *
 * The tempting shortcut is to derive the domain from the name: "databricks" -> databricks.com. That is a GUESS, and
 * a wrong one is not a blank - it points a website reader at a different company and then mints addresses on that
 * company's domain. The CRM has already been bitten by the employer-mismatch version of this.
 *
 * So this asks whether there is evidence instead: the email domain of people the CRM already holds at that company.
 * An address at a company IS that company's domain, by construction. The checks that make it evidence rather than a
 * different guess:
 *   - free/personal providers are excluded, because gmail.com is not where anyone works;
 *   - every distinct corporate domain at that company is printed with its count, because TWO domains means the
 *     company has an alias (or the rows are mis-assigned) and a single answer would be fiction;
 *   - rows that lost a merge are excluded (`merged_into_id is null`), since they are hidden from every read.
 *
 * It writes nothing. The output is meant to be READ: a company with one corporate domain across several people is
 * safe to backfill, one with two needs a human, and one with none stays blocked and should stay blocked.
 *
 * GUARD SCOPE: the read-only guard covers the one connection it is set on, not the pool; every read here is
 * sequential and issues no write.
 *
 * Usage: npx tsx --env-file=.env scripts/measure/derive-company-domain.ts
 */
import { writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { openPostingSql } from "@/lib/hiring/openPosting";

/** Personal mailbox providers: an address here says nothing about where the person works. */
const FREE = [
  "gmail.com", "hotmail.com", "outlook.com", "yahoo.com", "yahoo.com.ar", "live.com", "icloud.com",
  "me.com", "aol.com", "protonmail.com", "proton.me", "msn.com", "gmx.com", "yandex.com",
  "hotmail.com.ar", "hotmail.es", "yahoo.es", "terra.com.br", "uol.com.br", "bol.com.br",
];

type Row = { company_key: string; display_name: string; open_roles: number; email_domain: string; people: number };

async function main() {
  await db.execute(sql`set session characteristics as transaction read only`);

  const rows = [
    ...(await db.execute<Row>(sql`
      with hiring as (
        select jp.company_key, count(*)::int as open_roles
        from job_posting jp
        where ${openPostingSql("jp")} and jp.is_it = true and jp.market in ('latam', 'us')
        group by jp.company_key
      ),
      needs_domain as (
        select h.company_key, h.open_roles,
               coalesce(c.display_name, tc.display_name, h.company_key) as display_name
        from hiring h
        left join company c on c.company_key = h.company_key
        left join target_company tc on tc.company_key = h.company_key
        where coalesce(nullif(btrim(c.domain), ''), null) is null
      )
      select n.company_key,
             n.display_name,
             n.open_roles,
             split_part(p.email_normalized, '@', 2) as email_domain,
             count(*)::int as people
      from needs_domain n
      join person p on p.company_key = n.company_key
      where p.merged_into_id is null
        and p.email_normalized is not null
        and split_part(p.email_normalized, '@', 2) <> ''
        and split_part(p.email_normalized, '@', 2) not in (${sql.join(FREE.map((d) => sql`${d}`), sql`, `)})
      group by n.company_key, n.display_name, n.open_roles, 4
      order by n.open_roles desc, n.company_key, count(*) desc
    `)),
  ];

  const byCompany = new Map<string, Row[]>();
  for (const r of rows) byCompany.set(r.company_key, [...(byCompany.get(r.company_key) ?? []), r]);

  const single: Row[][] = [];
  const several: Row[][] = [];
  for (const list of byCompany.values()) (list.length === 1 ? single : several).push(list);

  console.log(`companies that are hiring and have NO domain on file, with corporate email evidence:\n`);
  console.log(`  one corporate domain (safe to backfill) : ${single.length}`);
  console.log(`  several (needs a human)                 : ${several.length}`);
  console.log(`  no evidence at all (stays blocked)      : counted by the export script, not here\n`);

  console.log(`ONE domain — roles, domain, people, company:`);
  for (const [r] of single.sort((a, b) => b[0].open_roles - a[0].open_roles)) {
    console.log(`  ${String(r.open_roles).padStart(4)}  ${r.email_domain.padEnd(26)} ${String(r.people).padStart(3)}p  ${r.display_name.slice(0, 28)}`);
  }

  if (several.length > 0) {
    console.log(`\nSEVERAL domains — do NOT pick one of these automatically:`);
    for (const list of several.sort((a, b) => b[0].open_roles - a[0].open_roles)) {
      console.log(`  ${String(list[0].open_roles).padStart(4)}  ${list[0].display_name.slice(0, 26)}`);
      for (const r of list) console.log(`         ${r.email_domain.padEnd(28)} ${r.people} people`);
    }
  }

  // The derived list is written out, never written BACK: the consumer is an external website reader, so the
  // derivation stays outside the CRM until a human decides it belongs in `company.domain`. Most of these rest on
  // ONE person's address, which is evidence but thin evidence, and a wrong domain is worse than a blank one.
  const out = process.argv[2];
  if (out) {
    const payload = single.map(([r]) => ({
      company_key: r.company_key,
      display_name: r.display_name,
      domain: r.email_domain,
      open_roles: r.open_roles,
      evidence_people: r.people,
    }));
    writeFileSync(out, JSON.stringify(payload, null, 2));
    console.log(`\nwrote ${payload.length} derived domains to ${out} (NOT written to company.domain)`);
  }

  process.exit(0);
}

void main();
