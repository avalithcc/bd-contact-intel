/**
 * Read-only: what is actually approvable among the pending step-2 reminders, and how old is each draft?
 *
 * Asked because the owner said "approve the reminders for me". Approving a reminder RELEASES AN EMAIL to a real
 * prospect from his mailbox, so the first question is not whether I may press the button but whether the thing behind
 * it is worth sending. Two facts decide that:
 *
 *  1. How many have no draft at all — there is nothing to approve for those, someone has to write them first.
 *  2. When each existing draft was GENERATED, against 70513e63 (2026-12-01), the commit that first fed the step 1
 *     email into the reminder prompt. A draft written before it was generated blind: the prompt told the model the
 *     first email was "directly above it" and handed it nothing. Approving those ships exactly the bug that was
 *     reported this morning.
 *
 * GUARD SCOPE (README rule 1): the guard covers the one connection it is set on, not the pool; every read here is
 * sequential and issues no write. Nothing here approves, generates or sends anything.
 *
 * Usage: npx tsx --env-file=.env scripts/measure/reminder-approval-readiness.ts
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";

/**
 * 70513e63 — the sequence draft path started reading the contact's prior mail. The comparison is done IN SQL, as a
 * timestamptz: an earlier version compared `generated_at::text` ("2026-12-01 18:00:00+00") against an ISO string with
 * a "T", and since " " sorts below "T" EVERY draft generated that same day reported as written before the fix. The
 * verification of a 17-row production rewrite said it had changed nothing.
 */

async function main() {
  await db.execute(sql`set session characteristics as transaction read only`);

  const rows = [
    ...(await db.execute<{
      person: string;
      company: string | null;
      sequence: string;
      generated_at: string | null;
      written_blind: boolean | null;
      edited_at: string | null;
      reviewed_at: string | null;
      days_overdue: number | null;
      subject: string | null;
    }>(sql`
      select trim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')) as person,
             p.company,
             s.name as sequence,
             d2.generated_at::text as generated_at,
             (d2.id is not null and d2.generated_at < timestamptz '2026-12-01 00:00:00+00') as written_blind,
             d2.edited_at::text as edited_at,
             d2.reviewed_at::text as reviewed_at,
             floor(extract(epoch from (now() - sm.reminder_due_at)) / 86400)::int as days_overdue,
             d2.subject
      from sequence_member sm
      join sequence s on s.id = sm.sequence_id
      join person p on p.id = sm.person_id
      left join sequence_draft d2 on d2.sequence_member_id = sm.id and d2.step = 2
      where sm.state = 'sent' and d2.approved_at is null
      order by sm.reminder_due_at nulls last, person
    `)),
  ];

  let noDraft = 0;
  let staleDraft = 0;
  let freshDraft = 0;
  let reviewed = 0;
  console.log(`=== the ${rows.length} pending reminders, by what is actually behind the button ===`);
  for (const r of rows) {
    const state = !r.generated_at
      ? "NOTHING TO APPROVE (never written)"
      : r.written_blind === true
        ? "written BLIND (before the history fix)"
        : "written with history";
    if (!r.generated_at) noDraft++;
    else if (r.written_blind === true) staleDraft++;
    else freshDraft++;
    if (r.reviewed_at) reviewed++;
    console.log(
      `  ${state.padEnd(38)} ${r.days_overdue === null ? "  n/a" : `+${String(r.days_overdue).padStart(2)}d`}  ` +
        `${r.reviewed_at ? "opened" : "NEVER opened"}  ${r.person.padEnd(26)} "${r.sequence}"`,
    );
  }

  console.log(`\n  nothing to approve (no draft)          : ${noDraft}`);
  console.log(`  draft written BEFORE the history fix   : ${staleDraft}`);
  console.log(`  draft written after it                 : ${freshDraft}`);
  console.log(`  drafts a human has ever opened         : ${reviewed} of ${rows.length - noDraft}`);

  process.exit(0);
}

void main();
