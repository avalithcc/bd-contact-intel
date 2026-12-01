/**
 * Read-only: a sequence member sitting at `sent` past its reminder date is
 * owed a step-2 follow-up. Does ANY screen tell the owner it is waiting?
 *
 * WHY THIS MEASUREMENT EXISTS. Found while diagnosing why Federico Carossino
 * had no "Insistir" in Seguimientos (scripts/measure/follow-up-email-action.ts):
 * his sequence membership was `state=sent` with `reminder_due_at` four days in
 * the past. 18 of 21 `sent` members were in the same position.
 *
 * The step-2 reminder needs TWO human-adjacent steps — a draft has to be
 * generated, then approved — and the two are surfaced very differently:
 *
 *  - The Secuencias LIST counts `remindersToReview` (listView.ts), defined in
 *    stats.ts as `m.reminder != null && m.reminder.approvedAt === null`. It
 *    therefore requires the DRAFT TO EXIST. A member that is due but whose
 *    reminder was never written counts as zero, and the row reads idle.
 *  - The member CARD does distinguish them (memberCard.ts): `reminderMissing`
 *    ("Generar recordatorio") when due with no draft, `reminderToday`
 *    ("Revisar"/"Aprobar") when a draft is waiting. Both are `tone: "warn"` —
 *    but only inside that one sequence's detail page.
 *
 * So the question this answers is not "is the pipeline broken" (it is not,
 * nothing auto-sends a step 2 by design) but "how many are waiting, in which
 * of the two stages, and for how long" — because the two stages differ in
 * whether anything outside the detail page counts them at all.
 *
 * `no_reply` members are excluded from the waiting population on purpose:
 * releaseQueries.ts transitions `sent -> no_reply` on `release_step2`, so
 * their step 2 already went out and the stale `reminder_due_at` is not work.
 *
 * GUARD SCOPE (README rule 1): the guard covers the one connection it is set
 * on, not the pool; every read here is sequential and issues no write.
 *
 * Usage: npx tsx --env-file=.env scripts/measure/overdue-step2-reminders.ts
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";

async function main() {
  await db.execute(sql`set session characteristics as transaction read only`);

  // Stage of every member still at `sent`, split by whether the reminder is
  // due and how far the draft got. "Counted by the list" marks the only stage
  // the Secuencias list surfaces.
  console.log("=== members at state='sent', by reminder stage ===");
  const stages = [
    ...(await db.execute<{ stage: string; n: number; oldest_days: number | null; counted: string }>(sql`
      with m as (
        select sm.id, sm.reminder_due_at,
               d.id as draft_id, d.approved_at,
               case
                 when sm.reminder_due_at is null then 'no reminder date at all'
                 when sm.reminder_due_at > now() then 'not due yet'
                 when d.id is null then 'DUE, reminder never written'
                 when d.approved_at is null then 'DUE, draft written, not approved'
                 else 'DUE, approved (waiting on the release job)'
               end as stage,
               case
                 when d.id is not null and d.approved_at is null then 'yes'
                 else 'no'
               end as counted
        from sequence_member sm
        left join sequence_draft d on d.sequence_member_id = sm.id and d.step = 2
        where sm.state = 'sent'
      )
      select stage,
             count(*)::int as n,
             max(extract(day from now() - reminder_due_at))::int as oldest_days,
             -- string_agg, NOT min(): with mixed values min() silently reports
             -- one stage as wholly uncounted when only part of it is.
             string_agg(distinct counted, '/') as counted
      from m
      group by stage
      order by n desc
    `)),
  ];
  for (const s of stages) {
    console.log(
      `  ${String(s.n).padStart(3)}  ${s.stage.padEnd(42)} oldest overdue: ${s.oldest_days ?? "-"}d   counted by the Secuencias list: ${s.counted}`,
    );
  }

  // What each candidate definition of the badge would count. The one shipped
  // today ignores due-ness entirely (stats.ts: `reminder != null &&
  // approvedAt === null`), so widening it to include the missing drafts must
  // be checked against due-ness too, or the badge gains future work it cannot
  // act on — or loses rows it counts today.
  console.log("\n=== what each badge definition would count ===");
  const [defs] = [
    ...(await db.execute<{
      shipped: number;
      due_and_unapproved: number;
      any_unapproved: number;
      not_due_with_draft: number;
      due_no_draft: number;
    }>(sql`
      with m as (
        select sm.reminder_due_at, d.id as draft_id, d.approved_at
        from sequence_member sm
        left join sequence_draft d on d.sequence_member_id = sm.id and d.step = 2
        where sm.state = 'sent'
      )
      select
        count(*) filter (where draft_id is not null and approved_at is null)::int as shipped,
        count(*) filter (where reminder_due_at < now() and approved_at is null)::int as due_and_unapproved,
        count(*) filter (where approved_at is null)::int as any_unapproved,
        count(*) filter (where reminder_due_at >= now() and draft_id is not null and approved_at is null)::int as not_due_with_draft,
        count(*) filter (where reminder_due_at < now() and draft_id is null)::int as due_no_draft
      from m
    `)),
  ];
  console.log(`  shipped today  (draft exists, unapproved; due-ness ignored) : ${defs?.shipped}`);
  console.log(`  proposed       (DUE and unapproved, draft or not)           : ${defs?.due_and_unapproved}`);
  console.log(`  widest         (unapproved, due-ness ignored)              : ${defs?.any_unapproved}`);
  console.log(`  -> would JOIN the count (due, no draft yet)                : ${defs?.due_no_draft}`);
  console.log(`  -> would LEAVE the count (not due yet, draft already there): ${defs?.not_due_with_draft}`);

  // Who they are, so the owner can act on them by name.
  console.log("\n=== the overdue ones, by name ===");
  const rows = [
    ...(await db.execute<{
      sequence: string;
      owner: string | null;
      person: string;
      company: string | null;
      due: string;
      days: number;
      draft: string;
    }>(sql`
      select s.name as sequence,
             b.name as owner,
             trim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')) as person,
             p.company,
             sm.reminder_due_at::date::text as due,
             extract(day from now() - sm.reminder_due_at)::int as days,
             case
               when d.id is null then 'never written'
               when d.approved_at is null then 'written, NOT approved'
               else 'approved'
             end as draft
      from sequence_member sm
      join sequence s on s.id = sm.sequence_id
      join person p on p.id = sm.person_id
      left join bd b on b.id = s.owner_bd_id
      left join sequence_draft d on d.sequence_member_id = sm.id and d.step = 2
      where sm.state = 'sent' and sm.reminder_due_at is not null and sm.reminder_due_at < now()
      order by sm.reminder_due_at
    `)),
  ];
  for (const r of rows) {
    console.log(
      `  ${r.due}  +${String(r.days).padStart(2)}d  ${r.person.padEnd(26)} ${(r.company ?? "-").padEnd(24)} ${r.draft.padEnd(22)} seq="${r.sequence}" owner=${r.owner ?? "-"}`,
    );
  }
  if (rows.length === 0) console.log("  (none)");

  // What the Secuencias list would actually display for those sequences, so
  // the gap is shown rather than asserted.
  console.log("\n=== what the Secuencias list shows for the sequences holding them ===");
  const seqs = [
    ...(await db.execute<{
      sequence: string;
      overdue: number;
      list_counts: number;
      invisible: number;
    }>(sql`
      select s.name as sequence,
             count(*) filter (where sm.reminder_due_at < now())::int as overdue,
             count(*) filter (where sm.reminder_due_at < now() and d.id is not null and d.approved_at is null)::int as list_counts,
             count(*) filter (where sm.reminder_due_at < now() and d.id is null)::int as invisible
      from sequence_member sm
      join sequence s on s.id = sm.sequence_id
      left join sequence_draft d on d.sequence_member_id = sm.id and d.step = 2
      where sm.state = 'sent' and sm.reminder_due_at is not null
      group by s.id, s.name
      having count(*) filter (where sm.reminder_due_at < now()) > 0
      order by overdue desc
    `)),
  ];
  for (const s of seqs) {
    console.log(
      `  "${s.sequence}": ${s.overdue} overdue — the list says "${s.list_counts} recordatorios por aprobar", so ${s.invisible} are invisible outside the detail page`,
    );
  }

  process.exit(0);
}

void main();
