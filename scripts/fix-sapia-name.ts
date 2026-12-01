/**
 * One-off: "Maria Belen Belen Sapia" -> "Maria Belen Sapia".
 *
 * The surviving person row (the LinkedIn-imported one; its HubSpot twin was
 * merged away 2026-09-30) carries first_name "Maria Belen" and last_name
 * "Belen Sapia", so the UI renders "Belen" twice. Her own LinkedIn profile key
 * is `maria-belen-sapia-71b621bb`, which settles the split: "Maria Belen" +
 * "Sapia". The duplicated token is in the LAST name, so only that field moves.
 *
 * Goes through `updateContactProperty` — the same function the record page's
 * inline edit calls — so the write carries `updated_by_bd_id` and exactly one
 * `person_property_history` row, instead of a bare UPDATE with no trail.
 *
 * The column is person_property_history.at, NOT changed_at — this project names
 * history timestamps \ (audit_log does too). A first run of this script
 * crashed on that AFTER the write had already landed.
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/fix-sapia-name.ts            # dry run
 *   npx tsx --env-file=.env scripts/fix-sapia-name.ts --execute  # writes
 */
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { person } from "@/db/schema";
import { updateContactProperty } from "@/lib/contacts/propertyEditDb";

const PERSON_ID = "cd7a2db9-cec1-4b65-883a-6639601e34d5";
const FROM_LAST = "Belen Sapia";
const TO_LAST = "Sapia";
const OWNER_EMAIL = "cristian@avalith.net";

async function main() {
  const execute = process.argv.includes("--execute");

  const [row] = await db
    .select({ first: person.firstName, last: person.lastName, merged: person.mergedIntoId })
    .from(person)
    .where(eq(person.id, PERSON_ID));
  if (!row) throw new Error("person not found");
  console.log(`current: "${row.first}" + "${row.last}"  (merged_into_id: ${row.merged ?? "null"})`);
  if (row.merged) throw new Error("this row was merged away; edit the survivor instead");
  if (row.last !== FROM_LAST) {
    console.log(`\nREFUSING: last name is "${row.last}", not "${FROM_LAST}". Someone changed it; re-read first.`);
    process.exit(1);
  }
  console.log(`plan   : last name "${FROM_LAST}" -> "${TO_LAST}", first name untouched`);

  if (!execute) {
    console.log("\nDRY RUN — nothing written. Re-run with --execute.");
    process.exit(0);
  }

  const [owner] = await db.execute<{ id: string }>(
    sql`select id::text from bd where lower(email) = ${OWNER_EMAIL} limit 1`,
  );
  if (!owner) throw new Error(`no bd row for ${OWNER_EMAIL}`);

  const updated = await updateContactProperty(PERSON_ID, "lastName", TO_LAST, owner.id);
  console.log(`\ndone: "${updated.firstName}" + "${updated.lastName}"`);
  const history = [
    ...(await db.execute<{ property: string; old_value: string | null; new_value: string | null }>(sql`
      select property, old_value, new_value from person_property_history
      where person_id = ${PERSON_ID}::uuid order by at desc limit 1`)),
  ];
  console.log(`history: ${JSON.stringify(history)}`);
  process.exit(0);
}

void main();
