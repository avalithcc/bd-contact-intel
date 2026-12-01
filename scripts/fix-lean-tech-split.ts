/**
 * One-off: split the `lean tech` company key, which holds TWO different
 * companies.
 *
 * WHAT WENT WRONG. A `company_alias` row written 2026-10-27 maps
 * `lean technologies` -> `lean tech`, so two unrelated employers share one key:
 *  - Omar Ahmed, whose person row reads company "Lean Technologies" and carries
 *    category `fintech_payments`;
 *  - Antonio Soto Ugaldi, Tech Lead, whose row reads company "Lean Tech".
 * `normalizeCompanyKey("Lean Technologies")` is `lean technologies`, NOT
 * `lean tech`, so the normalizer never joined them — the alias did.
 *
 * THEY ARE DIFFERENT COMPANIES, read from their own sites 2026-12-01:
 *  - leantech.me -> "Deliver seamless payments and data experiences in MENA |
 *    Lean Technologies": open banking and payments, Riyadh and Dubai. This is
 *    the company whose Ashby board (`leantech`, 11 postings, all Riyadh/Dubai)
 *    the owner approved on 2026-12-01, and it matches Omar Ahmed's category.
 *  - lean-tech.io -> "Business Technology Solutions | Lean Solutions Group",
 *    with "Talent" 14 times and "software development" 6: a nearshore talent
 *    and software outsourcing company. A COMPETITOR, which is Antonio's
 *    employer and must be screened, not prospected.
 *
 * So the approved hiring signal belongs to the fintech while the key it hangs
 * on also carries a competitor's engineer. This moves each to its own key:
 *  1. a `company` row for `lean technologies` (the contact flow needs one);
 *  2. Omar Ahmed moved there through `changeContactCompany`, the same function
 *     the "Cambiar empresa" dialog calls, so the move writes its history;
 *  3. the `target_company` row re-keyed to `lean technologies` — the board is
 *     theirs — written with `approveAsTargetCompany` and the old row deleted;
 *  4. both keys categorised: `fintech_payments` for the fintech (precedent
 *     stripe/dlocal/binance), `software_services` for the outsourcer, which is
 *     the competitor bucket itself;
 *  5. the alias row deleted, since it is now actively wrong.
 *
 * Antonio stays on `lean tech` and is correctly screened from then on.
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/fix-lean-tech-split.ts            # dry run
 *   npx tsx --env-file=.env scripts/fix-lean-tech-split.ts --execute  # writes
 */
import { and, eq, sql } from "drizzle-orm";
import { company, companyAlias, companyCategory, targetCompany } from "@/db/schema";
import { db } from "@/db";
import { changeContactCompany } from "@/lib/contacts/companyChangeDb";
import { approveAsTargetCompany } from "@/lib/hiring/discovery";

const OLD_KEY = "lean tech";
const NEW_KEY = "lean technologies";
const NEW_NAME = "Lean Technologies";
const NEW_DOMAIN = "leantech.me";
const OWNER_EMAIL = "cristian@avalith.net";

