/**
 * Read-only: everything we hold about the people at one company, for deciding
 * whether and how to reach out.
 *
 * Takes a company name fragment, resolves it through `normalizeCompanyKey`
 * (the app's own function, not a re-implementation) AND a display-name LIKE,
 * so a company stored under an aliased key is still found.
 *
 * It does NOT decide whether an address is emailable — that verdict belongs to
 * `scripts/measure/can-email.ts`, which calls the composer's own
 * `resolveParaRecipients`. This script only prints what is on file, including
 * the activity history that says whether anyone ever touched these people.
 *
 * Usage: npx tsx --env-file=.env scripts/measure/company-contacts.ts --company="The Mobile-First Company"
 *
 * Prints names and addresses: local only, never into a PR body or any shared
 * artifact (README rule 4).
 *
 * GUARD SCOPE (README rule 1): the guard covers the one connection it is set
 * on; every statement here is a read.
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { normalizeCompanyKey } from "@/lib/companyCategories";

async function main() {
  const arg = process.argv.find((a) => a.startsWith("--company="));
  if (!arg) throw new Error('Usage: --company="<name fragment>"');
  const raw = arg.slice("--company=".length);
  const key = normalizeCompanyKey(raw);
  const like = `%${raw.toLowerCase()}%`;

  await db.execute(sql`set session characteristics as transaction read only`);
  const guard = await db.execute(sql`show transaction_read_only`);
  console.log(`read_only: ${JSON.stringify(guard[0] ?? guard)}`);
  console.log(`input: ${JSON.stringify(raw)}  normalized key: ${JSON.stringify(key)}\n`);

  const companies = await db.execute(sql`
    select c.company_key, c.display_name, c.domain, c.relationship_stage,
           c.industry, c.city, c.country, c.notes,
           b.name as owner, c.created_at, c.updated_at
    from company c
    left join bd b on b.id = c.owner_bd_id
    where c.company_key = ${key} or lower(c.display_name) like ${like}
  `);
  console.log("=== company rows ===");
  console.log(JSON.stringify(companies, null, 2));

  const people = await db.execute(sql`
    select p.id::text, p.first_name, p.last_name, p.job_title, p.role_group,
           p.seniority, p.contact_type, p.email, p.email_status,
           p.email_confidence, p.email_source, p.phone, p.mobile_phone,
           p.profile_key, p.status, p.company, p.company_key,
           p.company_category, p.city, p.region, p.country,
           p.preferred_language, p.source_key, p.merged_into_id::text as merged_into,
           b.name as owner, p.created_at, p.updated_at
    from person p
    left join bd b on b.id = p.owner_bd_id
    where p.company_key = ${key} or lower(coalesce(p.company,'')) like ${like}
    order by p.merged_into_id nulls first, p.updated_at desc
  `);
  console.log("\n=== people ===");
  console.log(JSON.stringify(people, null, 2));

  const acts = await db.execute(sql`
    select a.type, a.created_at, b.name as actor,
           coalesce(p.first_name || ' ' || p.last_name, '(company-level)') as who,
           a.metadata
    from activity a
    left join bd b on b.id = a.actor_bd_id
    left join person p on p.id = a.person_id
    where a.company_key = ${key}
       or a.person_id in (select id from person where company_key = ${key})
    order by a.created_at desc
    limit 50
  `);
  console.log("\n=== activity (newest first) ===");
  console.log(JSON.stringify(acts, null, 2));

  process.exit(0);
}

void main();
