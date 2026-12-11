/**
 * Repairs the usted POSSESSIVES in Spanish sequence drafts that are already stored, so a draft the generator wrote
 * before the repair existed does not have to be fixed by hand at approval time.
 *
 * WHY A ONE-OFF AT ALL. `repairAddressForm` now runs on every draft the generator writes (withSpanishMarks in
 * src/lib/outreach/generateMessage.ts), but the footer and the body are composed at GENERATION time and stored, so
 * every draft written before today keeps the text it was born with. Those are the rows this fixes.
 *
 * WHAT IT WILL NOT DO:
 *   - It never touches `usted` itself. Only repairAddressForm's substitution is applied, so a draft carrying the
 *     pronoun stays refused and stays a human's decision (see addressFormRule.ts for why).
 *   - It never touches the COMPLIANCE FOOTER. The body is split, only the message half is rewritten, and the footer is
 *     asserted byte-identical before the write. The footer holds no "suy" anyway; this makes that a guarantee.
 *   - It never overwrites a BD's own text: `edited_at is null` is a hard filter, not a warning.
 *   - It never touches an approved, scheduled or sent draft.
 *
 * THE REHEARSAL. Guard 4 applies the repair inside a transaction, runs the REAL approval-time checks against the
 * result (checkBodyAddressForm, bodyHasFooter, splitFooter) and throws the transaction away. A hand-written list of
 * what approval wants would be a copy that goes stale; calling the checks cannot drift.
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/repair-stored-address-form.ts              # dry run
 *   npx tsx --env-file=.env scripts/repair-stored-address-form.ts --execute
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { auditLog } from "@/db/schema";
import { repairAddressForm, ustedMarkersInBody } from "@/lib/outreach/addressFormRule";
import { checkBodyAddressForm } from "@/lib/sequences/approvalChecks";
import { bodyHasFooter, splitFooter } from "@/lib/sequences/complianceFooter";
import { COMPLIANCE_CONFIG } from "@/lib/sequences/config";

const ACTOR_BD_ID = "c4e4270c-91d2-4785-9375-e6436f676403";
const ACTION = "repair_stored_address_form";
const ROLLBACK = Symbol("dry run");

type Row = { id: string; member_id: string; step: number; company_key: string | null; body: string };

/** Candidates: Spanish, never edited by a BD, not approved, not sent, and refused by the address-form check today. */
const CANDIDATE_SQL = sql`
  select sd.id::text as id, sd.sequence_member_id::text as member_id, sd.step, p.company_key, sd.body
  from sequence_draft sd
  join sequence_member sm on sm.id = sd.sequence_member_id
  join person p on p.id = sm.person_id
  where sd.language = 'es'
    and sd.edited_at is null
    and sd.approved_at is null
    and sd.scheduled_for is null
    and not exists (select 1 from sequence_send_claim c where c.sequence_member_id = sm.id and c.step = sd.step)
  order by p.company_key, sd.step
`;

/**
 * The one UPDATE, written once so the rehearsal and the real run cannot diverge.
 *
 * `body = ${row.body}` is the compare-and-swap that `edited_at is null` alone does NOT give: REGENERATION resets
 * `edited_at` to null and writes a fresh body (draftQueries.ts), so a regenerate landing between the candidate read
 * and this write would have let a stale repaired body overwrite the new text, with the row count still reading 1.
 * A plain BD edit was already safe - the UPDATE takes the row lock and re-evaluates its WHERE under READ COMMITTED -
 * but a regenerate was not. Found by review before this ran.
 *
 * `reviewed_at` is CLEARED when it was set. The BD's review was of the old text, and the bulk-approval gate counts a
 * reviewed draft as read: leaving the flag would let one word through a gate whose whole job is that every draft was
 * opened. That gate is load-bearing and is not weakened here, not even by one word.
 */
const updateOne = (row: Row, body: string) => sql`
  update sequence_draft
     set body = ${body},
         reviewed_at = null,
         reviewed_by_bd_id = null
   where id = ${row.id}::uuid
     and edited_at is null
     and body = ${row.body}
`;

/** The repair, applied to the MESSAGE half only. Returns null when the row must be left alone, with the reason. */
function repaired(row: Row): { body: string; markers: string[] } | { skip: string } {
  const before = checkBodyAddressForm(row.body, "es", COMPLIANCE_CONFIG);
  if (before.ok) return { skip: "already clean" };
  if (before.markers.includes("usted")) return { skip: `carries \`usted\`, which no substitution fixes: ${JSON.stringify(before.markers)}` };

  const parts = splitFooter(row.body, COMPLIANCE_CONFIG);
  if (!parts) return { skip: "no compliance footer to preserve; approval refuses it for that first" };
  const message = repairAddressForm(parts.message);
  if (message === parts.message) return { skip: "nothing the repair changes" };
  return { body: `${message}${parts.footer}`, markers: before.markers };
}

