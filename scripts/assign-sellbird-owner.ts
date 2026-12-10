/**
 * One-off: give the Sellbird-imported leaders whose language RESOLVES an owner, so the auto-prospecting consumer
 * can read the hiring signals that already exist for their companies.
 *
 * Owner decision of 2026-12-10, asked and answered: the 6 go to Cristian Civita, because he is the only `bd` with
 * `auto_prospecting_enabled = true` and the consumer's outer gate requires it (src/lib/prospecting/consumer.ts).
 * Under any other owner these rows would need a manual "Generar mensaje" per contact.
 *
 * ORDER MATTERS, and this is the second step. `person.country` was backfilled first from a Lusha preview, because
 * the draft language has NO fallback (src/lib/prospecting/language.ts): an ownerless row is invisible, but an OWNED
 * row with no language is a refusal that spends the company's hiring signal. Owner-before-country burns the signal.
 *
 * WHY IT DERIVES THE SET INSTEAD OF LISTING EMAILS. The 6 are recomputed here with `resolveProspectLanguage`, the
 * same function the generator calls. A transcribed list is a snapshot of a rule that keeps moving, and re-deriving
 * which rows production reads is how earlier measurements in this project printed confident wrong numbers.
 * It also self-excludes the rows that must not move: Canada and Finland resolve to no language ON PURPOSE, the MSX
 * contact has no country (Lusha has no record of them), and the Smartly row whose person Lusha places at a different
 * employer was deliberately left without one.
 *
 * WHY `bulkAssignOwner` AND NOT ITS OWN UPDATE. `person.owner_bd_id` is recomputed nightly at 03:00 under the
 * last-worked rule (src/app/api/owners/recompute/route.ts), which skips only a person carrying a MANUAL owner
 * marker: a `person_property_history` row with property 'ownerBdId' and source 'edit' (ownerRule.ts#hasManualOwner).
 * A bare UPDATE would be handed back tonight, silently. `bulkAssignOwner` writes the row, that marker and one
 * `audit_log` row in a single transaction - the same state the /contacts bulk action leaves behind.
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/_assign-sellbird-owner.ts
 *   npx tsx --env-file=.env scripts/_assign-sellbird-owner.ts --execute
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { bulkAssignOwner } from "@/lib/contacts/bulkOwnerDb";
import { getCompanyPostingsForKey } from "@/lib/hiring/queries";
import { resolveProspectLanguage } from "@/lib/prospecting/language";
import { companyFactRefusal } from "@/lib/prospecting/plan";

const SOURCE = "sellbird";
const NEW_OWNER_BD_ID = "c4e4270c-91d2-4785-9375-e6436f676403";
const EXECUTE = process.argv.includes("--execute");

type Candidate = {
  id: string;
  company_key: string;
  /** The company NAME the generator writes from; `companyFactRefusal` reads it, not the key. */
  company: string | null;
  role_group: string | null;
  country: string | null;
  preferred_language: string | null;
  email_status: string | null;
  owner: string | null;
};

