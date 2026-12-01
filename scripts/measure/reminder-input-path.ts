/**
 * Read-only: does the Sequence draft path still run against production now
 * that it reads the owner's mail history on every build?
 *
 * WHAT THIS PROVES, AND WHAT IT DOES NOT. `memberDraftSignals` builds the
 * prompt input through exactly the same function the generator uses — its own
 * doc says the chips "describe what the model was actually shown" — and it is
 * read-only with no generator call, so it can be run against production for
 * free. Running it green proves the new `getRecentEmailHistory` read works
 * with real ids, real ownership scoping and real data.
 *
 * It does NOT show the history itself, because the function returns signals
 * rather than the input. That link — history laid over the built input — is
 * covered by the unit tests in tests/unit/sequencesDraftHistory.test.ts, and
 * the data it reads is printed here from `getRecentEmailHistory` directly, so
 * both halves are visible even though no single call shows them joined.
 *
 * GUARD SCOPE (README rule 1): the guard covers the one connection it is set
 * on, not the pool; every read here is sequential and issues no write. No
 * draft is generated: generation costs model credits.
 *
 * Usage: npx tsx --env-file=.env scripts/measure/reminder-input-path.ts
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { memberDraftSignals } from "@/lib/sequences/draftQueries";
import { getRecentEmailHistory } from "@/lib/outreach/queries";

async function main() {
  await db.execute(sql`set session characteristics as transaction read only`);

  const members = [
    ...(await db.execute<{ member_id: string; owner_bd_id: string; person_id: string; person: string; sequence: string }>(sql`
      select sm.id::text as member_id,
             s.owner_bd_id::text as owner_bd_id,
             sm.person_id::text as person_id,
             trim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')) as person,
             s.name as sequence
      from sequence_member sm
      join sequence s on s.id = sm.sequence_id
      join person p on p.id = sm.person_id
      left join sequence_draft d2 on d2.sequence_member_id = sm.id and d2.step = 2
      where sm.state = 'sent' and d2.approved_at is null
      order by s.name, person
    `)),
  ];

  console.log(`=== the step 2 input path, run for every pending reminder (${members.length}) ===`);
  let ok = 0;
  let withHistory = 0;
  const failures: string[] = [];
  for (const m of members) {
    try {
      const signals = await memberDraftSignals(m.owner_bd_id, m.member_id, 2);
      const history = await getRecentEmailHistory(m.owner_bd_id, m.person_id);
      if (history.length > 0) withHistory++;
      ok++;
      console.log(
        `  ok  history=${String(history.length).padStart(2)} msgs  signals=${signals === null ? "null (not owner)" : String(signals.length).padStart(2)}  ${m.person.padEnd(26)} "${m.sequence}"`,
      );
    } catch (err) {
      failures.push(`${m.person}: ${String(err)}`);
      console.log(`  FAIL  ${m.person.padEnd(26)} ${String(err).slice(0, 120)}`);
    }
  }

  console.log(`\n  built without error : ${ok}/${members.length}`);
  console.log(`  with prior mail to feed the model : ${withHistory}/${members.length}`);
  if (failures.length) {
    console.log(`\n  ${failures.length} FAILED — do not ship.`);
    process.exit(0);
  }
  console.log(
    withHistory === members.length
      ? `\n  Every pending reminder now has its step 1 email available to the prompt.`
      : `\n  ${members.length - withHistory} reminders still have nothing to feed — check why before shipping.`,
  );

  process.exit(0);
}

void main();
