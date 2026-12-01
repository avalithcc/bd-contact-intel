/**
 * Rewrites every PENDING step-2 reminder draft so it is generated WITH the step 1 email, and writes the ones that were
 * never written at all.
 *
 * WHY THIS RUN EXISTS. Until 70513e63 (2026-12-01) the sequence draft path never applied the contact's mail history:
 * `buildSequenceDraftInput` is DB-free by design (R6) and always returns `history: []`, and only the contact-record
 * path laid the real messages over it. Meanwhile the reminder prompt told the model the first email was "directly
 * above it" and forbade re-explaining, so every reminder drafted before that commit is a vague nudge that cannot
 * reference what was actually said. Measured the same day
 * (scripts/measure/reminder-approval-readiness.ts): 10 of 17 pending reminders had such a draft, 7 had none, and not
 * one of the 10 had ever been opened by a human.
 *
 * WHAT IT DOES AND DOES NOT DO. It only WRITES DRAFTS. It never approves and never sends: approval is what releases
 * the mail, it stays with the owner, and the bulk gate that requires each draft to be opened is untouched. A
 * regenerate also clears that draft's review and approval marks, which is correct here — none had been reviewed.
 *
 * SAFETY. Dry run by default: it prints the plan and calls no model. `--execute` performs the writes, one member at a
 * time, and STOPS at the first failure rather than burning the rest of the budget on a broken configuration. Each
 * generation is a paid model call, so the count in the dry run is the bill.
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/regenerate-pending-reminders.ts
 *   npx tsx --env-file=.env scripts/regenerate-pending-reminders.ts --execute
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { generateReminderDraft, regenerateReminderDraft } from "@/lib/sequences/draftQueries";
import { getRecentEmailHistory } from "@/lib/outreach/queries";

const EXECUTE = process.argv.includes("--execute");

type Target = {
  member_id: string;
  sequence_id: string;
  owner_bd_id: string;
  person_id: string;
  person: string;
  sequence: string;
  has_draft: boolean;
} & Record<string, unknown>;

async function main() {
  if (!EXECUTE) await db.execute(sql`set session characteristics as transaction read only`);

  const targets = [
    ...(await db.execute<Target>(sql`
      select sm.id::text as member_id,
             s.id::text as sequence_id,
             s.owner_bd_id::text as owner_bd_id,
             sm.person_id::text as person_id,
             trim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')) as person,
             s.name as sequence,
             (d2.id is not null) as has_draft
      from sequence_member sm
      join sequence s on s.id = sm.sequence_id
      join person p on p.id = sm.person_id
      left join sequence_draft d2 on d2.sequence_member_id = sm.id and d2.step = 2
      where sm.state = 'sent' and d2.approved_at is null
      order by sm.reminder_due_at nulls last, person
    `)),
  ];

  console.log(`${EXECUTE ? "EXECUTE" : "DRY RUN"} — ${targets.length} pending reminders\n`);

  let done = 0;
  let skipped = 0;
  const failures: string[] = [];

  for (const t of targets) {
    // The whole point of the rerun: confirm there IS history to feed before paying for the call.
    const history = await getRecentEmailHistory(t.owner_bd_id, t.person_id);
    const action = t.has_draft ? "regenerate" : "generate";
    const label = `${action.padEnd(10)} history=${String(history.length).padStart(2)}  ${t.person.padEnd(26)} "${t.sequence}"`;

    if (history.length === 0) {
      // Rewriting with nothing to feed would reproduce exactly the draft we are replacing. Leave it alone.
      console.log(`  SKIP   ${label}  (no prior mail to feed — rewriting would change nothing)`);
      skipped++;
      continue;
    }
    if (!EXECUTE) {
      console.log(`  would  ${label}`);
      continue;
    }

    try {
      const result = t.has_draft
        ? await regenerateReminderDraft(t.owner_bd_id, t.sequence_id, t.member_id)
        : await generateReminderDraft(t.owner_bd_id, t.sequence_id, t.member_id);
      console.log(`  ok     ${label}  -> ${JSON.stringify(result)}`);
      done++;
    } catch (err) {
      console.log(`  FAIL   ${label}\n         ${String(err).slice(0, 300)}`);
      failures.push(t.person);
      break; // Stop rather than spend the rest of the budget on a broken configuration.
    }
  }

  console.log(
    EXECUTE
      ? `\n  rewritten: ${done}   skipped: ${skipped}   failed: ${failures.length}${failures.length ? ` (${failures.join(", ")}) — STOPPED` : ""}`
      : `\n  ${targets.length - skipped} model calls would be made. Re-run with --execute.`,
  );
  console.log(`  Nothing was approved and nothing was sent; approval stays with the owner.`);

  process.exit(0);
}

void main();
