/**
 * Read-only: what happened to the 17 step-2 reminders approved on 2026-12-01, as production releases them.
 *
 * The owner asked to be told if any of them bounces. That needs three different facts per reminder, and they live in
 * three places, so reading only one of them gives a confident wrong answer:
 *
 *  1. Did it leave at all? `sequence_send_claim` is the at-most-once claim (design D10) and the ONLY record of a
 *     release attempt. A claim stuck at 'pending' was never resent — it is neither a send nor a failure, and reading
 *     member.state alone cannot tell it apart from a success.
 *  2. Was it held instead? The runner writes `hold_reason` and leaves the member on 'sent'. A held reminder looks
 *     exactly like an unreleased one unless the hold column is read.
 *  3. Did it bounce? A bounce is an `email_bounced` activity written by Gmail sync (bounceQueries.ts), plus
 *     person.email_status = 'bounced' and an `email_suppression` row for a hard one. The bounce arrives only after a
 *     sync tick sees the DSN, so a run of this script minutes after the send can legitimately show a send with no
 *     bounce yet — that is "no news", not "delivered". Soft/delayed notifications can take up to 72h.
 *
 * ABSENCE IS NOT EVIDENCE HERE. Bounce recording was verified working on 2026-10-26, so a missing `email_bounced` row
 * now means no notification arrived, not that detection is broken. That only holds while the Gmail sync is running:
 * the last sync instant is printed for exactly that reason.
 *
 * GUARD SCOPE (README rule 1): the guard covers the one connection it is set on, not the pool; every read here is
 * sequential and issues no write.
 *
 * Usage: npx tsx --env-file=.env scripts/measure/reminder-release-watch.ts
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";

/** The approval run: scripts/approve-pending-reminders.ts, executed 2026-12-01. */
const APPROVED_SINCE = "2026-12-01 00:00:00-03";

type Row = {
  person: string;
  company: string | null;
  email: string | null;
  email_status: string | null;
  sequence: string;
  scheduled_for: string | null;
  member_state: string;
  hold_reason: string | null;
  discard_reason: string | null;
  claim_outcome: string | null;
  claim_sent_at: string | null;
  claim_error: string | null;
  bounces: number;
  suppressed: boolean;
};

async function main() {
  await db.execute(sql`set session characteristics as transaction read only`);

  const rows = [
    ...(await db.execute<Row>(sql`
      select trim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')) as person,
             p.company,
             p.email,
             p.email_status,
             s.name as sequence,
             d2.scheduled_for::text as scheduled_for,
             sm.state as member_state,
             sm.hold_reason,
             sm.discard_reason,
             c.outcome as claim_outcome,
             c.sent_at::text as claim_sent_at,
             c.error as claim_error,
             (select count(*) from activity a
               where a.type = 'email_bounced'
                 and a.person_id = p.id
                 and a.created_at >= ${APPROVED_SINCE}::timestamptz)::int as bounces,
             exists (select 1 from email_suppression es
                      where es.kind = 'email' and lower(es.value) = lower(p.email) and es.source = 'bounce') as suppressed
      from sequence_draft d2
      join sequence_member sm on sm.id = d2.sequence_member_id
      join sequence s on s.id = sm.sequence_id
      join person p on p.id = sm.person_id
      left join sequence_send_claim c on c.sequence_member_id = sm.id and c.step = 2
      where d2.step = 2
        and d2.approved_at >= ${APPROVED_SINCE}::timestamptz
      order by d2.scheduled_for nulls last, person
    `)),
  ];

  // A bounce can only be detected if sync is still pulling mail. Print the clock it depends on.
  const [sync] = [
    ...(await db.execute<{ last_inbound: string | null; last_sync: string | null }>(sql`
      select max(sent_at)::text as last_inbound,
             max(created_at)::text as last_sync
      from email_message
      where direction = 'inbound'
    `)),
  ];

  let sent = 0;
  let pending = 0;
  let waiting = 0;
  let held = 0;
  let failed = 0;
  const bounced: string[] = [];

  console.log(`=== the ${rows.length} reminders approved on 2026-12-01 ===\n`);
  for (const r of rows) {
    const state = r.claim_outcome === "sent"
      ? "SENT"
      : r.claim_outcome === "failed"
        ? "FAILED"
        : r.claim_outcome === "pending"
          ? "CLAIM PENDING (not resent)"
          : r.hold_reason
            ? `HELD (${r.hold_reason})`
            : "not released yet";
    if (r.claim_outcome === "sent") sent++;
    else if (r.claim_outcome === "failed") failed++;
    else if (r.claim_outcome === "pending") pending++;
    else if (r.hold_reason) held++;
    else waiting++;

    const bounce = r.bounces > 0
      ? `  BOUNCED x${r.bounces}${r.suppressed ? " (suppressed)" : ""}`
      : r.email_status === "bounced"
        ? "  email_status=bounced (older)"
        : "";
    if (r.bounces > 0) bounced.push(`${r.person} <${r.email ?? "?"}>`);

    console.log(
      `  ${state.padEnd(26)} ${(r.scheduled_for ?? "unscheduled").slice(0, 16)}  ${r.person.padEnd(24)} ` +
        `${(r.company ?? "").slice(0, 22).padEnd(22)}${bounce}${r.claim_error ? `  err=${r.claim_error.slice(0, 80)}` : ""}`,
    );
  }

  console.log(`\n  sent                : ${sent}`);
  console.log(`  not released yet    : ${waiting}`);
  console.log(`  held by a pre-send  : ${held}`);
  console.log(`  claim pending       : ${pending}`);
  console.log(`  failed              : ${failed}`);
  console.log(`  BOUNCED             : ${bounced.length}${bounced.length ? `  -> ${bounced.join(", ")}` : ""}`);
  console.log(`\n  last inbound mail synced: ${sync?.last_inbound ?? "none"} (row written ${sync?.last_sync ?? "none"})`);
  console.log(`  A send with no bounce row is "no notification yet", not "delivered". Hard bounces land in minutes.`);

  process.exit(0);
}

void main();
