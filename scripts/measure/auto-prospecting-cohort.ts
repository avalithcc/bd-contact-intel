/**
 * READ-ONLY. Answers "did the auto-prospecting outreach get a result" for ONE DATED COHORT, with no
 * safe-looking shortcut that has lied before in this project.
 *
 * WHY A DATED COHORT. The earlier reply-rate read `person.status`, so a LinkedIn conversation from 2012 counted
 * as a reply to an email sent this month. The cohort here is `prospect_draft` rows the auto-prospecting consumer
 * wrote on or after COHORT_FROM, which is the day the notes seam started feeding the job-ad text into the prompt.
 * Nothing older can enter it.
 *
 * WHY `sequence_member.replied_at` IS TRUSTED HERE, unlike `person.status`. applyReplies.ts requires the member
 * to have a non-null `sent_at` and takes the FIRST inbound whose timestamp is strictly after it, per member. So
 * the column already means "answered after we wrote", which is the question. It is still cross-checked below.
 *
 * WHY THE CROSS-CHECK. `replied_at` can only UNDER-count: an inbound from an address we do not hold is dropped
 * before it can match a member. So the script also counts inbound `email_message` rows for the same people after
 * the same send, and prints BOTH. A disagreement is printed, never reconciled silently.
 *
 * It counts PEOPLE, not messages: one prospect answering twice is one result.
 *
 * Output carries company keys and counts only — no names, no addresses, no body text — so it is safe to paste.
 *
 * Usage: npx tsx --env-file=.env scripts/measure/auto-prospecting-cohort.ts
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";

/** The day the job-ad text began reaching the prompt on every path (PRs #507-#510). */
const COHORT_FROM = "2026-12-03";

type Row = {
  company_key: string | null;
  state: string;
  approved: boolean;
  sent_at: string | null;
  replied_at: string | null;
  inbound_after_send: number;
};

async function main() {
  const r = await db.execute<Row>(sql`
    select p.company_key, sm.state,
           (sd.approved_at is not null) as approved,
           sm.sent_at, sm.replied_at,
           (
             select count(*)::int from email_message em
             where em.person_id = sm.person_id and em.direction = 'inbound'
               and sm.sent_at is not null and em.sent_at > sm.sent_at
           ) as inbound_after_send
    from prospect_draft pd
    join sequence_member sm on sm.id = pd.sequence_member_id
    join person p on p.id = sm.person_id
    left join sequence_draft sd on sd.sequence_member_id = sm.id
    where pd.outcome = 'drafted' and pd.created_at >= ${COHORT_FROM}::date
    order by pd.created_at
  `);
  const rows = r as unknown as Row[];
  if (rows.length === 0) {
    console.log(`Sin borradores de auto-prospecting desde ${COHORT_FROM}.`);
    process.exit(0);
  }

  const sent = rows.filter((x) => x.sent_at !== null);
  const replied = sent.filter((x) => x.replied_at !== null);
  const inbound = sent.filter((x) => x.inbound_after_send > 0);

  console.log(`COHORTE desde ${COHORT_FROM} (una fila = una persona con borrador)\n`);
  console.log(`  borradores escritos:        ${rows.length}`);
  console.log(`  aprobados por un humano:    ${rows.filter((x) => x.approved).length}`);
  console.log(`  ENVIADOS:                   ${sent.length}`);
  console.log(`  respondieron (replied_at):  ${replied.length}`);
  console.log(`  inbound posterior al envío: ${inbound.length}   <- control independiente`);

  if (inbound.length !== replied.length) {
    console.log(`\n  DISCREPANCIA: ${inbound.length} personas tienen inbound posterior al envío y ${replied.length} tienen replied_at.`);
    console.log(`  replied_at sólo puede quedarse corto (un inbound desde una dirección que no tenemos se descarta antes de poder`);
    console.log(`  matchear al miembro). Revisar antes de citar cualquiera de los dos números.`);
  }

  if (sent.length === 0) {
    console.log(`\n  Nada enviado todavía: la tasa de respuesta no es cero, es indefinida. No la cites.`);
  } else {
    const pct = ((replied.length / sent.length) * 100).toFixed(1);
    console.log(`\n  tasa de respuesta sobre ENVIADOS: ${replied.length}/${sent.length} = ${pct}%`);
  }

  const byState = new Map<string, number>();
  for (const x of rows) byState.set(x.state, (byState.get(x.state) ?? 0) + 1);
  console.log(`\n  estado de cada miembro:`);
  for (const [s, n] of [...byState].sort((a, b) => b[1] - a[1])) console.log(`     ${s.padEnd(12)} ${n}`);

  console.log(`\n  por empresa:`);
  for (const x of rows) {
    const mark = x.replied_at ? "RESPONDIÓ" : x.sent_at ? "enviado" : "sin enviar";
    console.log(`     ${(x.company_key ?? "—").padEnd(22)} ${x.state.padEnd(12)} ${mark}`);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
