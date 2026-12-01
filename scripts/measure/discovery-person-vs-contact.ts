/**
 * Read-only: what would discovery actually gain by reading `person` instead
 * of the frozen legacy `contact` table?
 *
 * WHY THIS MEASUREMENT EXISTS. `getCandidateCompanies`
 * (src/lib/hiring/discovery.ts) builds its pool `from contact c`. That table
 * stopped growing on 2026-11-05, while `person` is written every day, so
 * thousands of company keys can never be probed. Switching the table looks
 * like the obvious fix — but the SAME function excludes a company whose every
 * row is `unclassified`/`other`/`independent`/`software_services`, and
 * `unclassified` alone is 70% of the base. A key that arrives only to be
 * excluded buys nothing. So before moving the table, measure the category
 * spread of the keys the move would add.
 *
 * It re-runs the candidate query's own predicates (same PROBE_COOLDOWN_DAYS,
 * same EXCLUDED_CATEGORIES, both imported, never retyped) over three source
 * tables — contact, person, and their union — and counts candidates with NO
 * limit, which the production call never does (it passes a page size). The
 * category filter reads the denormalized `company_category` copy on the
 * source row, exactly as the real query does, NOT the `company_category`
 * lookup table.
 *
 * GUARD SCOPE (README rule 1): every statement is a read, and the session is
 * put in read-only mode before any of them run.
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { EXCLUDED_CATEGORIES, PROBE_COOLDOWN_DAYS } from "@/lib/hiring/discovery";

const cooldownIso = new Date(Date.now() - PROBE_COOLDOWN_DAYS * 24 * 60 * 60 * 1000).toISOString();

const excluded = sql.join(
  EXCLUDED_CATEGORIES.map((c) => sql`${c}`),
  sql`, `,
);

/** The candidate query's predicates, verbatim, over an arbitrary source table. */
function candidateCount(source: "contact" | "person" | "union") {
  const src =
    source === "union"
      ? sql`(select company_key, company_category from contact
             union all
             select company_key, company_category from person)`
      : source === "contact"
        ? sql`contact`
        : sql`person`;
  return db.execute<{ keys: number }>(sql`
    select count(*)::int as keys from (
      select s.company_key
      from ${src} s
      where s.company_key is not null and s.company_key != ''
        and not exists (select 1 from target_company tc where tc.company_key = s.company_key)
        and not exists (
          select 1 from company_probe cp
          where cp.company_key = s.company_key
            and cp.last_probed_at >= ${cooldownIso}::timestamptz
        )
      group by s.company_key
      having min(coalesce(s.company_category, 'unclassified')) not in (${excluded})
    ) q
  `);
}

async function main() {
  await db.execute(sql`set session characteristics as transaction read only`);

  console.log(`cooldown cutoff        : ${cooldownIso} (${PROBE_COOLDOWN_DAYS}d)`);
  console.log(`excluded categories    : ${EXCLUDED_CATEGORIES.join(", ")}\n`);

  // 1. How many keys live on each table at all.
  const [reach] = [
    ...(await db.execute<{
      contact_keys: number;
      person_keys: number;
      union_keys: number;
      person_only: number;
    }>(sql`
      with ck as (select distinct company_key from contact where company_key is not null and company_key != ''),
           pk as (select distinct company_key from person  where company_key is not null and company_key != '')
      select (select count(*)::int from ck) as contact_keys,
             (select count(*)::int from pk) as person_keys,
             (select count(*)::int from (select company_key from ck union select company_key from pk) u) as union_keys,
             (select count(*)::int from pk where not exists (select 1 from ck where ck.company_key = pk.company_key)) as person_only
    `)),
  ];
  console.log("=== reach ===");
  console.log(`  keys on contact            : ${reach?.contact_keys}`);
  console.log(`  keys on person             : ${reach?.person_keys}`);
  console.log(`  keys on either             : ${reach?.union_keys}`);
  console.log(`  keys ONLY on person        : ${reach?.person_only}  <- what a table switch adds`);

  // 2. THE QUESTION: the category spread of the keys a switch would add.
  const spread = [
    ...(await db.execute<{ cat: string; keys: number; people: number; excluded: boolean }>(sql`
      with ck as (select distinct company_key from contact where company_key is not null and company_key != ''),
           pk as (select company_key,
                         min(coalesce(company_category, 'unclassified')) as cat,
                         count(*)::int as people
                  from person where company_key is not null and company_key != ''
                  group by company_key)
      select pk.cat, count(*)::int as keys, sum(pk.people)::int as people,
             (pk.cat in (${excluded})) as excluded
      from pk where not exists (select 1 from ck where ck.company_key = pk.company_key)
      group by pk.cat order by keys desc
    `)),
  ];
  console.log("\n=== category spread of the person-ONLY keys ===");
  let eligible = 0;
  let blocked = 0;
  for (const r of spread) {
    eligible += r.excluded ? 0 : r.keys;
    blocked += r.excluded ? r.keys : 0;
    console.log(
      `  ${r.excluded ? "EXCLUDED" : "eligible"}  ${r.cat.padEnd(20)} keys=${String(r.keys).padStart(5)} people=${r.people}`,
    );
  }
  const total = eligible + blocked;
  const pct = (n: number) => (total ? ((n / total) * 100).toFixed(1) : "0.0");
  console.log(`\n  eligible by category : ${eligible} (${pct(eligible)}%)`);
  console.log(`  excluded by category : ${blocked} (${pct(blocked)}%)`);

  // 3. Net candidates (all predicates, no limit) per source table.
  console.log("\n=== net candidates, every predicate applied, NO limit ===");
  for (const source of ["contact", "person", "union"] as const) {
    const [row] = [...(await candidateCount(source))];
    console.log(`  from ${source.padEnd(8)} : ${row?.keys}`);
  }

  process.exit(0);
}

void main();
