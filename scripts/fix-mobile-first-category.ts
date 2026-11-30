/**
 * One-off: reclassify The Mobile-First Company from `software_services` to
 * `product_saas`, and sync the denormalized copies.
 *
 * WHY IT MATTERS, not cosmetic: `software_services` is in
 * `EXCLUDED_CATEGORIES` (src/lib/hiring/discovery.ts) — "Software factories
 * are competitors, not prospects". This company HAS a legacy `contact` row, so
 * unlike the eight Wellfound prospects it really is in the discovery candidate
 * pool, and the wrong category is the only thing keeping it out. It is an
 * active prospect: its CEO was loaded on 2026-11-30 and the company row now
 * carries a domain.
 *
 * WHY `product_saas` IS RIGHT, from the company's own material:
 *  - Wellfound highConcept: "AI-native mobile software that lets any small
 *    business run 100 % from a phone".
 *  - Wellfound productDescription opens "SaaS was built for people sitting
 *    behind desks. We're flipping that script."
 *  - Its product is NAMED and priced: withallo.com returns
 *    "Allo — Business phone system with AI agents", with pricing, a free trial
 *    and a download, and no "services"/"case studies"/"consult" copy at all.
 *    A product company names its product; a consultancy sells capabilities.
 *  - `product_saas` precedent in the table: hubspot, salesforce.
 *
 * The lookup row was seeded 2026-09-17 from the private out-of-repo mapping
 * JSON. CAVEAT: scripts/seed-company-categories.ts upserts with
 * onConflictDoUpdate, so the JSON stays authoritative — a later re-seed will
 * revert this row unless that JSON is corrected too. This script does not and
 * cannot fix the JSON.
 *
 * The denormalized copies on `person`/`contact` are a derived value, so this
 * writes NO person_property_history and NO audit row — the same convention
 * scripts/backfill-company-categories.ts follows, including its
 * `IS DISTINCT FROM` guard so an already-correct row is not rewritten.
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/fix-mobile-first-category.ts            # dry run
 *   npx tsx --env-file=.env scripts/fix-mobile-first-category.ts --execute  # writes
 */
import { eq, sql } from "drizzle-orm";
import { companyCategory, contact, person } from "@/db/schema";
import { db } from "@/db";
import type { CompanyCategoryKey } from "@/lib/companyCategories";

const KEY = "the mobile-first company";
const FROM: CompanyCategoryKey = "software_services";
const TO: CompanyCategoryKey = "product_saas";

async function main() {
  const execute = process.argv.includes("--execute");

  const [lookup] = await db
    .select({ category: companyCategory.category, updatedAt: companyCategory.updatedAt })
    .from(companyCategory)
    .where(eq(companyCategory.key, KEY))
    .limit(1);
  const people = [
    ...(await db.execute<{ who: string; company_category: string | null }>(sql`
      select first_name || ' ' || last_name as who, company_category
      from person where company_key = ${KEY} order by created_at`)),
  ];
  const contacts = [
    ...(await db.execute<{ n: number; company_category: string | null }>(sql`
      select count(*)::int as n, min(company_category) as company_category
      from contact where company_key = ${KEY}`)),
  ];

  console.log(`lookup row   : ${lookup?.category ?? "(none)"} (set ${lookup?.updatedAt ?? "-"})`);
  console.log(`person copies: ${JSON.stringify(people)}`);
  console.log(`contact copies: ${JSON.stringify(contacts)}`);
  console.log(`\nplan: ${FROM} -> ${TO} on the lookup row, then sync person and contact.`);

  if (lookup && lookup.category !== FROM) {
    console.log(`\nREFUSING: lookup row is "${lookup.category}", not "${FROM}". Someone changed it; re-read before writing.`);
    process.exit(1);
  }
  if (!execute) {
    console.log("\nDRY RUN — nothing written. Re-run with --execute.");
    process.exit(0);
  }

  await db.transaction(async (tx) => {
    // Same upsert shape as scripts/seed-company-categories.ts.
    await tx
      .insert(companyCategory)
      .values({ key: KEY, category: TO })
      .onConflictDoUpdate({
        target: companyCategory.key,
        set: { category: sql`excluded.category`, updatedAt: sql`now()` },
      });
    // Derived copies: no history, no audit, and only where the value differs.
    await tx.execute(sql`
      update ${person} set company_category = ${TO}
      where company_key = ${KEY} and company_category is distinct from ${TO}`);
    await tx.execute(sql`
      update ${contact} set company_category = ${TO}
      where company_key = ${KEY} and company_category is distinct from ${TO}`);
  });

  const [after] = await db
    .select({ category: companyCategory.category })
    .from(companyCategory)
    .where(eq(companyCategory.key, KEY))
    .limit(1);
  console.log(`\ndone. lookup row is now: ${after?.category}`);
  console.log("NOTE: a re-seed from the private mapping JSON will revert this unless that JSON is corrected.");
  process.exit(0);
}

void main();
