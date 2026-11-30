/**
 * One-off: give the 8 Wellfound-sourced prospect companies (loaded 2026-11-30 by
 * scripts/load-wellfound-latam-prospects.ts) a row in the shared
 * `company_category` lookup table, so they stop reading as `unclassified`.
 *
 * Writes the same table and the same upsert shape as
 * scripts/seed-company-categories.ts (onConflictDoUpdate on `key`, never a
 * delete), so a later re-seed from the private mapping JSON overrides these
 * rows rather than colliding with them — the JSON stays authoritative.
 *
 * WHAT THIS DOES NOT DO: it does not make these companies discoverable.
 * `getCandidateCompanies` (src/lib/hiring/discovery.ts) builds its pool
 * `from contact c` and requires a non-null `company_key`, so a company with
 * zero contact rows is not a candidate no matter what category it carries.
 * The category matters for reports, for the classification-headroom measure,
 * and so that the first contact imported at one of these companies inherits
 * the right category instead of `unclassified`.
 *
 * Categories are NOT assigned by judgement — each one follows the precedent
 * already in the table, read before writing:
 *  - Real estate -> `energy_industry`. Five existing rows do this (coldwell
 *    banker eminent real estate, crecer inmobiliaria, gamarci real estate,
 *    inmobiliaria berasueta, lupa real estate). `other` would have broken it.
 *  - On-demand / dispatch services marketplaces -> `travel_logistics`:
 *    doordash, glovo, pedidosya, cabify, airbnb, despegar. `ecommerce_retail`
 *    is for goods (mercado libre), so LawnStarter belongs with the former.
 *  - Payments -> `fintech_payments` (stripe, dlocal, colocapayments).
 *  - Horizontal B2B SaaS products -> `product_saas` (hubspot, salesforce);
 *    note a Salesforce *implementation partner* in that table is
 *    `software_services`, not `product_saas`.
 *  - Broadcast / sports media -> `telecom_media` (eleven sports media,
 *    infinity global sports, encompass digital media).
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/load-wellfound-prospect-categories.ts            # dry run
 *   npx tsx --env-file=.env scripts/load-wellfound-prospect-categories.ts --execute  # writes
 */
import { eq, sql } from "drizzle-orm";
import { companyCategory } from "@/db/schema";
import { db } from "@/db";
import type { CompanyCategoryKey } from "@/lib/companyCategories";
import { normalizeCompanyKey } from "@/lib/companyCategories";

/** [display name as loaded, category, the precedent it follows]. */
const ASSIGNMENTS: [string, CompanyCategoryKey, string][] = [
  ["LawnStarter", "travel_logistics", "on-demand services marketplace, like doordash/glovo/pedidosya"],
  ["Checkr", "product_saas", "horizontal B2B SaaS product, like hubspot/salesforce"],
  ["Paystand", "fintech_payments", "payments, like stripe/dlocal"],
  ["Sardine", "fintech_payments", "payments and fraud risk, like stripe/dlocal"],
  ["Braze", "product_saas", "horizontal B2B SaaS product, like hubspot/salesforce"],
  ["Smartly.io", "product_saas", "horizontal B2B SaaS product, like hubspot/salesforce"],
  ["Robotica AI", "telecom_media", "broadcast and sports media, like eleven sports media"],
  ["IDEA Y LOTE MX INMOBILIARIA", "energy_industry", "real estate, like the five existing inmobiliaria rows"],
];

async function main() {
  const execute = process.argv.includes("--execute");

  const plan: { key: string; name: string; category: CompanyCategoryKey; why: string; current: string | null }[] = [];
  for (const [name, category, why] of ASSIGNMENTS) {
    const key = normalizeCompanyKey(name);
    const [existing] = await db
      .select({ category: companyCategory.category })
      .from(companyCategory)
      .where(eq(companyCategory.key, key))
      .limit(1);
    plan.push({ key, name, category, why, current: existing?.category ?? null });
    const verb = !existing ? "INSERT" : existing.category === category ? "NO-OP" : `UPDATE from ${existing.category}`;
    console.log(`${verb.padEnd(26)} "${key}" -> ${category.padEnd(18)} (${why})`);
  }

  const toWrite = plan.filter((p) => p.current !== p.category);
  console.log(`\n${toWrite.length} of ${plan.length} rows to write.`);
  if (!execute) {
    console.log("DRY RUN — nothing written. Re-run with --execute.");
    process.exit(0);
  }
  if (!toWrite.length) {
    console.log("Nothing to do.");
    process.exit(0);
  }

  await db
    .insert(companyCategory)
    .values(toWrite.map((p) => ({ key: p.key, category: p.category })))
    .onConflictDoUpdate({
      target: companyCategory.key,
      set: { category: sql`excluded.category`, updatedAt: sql`now()` },
    });

  console.log(`wrote: ${JSON.stringify(toWrite.map((p) => `${p.key}=${p.category}`), null, 2)}`);
  process.exit(0);
}

void main();
