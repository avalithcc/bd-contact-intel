/**
 * Read-only: do the companies hiring on Wellfound's Latin America location
 * pages already exist in our base?
 *
 * Wellfound is the only one of five public job boards measured on 2026-11-30
 * that publishes Latin American vacancies at all (Built In covers USA, India
 * and Scotland only; Dice is 99% USA). Its `/location/<place>` pages are
 * server-rendered and carry an exact `liveStartAt` timestamp per vacancy, so
 * they are readable without JavaScript or an account.
 *
 * The 94 names below are every distinct company found across 15 Wellfound
 * location pages (argentina, brazil, mexico, chile, colombia, uruguay, peru,
 * buenos-aires, rosario, sao-paulo, mexico-city, bogota, santiago, montevideo;
 * `cordoba` renders none, `latin-america` is a 404). They come from each job
 * card's company-logo alt text, captured 2026-11-30.
 *
 * Matching uses `normalizeCompanyKey` imported from the app rather than a
 * re-implementation here, so this measures the same key the base is stored
 * under (memory: "count the population the screen uses"). Because company-key
 * aliases are known to slip past exact matching, a second pass looks for
 * substring near-misses and reports them separately — they are candidates for
 * review, never counted as matches.
 *
 * GUARD SCOPE (README rule 1): every statement here is a read; no write.
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { normalizeCompanyKey } from "@/lib/companyCategories";

/** Distinct companies on Wellfound's LATAM location pages, 2026-11-30. */
const WELLFOUND_LATAM = [
  "AE Studio", "Alternative Payments", "Altinity", "Amazon", "Arktika",
  "BerliTravel", "Beyond Border", "Blaze", "Braze", "Brex",
  "CROSSK - Creator of Whitebrinjal", "Checkr", "Clipboard", "Clipbook",
  "Compensix", "Contentful", "CookUnity", "Cuseum", "DashClicks",
  "Decentralized Masters", "Deserts Digital OÜ", "Domino Data Lab",
  "DoorDash", "Draftea", "Edvo", "Elephanty", "FTMLS", "Fuse",
  "GENTY recruitment", "GiveDirectly", "Grupo Oruss", "HotelTI", "Huellas",
  "IDEA Y LOTE MX INMOBILIARIA", "ITMates", "Intuition Machines", "Jampp",
  "Jibble", "Kommo", "Lambda", "LawnStarter", "LevelUp Leads", "LiaHia",
  "Linqia", "LiveFlow", "Lucidbot", "MCC USA Global Workforce Solutions",
  "MOLTEN Cloud", "Mahway", "Makai Labs", "Maroon", "Mercor", "MongoDB",
  "Moon", "Moxie", "Mucker Capital", "NativeMeet", "Nethermind", "NewForm",
  "Niuro", "Orchard Robotics", "Otterz", "Paystand", "Pepper", "Pinterest",
  "Praxis Robotics", "Qvitek", "Regroup", "Reputationaire", "Robotica AI",
  "Rocket Lawyer", "Sardine", "Scalero", "Scopely", "Search Atlas",
  "Sednatech", "Sell My Rig", "Sierra Studio", "Simple Habit", "Smartly.io",
  "TFX", "Teampod", "The Mobile-First Company", "The Sales Room",
  "The Ticket Fairy", "Topsort", "Tremendous", "UENI", "Vaultrock Capital",
  "WeHaus", "Wildlife Studios", "fiordo.ai", "iDelsoft", "yuno",
] as const;

type Row = {
  company_key: string;
  display_name: string;
  domain: string | null;
  relationship_stage: string | null;
  persons: number;
  contacted: number;
};

async function main() {
  const keyed = WELLFOUND_LATAM.map((name) => ({ name, key: normalizeCompanyKey(name) }));
  const byKey = new Map(keyed.map((k) => [k.key, k.name]));
  const keys = [...byKey.keys()].filter((k) => k.length > 0);

  console.log(`Wellfound LATAM companies: ${WELLFOUND_LATAM.length}`);
  console.log(`distinct normalized keys  : ${keys.length}`);

  // 1. Exact key match against the company table, with how many people we hold.
  const exact = await db.execute<Row>(sql`
    with wf(k) as (select unnest(${sql.raw(`array[${keys.map((k) => `'${k.replace(/'/g, "''")}'`).join(",")}]::text[]`)}))
    select c.company_key, c.display_name, c.domain, c.relationship_stage,
           (select count(*)::int from person p where p.company_key = c.company_key) as persons,
           (select count(*)::int from person p
             where p.company_key = c.company_key
               and p.status in ('contacted', 'replied', 'meeting')) as contacted
    from company c join wf on wf.k = c.company_key
    order by persons desc, c.display_name
  `);
  const exactRows = [...exact];
  console.log(`\n=== EXACT company_key matches: ${exactRows.length} of ${keys.length} ===`);
  for (const r of exactRows) {
    console.log(
      `  ${(byKey.get(r.company_key) ?? r.company_key).padEnd(32)} -> ${r.display_name.padEnd(30)} ` +
        `persons=${r.persons} contacted=${r.contacted} stage=${r.relationship_stage ?? "-"} domain=${r.domain ?? "-"}`,
    );
  }

  // 2. Does person.company_key hold any of them even when no company row does?
  const viaPerson = await db.execute<{ company_key: string; persons: number }>(sql`
    with wf(k) as (select unnest(${sql.raw(`array[${keys.map((k) => `'${k.replace(/'/g, "''")}'`).join(",")}]::text[]`)}))
    select p.company_key, count(*)::int as persons
    from person p join wf on wf.k = p.company_key
    group by 1 order by 2 desc
  `);
  const personRows = [...viaPerson];
  console.log(`\n=== keys present on person.company_key: ${personRows.length} ===`);
  for (const r of personRows) {
    console.log(`  ${(byKey.get(r.company_key) ?? r.company_key).padEnd(32)} persons=${r.persons}`);
  }

  // 3. Near-misses: an alias that exact matching would drop. Candidates only.
  const long = keys.filter((k) => k.length >= 5);
  const near = await db.execute<{ wf_key: string; company_key: string; display_name: string; persons: number }>(sql`
    with wf(k) as (select unnest(${sql.raw(`array[${long.map((k) => `'${k.replace(/'/g, "''")}'`).join(",")}]::text[]`)}))
    select wf.k as wf_key, c.company_key, c.display_name,
           (select count(*)::int from person p where p.company_key = c.company_key) as persons
    from company c join wf
      on c.company_key <> wf.k
     and (c.company_key like '%' || wf.k || '%' or wf.k like '%' || c.company_key || '%')
    order by persons desc, wf.k
    limit 40
  `);
  const nearRows = [...near];
  console.log(`\n=== NEAR-MISS candidates (substring, NOT counted as matches): ${nearRows.length} ===`);
  for (const r of nearRows) {
    console.log(
      `  "${byKey.get(r.wf_key) ?? r.wf_key}" ~ ${r.display_name} (key=${r.company_key}, persons=${r.persons})`,
    );
  }

  // 4. Base size, so the overlap has a denominator.
  const size = await db.execute<{ companies: number; with_persons: number }>(sql`
    select (select count(*)::int from company) as companies,
           (select count(distinct company_key)::int from person where company_key is not null) as with_persons
  `);
  const sizeRows = [...size];
  console.log(`\n=== base size ===`);
  console.log(`  company rows                : ${sizeRows[0]?.companies}`);
  console.log(`  distinct company_key on person: ${sizeRows[0]?.with_persons}`);

  process.exit(0);
}

void main();
