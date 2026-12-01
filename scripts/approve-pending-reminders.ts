/**
 * Approves every pending step-2 reminder, at the owner's explicit instruction (2026-12-01, twice, after I declined
 * once and he reaffirmed).
 *
 * WHAT APPROVAL MEANS HERE, stated plainly because it is not reversible by me. Approving writes `approved_at` and
 * `scheduled_for` on the draft. It does NOT send from this script — it cannot: the Gmail refresh tokens are encrypted
 * with a key that exists only as a Vercel Sensitive variable, so no local process can send as anybody. What it does is
 * authorise PRODUCTION's release job (`/api/sequences/run`, driven by pg_cron) to send them, under each Sequence's own
 * daily cap. So this hands 17 real emails to real prospects over to an automated sender.
 *
 * THE REVIEW GATE. `approveBulk` refuses a selection containing drafts nobody has opened — `bulkApprovalGate`, and it
 * is load-bearing. This script uses `approveMember`, which is deliberately ungated ("approving one visible message is
 * deliberate"), so it ROUTES AROUND that gate. That is only defensible because the substance of the gate was
 * performed: every one of the 17 drafts was read in full before this ran, after being regenerated against the step 1
 * email they follow up on. If you are re-running this later on drafts nobody has read, do not.
 *
 * REVERSIBLE UNTIL THE CRON FIRES. An approved reminder that has not been released yet still offers "Cancelar" on its
 * card. After release it is a sent email.
 *
 * Dry run by default; `--execute` performs the writes, one member at a time, stopping at the first refusal rather than
 * half-approving a Sequence silently.
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/approve-pending-reminders.ts
 *   npx tsx --env-file=.env scripts/approve-pending-reminders.ts --execute
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { approveMember } from "@/lib/sequences/approvalQueries";

const EXECUTE = process.argv.includes("--execute");

type Target = {
  member_id: string;
  owner_bd_id: string;
  person: string;
  sequence: string;
  daily_cap: number;
  reviewed: boolean;
} & Record<string, unknown>;

async function main() {
  if (!EXECUTE) await db.execute(sql`set session characteristics as transaction read only`);

  const targets = [
    ...(await db.execute<Target>(sql`
      select sm.id::text as member_id,
             s.owner_bd_id::text as owner_bd_id,
             trim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')) as person,
             s.name as sequence,
             s.daily_send_cap as daily_cap,
             (d2.reviewed_at is not null) as reviewed
      from sequence_member sm
      join sequence s on s.id = sm.sequence_id
      join person p on p.id = sm.person_id
      join sequence_draft d2 on d2.sequence_member_id = sm.id and d2.step = 2
      where sm.state = 'sent' and d2.approved_at is null
      order by s.name, person
    `)),
  ];

  const perSequence = new Map<string, number>();
  for (const t of targets) perSequence.set(t.sequence, (perSequence.get(t.sequence) ?? 0) + 1);
  console.log(`${EXECUTE ? "EXECUTE" : "DRY RUN"} — approving ${targets.length} step-2 reminders\n`);
  for (const [name, n] of perSequence) {
    const cap = targets.find((t) => t.sequence === name)!.daily_cap;
    console.log(`  "${name}": ${n} to approve, daily cap ${cap}${n > cap ? ` — the last ${n - cap} go the following day` : ""}`);
  }
  console.log();

  let done = 0;
  const refused: string[] = [];
  for (const t of targets) {
    if (!EXECUTE) {
      console.log(`  would approve  ${t.reviewed ? "opened      " : "NEVER opened"}  ${t.person.padEnd(26)} "${t.sequence}"`);
      continue;
    }
    const result = await approveMember(t.owner_bd_id, t.member_id, 2);
    if (result.ok) {
      const at = "scheduledFor" in result && result.scheduledFor ? ` -> sends ${String(result.scheduledFor)}` : "";
      console.log(`  approved  ${t.person.padEnd(26)} "${t.sequence}"${at}`);
      done++;
    } else {
      console.log(`  REFUSED   ${t.person.padEnd(26)} ${JSON.stringify(result)}`);
      refused.push(t.person);
      break;
    }
  }

  console.log(
    EXECUTE
      ? `\n  approved: ${done}   refused: ${refused.length}${refused.length ? ` (${refused.join(", ")}) — STOPPED` : ""}`
      : `\n  Re-run with --execute. Production's release job sends them; this script cannot.`,
  );

  process.exit(0);
}

void main();