async function main() {
  const execute = process.argv.includes("--execute");
  const rows = [...(await db.execute<Row>(CANDIDATE_SQL))];
  console.log(`\nSpanish drafts that are unedited, unapproved and unsent: ${rows.length}\n`);

  const plan: { row: Row; body: string; markers: string[] }[] = [];
  for (const row of rows) {
    const r = repaired(row);
    if ("skip" in r) {
      if (!checkBodyAddressForm(row.body, "es", COMPLIANCE_CONFIG).ok) console.log(`  SKIP  ${String(row.company_key).padEnd(22)} step ${row.step}  ${r.skip}`);
      continue;
    }
    plan.push({ row, ...r });
  }

  if (plan.length === 0) {
    console.log("  nothing to repair.\n");
    process.exit(0);
  }

  console.log(`\n${plan.length} draft(s) to repair:\n`);
  for (const { row, body, markers } of plan) {
    console.log(`  ${String(row.company_key).padEnd(22)} step ${row.step}  ${JSON.stringify(markers)}`);
    const parts = splitFooter(row.body, COMPLIANCE_CONFIG)!;
    const after = splitFooter(body, COMPLIANCE_CONFIG)!;
    // GUARD 1-3, per row: the check passes now, the footer is byte-identical, and the message changed only in length 0.
    if (!checkBodyAddressForm(body, "es", COMPLIANCE_CONFIG).ok) throw new Error(`GUARD 1 FAILED: ${row.id} still refused after the repair`);
    if (after.footer !== parts.footer) throw new Error(`GUARD 2 FAILED: ${row.id} had its compliance footer rewritten`);
    if (body.length !== row.body.length) throw new Error(`GUARD 3 FAILED: ${row.id} changed length; the swap is letter-for-letter`);
    if (ustedMarkersInBody(after.message).length > 0) throw new Error(`GUARD 3b FAILED: ${row.id} message still carries a marker`);
    for (const [i, line] of body.split("\n").entries()) {
      const was = row.body.split("\n")[i];
      if (was !== line) console.log(`      - ${was}\n      + ${line}`);
    }
  }

  // GUARD 4 - the rehearsal: write it, run the real checks on what the database then holds, throw it away.
  await db
    .transaction(async (tx) => {
      for (const { row, body } of plan) await tx.execute(updateOne(row, body));
      const after = [...(await tx.execute<Row>(CANDIDATE_SQL))];
      const stillRefused = after.filter((r) => !checkBodyAddressForm(r.body, "es", COMPLIANCE_CONFIG).ok);
      const unexpected = stillRefused.filter((r) => !checkBodyAddressForm(r.body, "es", COMPLIANCE_CONFIG).ok && !ustedMarkersInBody(r.body).includes("usted"));
      console.log(`\n  rehearsal: ${after.length} candidate row(s) re-read; ${stillRefused.length} still refused (all \`usted\`: ${unexpected.length === 0})`);
      for (const r of after.filter((r) => plan.some((p) => p.row.id === r.id))) {
        if (!bodyHasFooter(r.body, COMPLIANCE_CONFIG, r.body.includes(COMPLIANCE_CONFIG.mdp!.postalAddress) ? "mdp" : "miami")) {
          throw new Error(`GUARD 4 FAILED: ${r.id} would no longer pass bodyHasFooter`);
        }
      }
      if (unexpected.length > 0) throw new Error(`GUARD 4 FAILED: ${unexpected.length} row(s) refused for something other than \`usted\``);
      throw ROLLBACK;
    })
    .catch((e: unknown) => {
      if (e !== ROLLBACK) throw e;
    });

  if (!execute) {
    console.log(`\nDRY RUN. Rolled back, nothing written. Re-run with --execute to repair ${plan.length} draft(s).\n`);
    process.exit(0);
  }

  await db.transaction(async (tx) => {
    let changed = 0;
    for (const { row, body } of plan) {
      const r = await tx.execute(updateOne(row, body));
      // `?? 0`, never `?? 1`: drizzle's postgres-js `execute` returns the driver result, whose `.count` is the rows an
      // UPDATE changed. Defaulting to 1 when it is absent would make the equality below vacuous - it would "confirm"
      // a write that never happened. Verified in node_modules/drizzle-orm/postgres-js/session.js by review.
      changed += Number((r as unknown as { count?: number }).count ?? 0);
    }
    await tx.insert(auditLog).values({
      actorBdId: ACTOR_BD_ID,
      action: ACTION,
      metadata: {
        reason: "repairAddressForm now runs at generation; these drafts were written before it existed",
        repaired: plan.map(({ row, markers }) => ({ draftId: row.id, memberId: row.member_id, step: row.step, companyKey: row.company_key, markers })),
      },
    });
    if (changed !== plan.length) throw new Error(`rolling back: updated ${changed} of ${plan.length}`);
  });

  // Verified by READING, never from the update's own count.
  const after = [...(await db.execute<Row>(CANDIDATE_SQL))];
  const refusedNow = after.filter((r) => !checkBodyAddressForm(r.body, "es", COMPLIANCE_CONFIG).ok);
  console.log(`\n  repaired : ${plan.length}`);
  console.log(`  candidates still refused : ${refusedNow.length}  ${refusedNow.length ? JSON.stringify(refusedNow.map((r) => r.company_key)) : "(none)"}`);
  for (const { row } of plan) {
    const now = after.find((r) => r.id === row.id);
    if (!now) throw new Error(`VERIFY FAILED: ${row.id} is no longer a candidate row`);
    if (!checkBodyAddressForm(now.body, "es", COMPLIANCE_CONFIG).ok) throw new Error(`VERIFY FAILED: ${row.id} is still refused`);
  }
  console.log(`  verified. Every repaired draft now passes the approval-time address-form check.\n`);
  process.exit(0);
}

void main().catch((e) => {
  console.error(`\n${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