async function main() {
  const execute = process.argv.includes("--execute");

  const people = [
    ...(await db.execute<{ id: string; who: string; company: string | null; cat: string | null }>(sql`
      select id::text, first_name || ' ' || last_name as who, company, company_category as cat
      from person where company_key = ${OLD_KEY} and merged_into_id is null order by created_at`)),
  ];
  console.log("people on the shared key:");
  for (const p of people) console.log(`  ${p.who.padEnd(22)} company="${p.company ?? "-"}" category=${p.cat ?? "-"}`);

  const movers = people.filter((p) => (p.company ?? "").toLowerCase().includes("technolog"));
  if (movers.length !== 1) {
    console.log(`\nREFUSING: expected exactly 1 person whose company says "Technologies", found ${movers.length}.`);
    process.exit(1);
  }
  const mover = movers[0]!;

  const [alias] = await db
    .select()
    .from(companyAlias)
    .where(and(eq(companyAlias.aliasKey, NEW_KEY), eq(companyAlias.companyKey, OLD_KEY)))
    .limit(1);
  const [tc] = await db.select().from(targetCompany).where(eq(targetCompany.companyKey, OLD_KEY)).limit(1);
  const [newCo] = await db.select().from(company).where(eq(company.companyKey, NEW_KEY)).limit(1);
  const [domainTaken] = await db.select().from(company).where(eq(company.domain, NEW_DOMAIN)).limit(1);

  console.log(`\nplan:`);
  console.log(`  1. company row "${NEW_KEY}" : ${newCo ? "exists already" : "CREATE"} (domain ${NEW_DOMAIN}${domainTaken ? ` — TAKEN by ${domainTaken.companyKey}` : ""})`);
  console.log(`  2. move ${mover.who} -> "${NEW_KEY}" via changeContactCompany`);
  console.log(`  3. target_company "${OLD_KEY}" (${tc?.ats}/${(tc?.config as { slug?: string } | null)?.slug}) -> re-key to "${NEW_KEY}"`);
  console.log(`  4. categories: ${NEW_KEY} = fintech_payments, ${OLD_KEY} = software_services`);
  console.log(`  5. alias ${NEW_KEY} -> ${OLD_KEY}: ${alias ? "DELETE" : "not present"}`);

  if (domainTaken && domainTaken.companyKey !== NEW_KEY) {
    console.log(`\nREFUSING: ${NEW_DOMAIN} already belongs to "${domainTaken.companyKey}".`);
    process.exit(1);
  }
  if (!tc) {
    console.log(`\nREFUSING: no target_company row on "${OLD_KEY}"; re-read before writing.`);
    process.exit(1);
  }
  if (!execute) {
    console.log("\nDRY RUN — nothing written. Re-run with --execute.");
    process.exit(0);
  }

  const [owner] = await db.execute<{ id: string }>(
    sql`select id::text from bd where lower(email) = ${OWNER_EMAIL} limit 1`,
  );
  if (!owner) throw new Error(`no bd row for ${OWNER_EMAIL}`);

  if (!newCo) {
    await db.insert(company).values({
      companyKey: NEW_KEY,
      displayName: NEW_NAME,
      domain: NEW_DOMAIN,
      relationshipStage: "prospect",
      notes:
        "Fintech de open banking y pagos en MENA (Riyadh/Dubai), leantech.me. Separada de 'lean tech' el 2026-12-01: " +
        "un alias del 2026-10-27 la habia unido con Lean Solutions Group (lean-tech.io), una outsourcer de talento nearshore que es competidora. " +
        "El board Ashby 'leantech' aprobado el 2026-12-01 es de ESTA empresa; sus vacantes son todas Riyadh/Dubai, fuera de LATAM y US.",
      createdByBdId: owner.id,
      updatedByBdId: owner.id,
    });
    console.log(`created company "${NEW_KEY}"`);
  }

  const moved = await changeContactCompany(mover.id, NEW_KEY, owner.id);
  console.log(`moved ${moved.firstName} ${moved.lastName} -> company_key "${moved.companyKey}"`);

  const slug = (tc.config as { slug?: string } | null)?.slug;
  if (!slug) throw new Error("the target_company row has no slug in its config");
  await approveAsTargetCompany(NEW_KEY, NEW_NAME, tc.ats, slug);
  await db.delete(targetCompany).where(eq(targetCompany.companyKey, OLD_KEY));
  console.log(`re-keyed target_company: ${OLD_KEY} -> ${NEW_KEY} (${tc.ats}/${slug})`);

  await db
    .insert(companyCategory)
    .values([
      { key: NEW_KEY, category: "fintech_payments" },
      { key: OLD_KEY, category: "software_services" },
    ])
    .onConflictDoUpdate({
      target: companyCategory.key,
      set: { category: sql`excluded.category`, updatedAt: sql`now()` },
    });
  // Derived copies, no history and no audit (backfill-company-categories.ts convention).
  await db.execute(sql`update person set company_category = 'fintech_payments'
    where company_key = ${NEW_KEY} and company_category is distinct from 'fintech_payments'`);
  await db.execute(sql`update person set company_category = 'software_services'
    where company_key = ${OLD_KEY} and company_category is distinct from 'software_services'`);
  console.log("categories written and the denormalized copies synced");

  if (alias) {
    await db.delete(companyAlias).where(and(eq(companyAlias.aliasKey, NEW_KEY), eq(companyAlias.companyKey, OLD_KEY)));
    console.log(`deleted the alias ${NEW_KEY} -> ${OLD_KEY}`);
  }
  process.exit(0);
}

void main();