async function main() {
  const owner = [
    ...(await db.execute<{ name: string; auto: boolean }>(sql`
      select name, auto_prospecting_enabled as auto from bd where id = ${NEW_OWNER_BD_ID}::uuid
    `)),
  ];
  if (owner.length !== 1) throw new Error(`owner bd ${NEW_OWNER_BD_ID} not found`);
  if (!owner[0].auto) throw new Error(`owner ${owner[0].name} has auto_prospecting_enabled = false; the consumer would never read these rows`);
  console.log(`owner: ${owner[0].name} (auto_prospecting_enabled = true)\n`);

  const all = [
    ...(await db.execute<Candidate>(sql`
      select p.id::text as id, p.company_key, p.company, p.role_group, p.country, p.preferred_language, p.email_status,
             p.owner_bd_id::text as owner
      from person p
      where p.source_key = ${SOURCE} and p.merged_into_id is null
      order by p.company_key
    `)),
  ];

  // THE THIRD PRECONDITION, and the reason this script is not just a language filter. An owned row the planner then
  // REFUSES is worse than an unowned one: `recordOutcome` stamps `consumedAt` in the claim UPDATE before it branches on
  // drafted-vs-refused (src/lib/prospecting/consumer.ts), so a refusal permanently spends the company's hiring signal
  // and buys nothing. Measured today: of the 6 rows whose language resolves, 2 would be refused - one for
  // `no_serviceable_market` (its single open posting is in neither the US nor LATAM) and one for `no_open_posting`
  // (open postings exist but none the loader returns). Left unowned, their signals stay unconsumed and the companies
  // become draftable the day a serviceable posting appears. Owned today, both signals are gone for nothing.
  //
  // The gate is CALLED, never transcribed: `getCompanyPostingsForKey` + `companyFactRefusal` are the same functions the
  // generator runs. Re-deriving which rows production reads is how earlier measurements here printed confident wrong
  // numbers, and the market counts in particular must come from `latamCount`/`usCount`, never from the capped
  // `postings` sample.
  const targets: Candidate[] = [];
  for (const c of all) {
    const lang = resolveProspectLanguage(c.preferred_language, c.country);
    let skip = lang === null ? "no language resolves" : c.owner !== null ? "already owned" : null;
    let gate = "";
    if (!skip) {
      const postings = await getCompanyPostingsForKey(c.company_key);
      // EXACTLY what `draftOne` passes (src/lib/prospecting/consumer.ts): the company table's display name first, the
      // person's own `company` only as a fallback. Passing `c.company` alone invents a `no_company_name` refusal for a
      // leader whose person row has no company while the company row has a good name - production accepts that row.
      const refusal = companyFactRefusal(postings?.displayName ?? c.company, postings);
      gate = `latam=${postings?.latamCount ?? "-"} us=${postings?.usCount ?? "-"} `;
      if (refusal) skip = `planner would refuse: ${refusal}`;
    }
    console.log(
      `${c.company_key.padEnd(20)} ${(c.role_group ?? "-").padEnd(18)} country=${(c.country ?? "(null)").padEnd(15)} ` +
        `-> ${(lang ?? "refused").padEnd(8)} ${gate.padEnd(16)}${skip ? `SKIP (${skip})` : "TAKE"}`,
    );
    if (!skip) targets.push(c);
  }

  // GUARDS. Each one failed for a real reason in this repo's history, so none is decoration.
  for (const t of targets) {
    if (t.owner !== null) throw new Error(`${t.id} is already owned; refusing`);
    if (t.email_status !== "verified" && t.email_status !== "probable") {
      throw new Error(`${t.id} has email_status ${t.email_status}; the planner would refuse it, so owning it only spends the signal`);
    }
  }
  if (targets.length === 0) throw new Error("no targets; nothing to do");

  console.log(`\n${targets.length} to assign.`);
  if (!EXECUTE) {
    console.log("Dry run. Nothing written. Repeat with --execute.");
    process.exit(0);
  }

  // Returns the number of LIVE persons considered, not the number rewritten. The verification below is the answer.
  const considered = await bulkAssignOwner(targets.map((t) => t.id), NEW_OWNER_BD_ID, NEW_OWNER_BD_ID, { mode: "ids" });
  console.log(`bulkAssignOwner considered ${considered} rows`);

  // PROVE the marker landed. Without it tonight's recompute silently undoes all of this.
  const after = [
    ...(await db.execute<{ company_key: string; owner_set: boolean; manual_marker: boolean; consumer_visible: boolean }>(sql`
      select p.company_key,
             p.owner_bd_id = ${NEW_OWNER_BD_ID}::uuid as owner_set,
             exists (
               select 1 from person_property_history h
               where h.person_id = p.id and h.property = 'ownerBdId' and h.source = 'edit'
             ) as manual_marker,
             exists (
               select 1 from bd b where b.id = p.owner_bd_id and b.auto_prospecting_enabled = true
             ) as consumer_visible
      from person p
      where p.id in (${sql.join(targets.map((t) => sql`${t.id}::uuid`), sql`, `)})
      order by p.company_key
    `)),
  ];
  console.log(`\ncompany              owner set  manual marker  consumer can read`);
  for (const r of after) {
    console.log(`${r.company_key.padEnd(20)} ${String(r.owner_set).padEnd(10)} ${String(r.manual_marker).padEnd(14)} ${r.consumer_visible}`);
  }
  const bad = after.filter((r) => !r.owner_set || !r.manual_marker || !r.consumer_visible);
  if (bad.length > 0) throw new Error(`${bad.length} row(s) did not land fully; see the table above`);
  console.log(`\nall ${after.length} rows owned, marked manual, and readable by the consumer`);
  process.exit(0);
}

void main();
