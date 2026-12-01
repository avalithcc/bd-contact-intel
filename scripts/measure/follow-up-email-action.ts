/**
 * Read-only: why does a Seguimientos row show "Correo" instead of "Insistir"?
 *
 * The button's three states come from `emailActionKind`
 * (src/lib/followUp/emailAction.ts), which reads ONE flag to decide between
 * "Correo" and the other two: `emailedByMe`. That flag is the correlated
 * EXISTS in `emailedByMeExists` (src/lib/followUp/queueQueries.ts), and it is
 * narrower than "there is a sent email on this contact's record". It demands
 * ALL FOUR of:
 *
 *   1. an `activity` row of type `email_sent`
 *   2. `activity.person_id` = the queue row's person
 *   3. `activity.actor_bd_id` = the queue row's bd_id  <-- the usual culprit
 *   4. `activity.metadata ->> 'sequenceId'` IS NULL
 *
 * Condition 3 is the one the record page does NOT require: the timeline shows
 * a mail whoever logged it, including a `gmail_sync` import that carries no
 * actor at all. So a contact can truthfully show "you emailed them" on the
 * record and still fail `emailedByMe` in the queue.
 *
 * This script takes a name fragment, finds the person, and prints each of the
 * four conditions separately for every `email_sent` row, so the failing one is
 * named rather than guessed.
 *
 * GUARD SCOPE (README rule 1): the guard covers the one connection it is set
 * on, not the pool; every read here is sequential and issues no write.
 *
 * Usage: npx tsx --env-file=.env scripts/measure/follow-up-email-action.ts "carossino"
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";

const needle = process.argv[2];
if (!needle) {
  console.error('Usage: npx tsx scripts/measure/follow-up-email-action.ts "<name fragment>"');
  process.exit(1);
}

async function main() {
  await db.execute(sql`set session characteristics as transaction read only`);

  const people = [
    ...(await db.execute<{
      id: string;
      name: string;
      company: string | null;
      status: string | null;
      merged_into_id: string | null;
      owner_bd_id: string | null;
    }>(sql`
      select p.id,
             trim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')) as name,
             p.company, p.status, p.merged_into_id, p.owner_bd_id
      from person p
      where lower(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')) like ${`%${needle.toLowerCase()}%`}
      order by p.merged_into_id nulls first
    `)),
  ];

  if (people.length === 0) {
    console.log(`No person matches "${needle}".`);
    process.exit(0);
  }

  for (const p of people) {
    console.log(`\n=== ${p.name} — ${p.company ?? "(no company)"} ===`);
    console.log(`  person.id        : ${p.id}`);
    console.log(`  person.status    : ${p.status}`);
    console.log(`  merged_into_id   : ${p.merged_into_id ?? "(not merged)"}`);
    console.log(`  owner_bd_id      : ${p.owner_bd_id ?? "(none)"}`);

    const queue = [
      ...(await db.execute<{ bd_id: string; bd_name: string | null; queue_date: string; due_status: string; state: string }>(
        sql`
          select q.bd_id, b.name as bd_name, q.queue_date::text as queue_date, q.due_status, q.state
          from follow_up_queue_item q
          left join bd b on b.id = q.bd_id
          where q.person_id = ${p.id}
          order by q.queue_date desc
          limit 5
        `,
      )),
    ];
    console.log(`\n  -- follow_up_queue_item (latest ${queue.length}) --`);
    for (const q of queue) {
      console.log(`     ${q.queue_date}  bd=${q.bd_name ?? q.bd_id}  due_status=${q.due_status}  state=${q.state}`);
    }
    if (queue.length === 0) console.log("     (none)");

    const acts = [
      ...(await db.execute<{
        type: string;
        at: string;
        actor_bd_id: string | null;
        actor_name: string | null;
        sequence_id: string | null;
        gmail_thread_id: string | null;
        source: string | null;
      }>(sql`
        select a.type,
               a.created_at::text as at,
               a.actor_bd_id,
               b.name as actor_name,
               a.metadata ->> 'sequenceId' as sequence_id,
               a.metadata ->> 'gmailThreadId' as gmail_thread_id,
               a.metadata ->> 'source' as source
        from activity a
        left join bd b on b.id = a.actor_bd_id
        where a.person_id = ${p.id}
        order by a.created_at desc
        limit 40
      `)),
    ];
    console.log(`\n  -- activity on this person (${acts.length}) --`);
    for (const a of acts) {
      const flags =
        a.type === "email_sent"
          ? `  [actor=${a.actor_name ?? a.actor_bd_id ?? "NULL"}  sequenceId=${a.sequence_id ?? "null"}  thread=${a.gmail_thread_id ?? "none"}]`
          : "";
      console.log(`     ${a.at.slice(0, 19)}  ${a.type.padEnd(22)}${flags}`);
    }
    if (acts.length === 0) console.log("     (none)");

    // The exact four conditions, counted one at a time.
    const [cond] = [
      ...(await db.execute<{
        any_email_sent: number;
        with_actor: number;
        personal: number;
        passes: number;
      }>(sql`
        select
          count(*) filter (where a.type = 'email_sent')                                              as any_email_sent,
          count(*) filter (where a.type = 'email_sent' and a.actor_bd_id is not null)                as with_actor,
          count(*) filter (where a.type = 'email_sent' and a.metadata ->> 'sequenceId' is null)      as personal,
          count(*) filter (where a.type = 'email_sent'
                             and a.actor_bd_id is not null
                             and a.metadata ->> 'sequenceId' is null)                                as passes
        from activity a
        where a.person_id = ${p.id}
      `)),
    ];
    console.log(`\n  -- emailedByMe conditions --`);
    console.log(`     1+2. email_sent rows on this person_id : ${cond?.any_email_sent}`);
    console.log(`     3.   ...of those, with a non-null actor: ${cond?.with_actor}`);
    console.log(`     4.   ...of those, not a sequence send  : ${cond?.personal}`);
    console.log(`     => rows passing 1,2,4 with an actor    : ${cond?.passes}  (still must MATCH the queue's bd_id)`);

    // A sequence send is excluded by condition 4, so when it is the ONLY mail
    // the button falls back to "Correo". Whether that is right depends on the
    // membership state: a sequence still owing a step-2 reminder would collide
    // with a manual insist, a finished one would not.
    const members = [
      ...(await db.execute<{
        sequence: string | null;
        state: string;
        sent_at: string | null;
        replied_at: string | null;
        reminder_due_at: string | null;
      }>(sql`
        select s.name as sequence, sm.state, sm.sent_at::text, sm.replied_at::text, sm.reminder_due_at::text
        from sequence_member sm
        join sequence s on s.id = sm.sequence_id
        where sm.person_id = ${p.id}
      `)),
    ];
    console.log(`\n  -- sequence_member (${members.length}) --`);
    for (const m of members) {
      console.log(
        `     ${m.sequence ?? "(unnamed)"}  state=${m.state}  sent=${m.sent_at?.slice(0, 19) ?? "-"}  replied=${m.replied_at?.slice(0, 19) ?? "-"}  reminderDue=${m.reminder_due_at?.slice(0, 19) ?? "-"}`,
      );
    }
    if (members.length === 0) console.log("     (none)");

    // The mail the record page shows, which has no actor requirement.
    const mails = [
      ...(await db.execute<{ direction: string; subject: string | null; sent_at: string; bd_name: string | null }>(sql`
        select m.direction, m.subject, m.sent_at::text as sent_at, b.name as bd_name
        from email_message m
        left join bd b on b.id = m.bd_id
        where m.person_id = ${p.id}
           or exists (select 1 from email_message_person x where x.email_message_id = m.id and x.person_id = ${p.id})
        order by m.sent_at desc
        limit 20
      `)),
    ];
    // planThreadReply (src/lib/gmail/replyThread.ts) refuses a thread whose
    // newest message has no rfc_message_id ("no_message_id") or no recipient
    // ("no_recipient"), so "Insistir" is only real when both are stored.
    const plannable = [
      ...(await db.execute<{ gmail_thread_id: string | null; rfc_message_id: string | null; to_addresses: unknown }>(sql`
        select m.gmail_thread_id, m.rfc_message_id, m.to_addresses
        from email_message m
        where (m.person_id = ${p.id}
               or exists (select 1 from email_message_person x where x.email_message_id = m.id and x.person_id = ${p.id}))
          and m.gmail_thread_id is not null
        order by m.sent_at desc
        limit 3
      `)),
    ];
    console.log(`\n  -- can planThreadReply succeed? --`);
    for (const r of plannable) {
      const to = Array.isArray(r.to_addresses) ? r.to_addresses.join(", ") : String(r.to_addresses ?? "");
      console.log(
        `     thread=${r.gmail_thread_id}  rfcMessageId=${r.rfc_message_id ? "present" : "MISSING -> no_message_id"}  to=${to || "MISSING -> no_recipient"}`,
      );
    }
    if (plannable.length === 0) console.log("     (no stored message carries a gmail_thread_id)");

    console.log(`\n  -- email_message reaching this person (${mails.length}) --`);
    for (const m of mails) {
      console.log(
        `     ${m.sent_at.slice(0, 19)}  ${m.direction.padEnd(9)} bd=${m.bd_name ?? "NULL"}  ${(m.subject ?? "(no subject)").slice(0, 60)}`,
      );
    }
    if (mails.length === 0) console.log("     (none)");
  }

  // How wide is this? Every pending queue row, classified by what the button
  // can offer it. `thread_only` is the interesting bucket: a real Gmail thread
  // of this BD's own exists, but `emailedByMe` is false because every send was
  // a sequence send, so the row is offered "Correo" (a cold compose) instead
  // of "Insistir" on the thread that is already open.
  console.log("\n\n=== scope: pending queue rows by what the button can offer ===");
  const buckets = [
    ...(await db.execute<{ bucket: string; rows: number; people: number }>(sql`
      with q as (
        select q.id, q.bd_id, q.person_id,
               exists (
                 select 1 from activity a
                 where a.person_id = q.person_id and a.type = 'email_sent'
                   and a.actor_bd_id = q.bd_id and a.metadata ->> 'sequenceId' is null
               ) as emailed_by_me,
               exists (
                 select 1 from activity a
                 where a.person_id = q.person_id and a.type = 'email_sent'
                   and a.actor_bd_id = q.bd_id and a.metadata ->> 'gmailThreadId' is not null
               ) as has_own_thread
        from follow_up_queue_item q
        where q.state = 'pending'
      )
      select case
               when emailed_by_me and has_own_thread then 'both flags -> Insistir today, Insistir after'
               when emailed_by_me and not has_own_thread then 'PERSONAL, NO THREAD -> Insistir today that falls back to compose'
               when has_own_thread then 'THREAD ONLY -> Correo today, could Insistir'
               else 'neither -> Correo, correctly'
             end as bucket,
             count(*)::int as rows,
             count(distinct person_id)::int as people
      from q
      group by 1
      order by rows desc
    `)),
  ];
  for (const b of buckets) {
    console.log(`  ${String(b.rows).padStart(5)} rows / ${String(b.people).padStart(5)} people  ${b.bucket}`);
  }

  // Does the sequence still owe these people a step-2 reminder? If it does, a
  // manual "Insistir" would collide with it; if the reminder is stalled or
  // finished, a manual insist is the ONLY way to follow up.
  console.log("\n=== sequence_member states, and overdue step-2 reminders ===");
  const seq = [
    ...(await db.execute<{ state: string; n: number; overdue: number }>(sql`
      select sm.state,
             count(*)::int as n,
             count(*) filter (where sm.reminder_due_at is not null and sm.reminder_due_at < now())::int as overdue
      from sequence_member sm
      group by 1
      order by n desc
    `)),
  ];
  for (const s of seq) {
    console.log(`  ${String(s.n).padStart(5)}  state=${s.state.padEnd(12)} with a reminder already past due: ${s.overdue}`);
  }

  process.exit(0);
}

void main();
