/**
 * Read-only: does the step-2 reminder draft get the step-1 email it is
 * reminding about, and is that email even feedable?
 *
 * THE BUG, reported by the owner 2026-12-01 for Federico Carossino (Wheel the
 * World): regenerating a sequence reminder produces a message with no
 * knowledge of the mail already sent.
 *
 * Confirmed in the code: `buildSequenceDraftInput` (src/lib/sequences/draftInput.ts)
 * returns `buildPersonMessageInput(...)` unchanged, and that builder
 * deliberately returns `history: []` — it has no DB access and never touches
 * message content (R6). The contact-record path applies `withEmailHistory`
 * afterwards (src/app/(app)/contacts/messageActions.ts); the SEQUENCE path
 * never does. So the reminder is written blind.
 *
 * Worse than blind: with `purpose: "reminder"` the prompt tells the model
 * (messagePrompt.ts ~line 414) that this is "a reminder sent as a reply on the
 * first email's thread, SO THAT EMAIL IS DIRECTLY ABOVE IT" and instructs it
 * not to re-explain Avalith or repeat the hook. The instruction assumes
 * history that the sequence path does not supply, so the model is told to
 * reference something it cannot see and not to restate it either.
 *
 * This script asks the question the fix depends on: for each member with a
 * pending reminder, WOULD `getRecentEmailHistory(ownerBdId, personId)` return
 * the step-1 mail? Its filters are the BD's own mailbox and `is_automatic =
 * false`, so a sequence send attributed to another bd_id, or flagged
 * automatic, would still come back empty and the fix would change nothing.
 *
 * GUARD SCOPE (README rule 1): the guard covers the one connection it is set
 * on, not the pool; every read here is sequential and issues no write.
 *
 * Usage: npx tsx --env-file=.env scripts/measure/reminder-draft-history.ts
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { getRecentEmailHistory } from "@/lib/outreach/queries";

async function main() {
  await db.execute(sql`set session characteristics as transaction read only`);

  const members = [
    ...(await db.execute<{
      person_id: string;
      person: string;
      company: string | null;
      owner_bd_id: string;
      sequence: string;
      has_draft: boolean;
      mails: number;
      mine_and_manual: number;
    }>(sql`
      select sm.person_id::text as person_id,
             trim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')) as person,
             p.company,
             s.owner_bd_id::text as owner_bd_id,
             s.name as sequence,
             (d2.id is not null) as has_draft,
             (select count(*) from email_message m
               where (m.person_id = sm.person_id
                      or exists (select 1 from email_message_person x
                                  where x.email_message_id = m.id and x.person_id = sm.person_id)))::int as mails,
             (select count(*) from email_message m
               where m.bd_id = s.owner_bd_id and m.is_automatic = false
                 and (m.person_id = sm.person_id
                      or exists (select 1 from email_message_person x
                                  where x.email_message_id = m.id and x.person_id = sm.person_id)))::int as mine_and_manual
      from sequence_member sm
      join sequence s on s.id = sm.sequence_id
      join person p on p.id = sm.person_id
      left join sequence_draft d2 on d2.sequence_member_id = sm.id and d2.step = 2
      where sm.state = 'sent' and d2.approved_at is null
      order by s.name, person
    `)),
  ];

  console.log("=== members with a pending reminder: is there a step-1 mail the generator COULD read? ===");
  let feedable = 0;
  let blind = 0;
  for (const m of members) {
    const ok = m.mine_and_manual > 0;
    if (ok) feedable++;
    else blind++;
    console.log(
      `  ${ok ? "feedable" : "NO MAIL "}  mails=${String(m.mails).padStart(2)} mine+manual=${String(m.mine_and_manual).padStart(2)}  ` +
        `${m.has_draft ? "draft written " : "no draft yet "} ${m.person.padEnd(26)} ${(m.company ?? "-").padEnd(22)} "${m.sequence}"`,
    );
  }
  console.log(`\n  feedable: ${feedable}   nothing to feed: ${blind}   total: ${members.length}`);

  // The real reader, on the reported contact, through the function the fix would call.
  const target = members.find((m) => m.person.toLowerCase().includes("carossino"));
  if (!target) {
    console.log("\n(the reported contact has no pending reminder right now)");
    process.exit(0);
  }
  console.log(`\n=== getRecentEmailHistory for ${target.person}, the call the fix would add ===`);
  const history = await getRecentEmailHistory(target.owner_bd_id, target.person_id);
  console.log(`  messages returned: ${history.length}`);
  for (const h of history) {
    console.log(`    ${h.sentAt.toISOString().slice(0, 19)}  ${h.direction.padEnd(8)}  ${h.content.slice(0, 90).replace(/\n/g, " / ")}`);
  }
  console.log(
    history.length > 0
      ? `\n  So the step-1 mail IS readable: today's reminder is generated with history: [] purely because the sequence path never applies it.`
      : `\n  Nothing readable — the fix would NOT change this draft. Find out why before building it.`,
  );

  // Scope question for the fix: step 1 is built by the SAME blind path. Does
  // any member still awaiting its FIRST email already have mail from this BD?
  // If so, step 1 writes a cold pitch to someone already spoken to — the same
  // bug, a different audience — and the fix's scope is a real decision rather
  // than an obvious one.
  console.log("\n=== step 1: members not yet sent to, who ALREADY have mail from the owner ===");
  const step1 = [
    ...(await db.execute<{ state: string; n: number; with_prior_mail: number }>(sql`
      select sm.state,
             count(*)::int as n,
             count(*) filter (where exists (
               select 1 from email_message m
               where m.bd_id = s.owner_bd_id and m.is_automatic = false
                 and (m.person_id = sm.person_id
                      or exists (select 1 from email_message_person x
                                  where x.email_message_id = m.id and x.person_id = sm.person_id))
             ))::int as with_prior_mail
      from sequence_member sm
      join sequence s on s.id = sm.sequence_id
      where sm.state in ('drafted', 'approved')
      group by sm.state
      order by n desc
    `)),
  ];
  for (const r of step1) {
    console.log(`  ${String(r.n).padStart(3)} at state=${r.state.padEnd(10)} of which ${r.with_prior_mail} already have mail from the owner`);
  }
  if (step1.every((r) => r.with_prior_mail === 0)) {
    console.log("  -> none. Scoping the fix to the reminder changes nothing for step 1 today.");
  }

  process.exit(0);
}

void main();
