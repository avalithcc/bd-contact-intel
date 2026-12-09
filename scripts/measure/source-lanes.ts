/**
 * Read-only: the provenance vocabulary already in use, and how each lane performs.
 *
 * The owner wants Sellbird-sourced opportunities told apart inside the CRM, to judge whether that route is worth
 * keeping. That needs two things this prints:
 *
 *  1. THE VOCABULARY. `person.source_key` is free text with no FK (unlike `lead.source_key`, which references the
 *     `lead_source` lookup), so a new value is a convention, not a constraint. Inventing a style ("Sellbird",
 *     "sellbird-import", "SELLBIRD") where one already exists would make the lane unqueryable next to the others.
 *     So: read what is there and match it.
 *  2. THE BASELINE. "Is this plugin relevant?" is only answerable against the lanes that already exist. A lane that
 *     brings 200 people of whom none is reachable is worth less than one that brings 20 who all are. So each lane is
 *     printed with its funnel, not just its row count.
 *
 * WHY THESE FUNNEL STEPS, and why they are not the same question:
 *  - people       : rows that survive the merge rule (`merged_into_id is null`). A merged-away row is hidden from
 *                   every read (design D6), so counting it would inflate every lane.
 *  - with_email   : has an address at all. Without one the row cannot enter outreach, whatever else it has.
 *  - mailable     : email_status is not 'bounced' AND neither the address nor its domain is suppressed. The
 *                   suppression half is spelled EXACTLY as the send path spells it (src/lib/sequences/rosterQuery.ts
 *                   and pickerQuery.ts): `kind = 'address'` matched on email_normalized, or `kind = 'domain'`
 *                   matched on its domain part. An earlier version of this file asked for `kind = 'email'`, a value
 *                   no writer or reader of email_suppression has ever used, so the `not exists` was always true and
 *                   this column silently meant "with_email minus bounced" while claiming to mean more. Only 5
 *                   suppression rows existed at the time, so no reported figure moved - which is luck, not a check.
 *                   It is still NOT the full roster gate: the send path also refuses `email_source =
 *                   'pattern_inferred'` unless verified, and filters on client status. This is a reachability
 *                   ceiling, not a send forecast.
 *  - owned        : owner_bd_id is not null. The drafting consumer requires an owner, so an unowned person is
 *                   draftable only after someone claims it - the gap that cost 9 companies before (see
 *                   [[producer-gate-is-not-the-draft-gate]]).
 *
 * Deliberately NOT counted here: replies. A reply rate belongs to a dated cohort of SENT messages, not to a
 * provenance lane that spans years of imports; mixing them is the exact error that once read LinkedIn history from
 * 2012 as a reply to this month's email. Use scripts/measure/auto-prospecting-cohort.ts for that.
 *
 * GUARD SCOPE: the read-only guard covers the one connection it is set on, not the pool; every read here is
 * sequential and issues no write.
 *
 * Usage: npx tsx --env-file=.env scripts/measure/source-lanes.ts
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";

type Lane = {
  source_key: string | null;
  people: number;
  with_email: number;
  mailable: number;
  owned: number;
  first_seen: string | null;
  last_seen: string | null;
};

async function main() {
  await db.execute(sql`set session characteristics as transaction read only`);

  const lanes = [
    ...(await db.execute<Lane>(sql`
      select p.source_key,
             count(*)::int as people,
             count(*) filter (where p.email_normalized is not null)::int as with_email,
             count(*) filter (
               where p.email_normalized is not null
                 and coalesce(p.email_status, '') <> 'bounced'
                 and not exists (
                   select 1 from email_suppression es
                   where (es.kind = 'address' and es.value = p.email_normalized)
                      or (es.kind = 'domain' and es.value = split_part(p.email_normalized, '@', 2))
                 )
             )::int as mailable,
             count(*) filter (where p.owner_bd_id is not null)::int as owned,
             min(p.created_at)::date::text as first_seen,
             max(p.created_at)::date::text as last_seen
      from person p
      where p.merged_into_id is null
      group by p.source_key
      order by count(*) desc
    `)),
  ];

  // The registered lead sources are a DIFFERENT namespace (lead.source_key has an FK to this table). Printed so the
  // naming convention of each is visible side by side rather than assumed to be shared.
  const registered = [
    ...(await db.execute<{ key: string; display_name: string }>(sql`
      select key, display_name from lead_source order by key
    `)),
  ];

  const total = lanes.reduce((n, l) => n + l.people, 0);

  console.log(`person.source_key — free text, NO foreign key. ${lanes.length} distinct value(s) over ${total} people.\n`);
  console.log(`  people  w/email  mailable    owned  first        last         source_key`);
  for (const l of lanes) {
    console.log(
      `  ${String(l.people).padStart(6)}  ${String(l.with_email).padStart(7)}  ${String(l.mailable).padStart(8)}` +
        `  ${String(l.owned).padStart(7)}  ${(l.first_seen ?? "-").padEnd(11)}  ${(l.last_seen ?? "-").padEnd(11)}` +
        `  ${l.source_key === null ? "(null — no provenance recorded)" : l.source_key}`,
    );
  }

  console.log(`\nlead_source (the OTHER namespace: lead.source_key has an FK to it)`);
  if (registered.length === 0) console.log(`  (empty)`);
  for (const r of registered) console.log(`  ${r.key.padEnd(24)} ${r.display_name}`);

  process.exit(0);
}

void main();
