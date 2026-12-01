/**
 * One-off: give a `company_category` row to the target companies that had none.
 *
 * WHY IT MATTERS. An uncategorised company reads as `unclassified`, which is in
 * EXCLUDED_CATEGORIES, so it is invisible to the one screen that stops a
 * competitor from being worked as a prospect — and it stays out of the
 * discovery pool. Measured 2026-12-01: 28 of the 259 active target companies
 * had no row at all, and 14 of those were loaded the same day by
 * scripts/load-wellfound-target-companies.ts, which gave them a board and no
 * category. That omission is the point of this script: the day before,
 * scripts/load-wellfound-prospect-categories.ts categorised 8 prospects for
 * exactly this reason, and the newer load skipped the step.
 *
 * AE Studio is here for the opposite reason. It is a software development
 * agency — a competitor — and it carries 3 people with VERIFIED emails and
 * C-level roles, so it reads like a lead. It had no category, which is why the
 * `software_services` screen never saw it. Nothing automated could reach those
 * people (it is not a target company, so it has no `job_posting` and the
 * auto-prospecting producer has nothing to emit a signal from), but a human
 * browsing contacts has no warning either.
 *
 * Categories are NOT assigned by judgement. Each follows precedent already in
 * the table, read before writing:
 *  - Blockchain / crypto -> `fintech_payments` (binance, lead blockchain company).
 *  - Agriculture -> `energy_industry` (bibiloni compania agropecuaria,
 *    decampoacampo, deltapatagonia agro) — the same bucket that already holds
 *    real estate, which is unintuitive and is exactly why precedent beats
 *    judgement here.
 *  - Clinics and healthcare providers -> `health` (mayo clinic, cleveland
 *    clinic, clinica privada monte grande).
 *  - Game studios -> `telecom_media` (etermax, factotum game studio,
 *    odaclick game studio, games valley).
 *  - Marketing / influencer / adtech -> `telecom_media` (criteo, dhnn creative
 *    agency, estamos agency, fidelity marketing).
 *  - Data platforms and CMS products -> `product_saas` (databricks, snowflake,
 *    webflow).
 *  - On-demand dispatch marketplaces -> `travel_logistics` (doordash, glovo,
 *    pedidosya, cabify), the precedent set for LawnStarter on 2026-11-30.
 *    Clipboard Health dispatches shifts to facilities, the same mechanism;
 *    `health` would also be arguable on the vertical it serves, and consistency
 *    with yesterday's call is what decided it.
 *
 * `lean tech` is DELIBERATELY NOT HERE. Its key holds two different companies —
 * one person's row reads "Lean Tech", another's "Lean Technologies", joined by a
 * `company_alias` row written 2026-10-27 — so any category would be assigned to
 * both. It needs that alias resolved first.
 *
 * Same table and the same upsert shape as scripts/seed-company-categories.ts,
 * so a later re-seed from the private mapping JSON overrides these rather than
 * colliding with them. That JSON stays authoritative.
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/load-target-company-categories.ts            # dry run
 *   npx tsx --env-file=.env scripts/load-target-company-categories.ts --execute  # writes
 */
import { eq, sql } from "drizzle-orm";
import { companyCategory } from "@/db/schema";
import { db } from "@/db";
import type { CompanyCategoryKey } from "@/lib/companyCategories";

/** [company_key as stored, category, the precedent it follows]. */
const ASSIGNMENTS: [string, CompanyCategoryKey, string][] = [
  ["ae studio", "software_services", "software development agency — the competitor bucket itself"],
  ["brex", "fintech_payments", "corporate cards and spend, like stripe/dlocal/binance"],
  ["alternative payments", "fintech_payments", "B2B payments, like stripe/dlocal"],
  ["tremendous", "fintech_payments", "payouts and rewards disbursement, like stripe/dlocal"],
  ["nethermind", "fintech_payments", "blockchain infrastructure, like binance/lead blockchain company"],
  ["contentful", "product_saas", "headless CMS product, like webflow"],
  ["domino data lab", "product_saas", "enterprise data/ML platform, like databricks/snowflake"],
  ["wildlife studios", "telecom_media", "game studio, like etermax/factotum game studio"],
  ["topsort", "telecom_media", "retail media and ad auctions, like criteo"],
  ["linqia", "telecom_media", "influencer marketing platform, like the agency rows"],
  ["newform", "telecom_media", "UGC/creator marketing, like the agency rows"],
  ["clipbook", "telecom_media", "media monitoring for comms teams, like criteo/media rows"],
  ["moxie", "health", "platform for medical spas and clinics, like the clinic rows"],
  ["orchard robotics", "energy_industry", "agricultural robotics, like the agropecuaria rows"],
  ["clipboard", "travel_logistics", "on-demand shift dispatch marketplace, like doordash/glovo (LawnStarter precedent)"],
];

async function main() {
  const execute = process.argv.includes("--execute");

  const plan: { key: string; category: CompanyCategoryKey; why: string; current: string | null }[] = [];
  for (const [key, category, why] of ASSIGNMENTS) {
    const [existing] = await db
      .select({ category: companyCategory.category })
      .from(companyCategory)
      .where(eq(companyCategory.key, key))
      .limit(1);
    plan.push({ key, category, why, current: existing?.category ?? null });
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

  // The denormalized copies on person/contact are derived values: no history,
  // no audit, and only where they differ — the convention
  // scripts/backfill-company-categories.ts follows.
  for (const p of toWrite) {
    await db.execute(sql`update person set company_category = ${p.category}
      where company_key = ${p.key} and company_category is distinct from ${p.category}`);
    await db.execute(sql`update contact set company_category = ${p.category}
      where company_key = ${p.key} and company_category is distinct from ${p.category}`);
  }

  const [left] = [
    ...(await db.execute<{ n: number }>(sql`
      select count(*)::int as n from target_company t
      where t.active and not exists (select 1 from company_category cc where cc.key = t.company_key)`)),
  ];
  console.log(`wrote ${toWrite.length} rows.`);
  console.log(`active target companies still without a category: ${left?.n}`);
  process.exit(0);
}

void main();
