/**
 * Read-only: how much of a Sellbird discovery run is actually NEW, and how much is noise the CRM already rejects.
 *
 * Written because the first run's raw output is not importable. 380 domains came back and a reading of the first 90
 * found job boards (builtin.com, careerbuilder.com, cryptocurrencyjobs.co, dailyremote.com, arc.dev), staffing and
 * consultancy competitors (capgemini, cognizant, deloitte, luxoft, softserve, apexsystems, braintrust) and venture
 * funds (accel, b.capital, blackbird.vc) sitting next to real targets. Sellbird's search excludes the big ATS hosts
 * by domain but nothing excludes the long tail of niche job boards, and nothing at all screens competitors.
 *
 * Importing that blind would put a job board in the CRM as a company with a decision maker, which is the same class
 * of error as treating a board-sourced posting list as a lead list.
 *
 * So this prints the three populations an importer has to tell apart, BEFORE any row is written:
 *  - already in the CRM : company.domain matches. Not a loss - a company we already track, found independently, is
 *                         corroboration. But it is not new reach, so it must not be counted as the plugin's yield.
 *  - has a person       : the CRM already holds someone there. Sellbird's contribution for these is at most a
 *                         verified address for a person we already have, not a new company.
 *  - unknown            : genuinely new to the CRM. This is the only population where the plugin can add reach, and
 *                         it is also where all the job boards and competitors live, so it is the population that
 *                         needs the screen.
 *
 * `company.domain` is the join key on purpose: the schema comment says it is normalized (lowercase, no protocol, no
 * www., no path) and carries a partial unique index, so it is the one field both sides agree on. Matching on name
 * would be a normalization guess across two different vocabularies.
 *
 * Takes the domain list as a file argument rather than reading Sellbird's SQLite directly: this script lives in the
 * CRM repo and must not depend on another project's schema.
 *
 * GUARD SCOPE: the read-only guard covers the one connection it is set on, not the pool; every read here is
 * sequential and issues no write.
 *
 * Usage: npx tsx --env-file=.env scripts/measure/sellbird-domain-overlap.ts <domains.json>
 */
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { db } from "@/db";

async function main() {
  const path = process.argv[2];
  if (!path) {
    console.error("usage: sellbird-domain-overlap.ts <domains.json>   (a JSON array of normalized domains)");
    process.exit(1);
  }
  const domains = JSON.parse(readFileSync(path, "utf8")) as string[];
  if (!Array.isArray(domains) || domains.length === 0) {
    console.error("the file must hold a non-empty JSON array of domains");
    process.exit(1);
  }

  await db.execute(sql`set session characteristics as transaction read only`);

  const list = sql.join(domains.map((d) => sql`${d.toLowerCase()}`), sql`, `);

  const known = [
    ...(await db.execute<{ domain: string; company_key: string; display_name: string; stage: string | null; people: number }>(sql`
      select c.domain,
             c.company_key,
             c.display_name,
             c.relationship_stage as stage,
             (select count(*) from person p
               where p.merged_into_id is null and p.company_key = c.company_key)::int as people
      from company c
      where c.domain in (${list})
      order by c.domain
    `)),
  ];

  const knownSet = new Set(known.map((k) => k.domain));
  const unknown = domains.filter((d) => !knownSet.has(d.toLowerCase()));
  const withPeople = known.filter((k) => k.people > 0);

  console.log(`Sellbird run: ${domains.length} unique domains\n`);
  console.log(`  already in the CRM        : ${known.length}`);
  console.log(`    of those, with a person : ${withPeople.length}`);
  console.log(`  unknown to the CRM        : ${unknown.length}   <- the only population that can add reach,`);
  console.log(`                                      and where the job boards and competitors live\n`);

  if (known.length > 0) {
    console.log(`already tracked (corroboration, NOT new reach):`);
    for (const k of known) {
      console.log(`  ${k.domain.padEnd(32)} ${String(k.people).padStart(4)} people  ${k.stage ?? "-"}  ${k.display_name.slice(0, 30)}`);
    }
  }

  console.log(`\nfirst 60 unknown domains — read these before importing any of them:`);
  for (const d of unknown.slice(0, 60)) console.log(`  ${d}`);
  if (unknown.length > 60) console.log(`  ... and ${unknown.length - 60} more`);

  process.exit(0);
}

void main();
