/**
 * Read-only: what the new "Recordatorios de secuencia" section on /follow-ups
 * will actually render, read through its OWN function.
 *
 * WHY THIS EXISTS. `listPendingRemindersBySequence` is a new aggregate whose
 * unit tests can only pin the SQL TEXT — "a sequence with no pending reminder
 * must not appear" and the ordering by days overdue are enforced by the join,
 * the where and the order by, which no unit test executes. So the behaviour is
 * verified here, against production, by calling the function the page calls.
 *
 * It also re-reads the Secuencias list badge through `listAllSequences` +
 * `listView`, because this change re-pointed that badge's SQL at a shared
 * fragment (`pendingReminderSql`). The two numbers must agree: the section's
 * total IS the badge's total, by construction. If they disagree, the shared
 * fragment did not render what it replaced.
 *
 * GUARD SCOPE (README rule 1): the guard covers the one connection it is set
 * on, not the pool; every read here is sequential and issues no write.
 *
 * Usage: npx tsx --env-file=.env scripts/measure/pending-reminders-section.ts
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { listPendingRemindersBySequence } from "@/lib/sequences/pendingRemindersDb";
import { listAllSequences } from "@/lib/sequences/pageQueries";
import { listView } from "@/lib/sequences/listView";

async function main() {
  await db.execute(sql`set session characteristics as transaction read only`);

  const owners = [
    ...(await db.execute<{ id: string; name: string | null }>(sql`
      select b.id::text as id, b.name
      from bd b
      where exists (select 1 from sequence s where s.owner_bd_id = b.id)
      order by b.name
    `)),
  ];

  let grandTotal = 0;
  for (const o of owners) {
    const rows = await listPendingRemindersBySequence(o.id);
    if (rows.length === 0) continue;
    console.log(`\n=== the section, as ${o.name ?? o.id} would see it ===`);
    let total = 0;
    for (const r of rows) {
      total += Number(r.pending);
      console.log(
        `  ${String(r.pending).padStart(3)} pendientes  ${String(r.overdue).padStart(3)} vencidos  ` +
          `(escritos ${r.written} / sin escribir ${r.notWritten})  mas viejo ${r.oldestOverdueDays}d  "${r.name}"`,
      );
    }
    console.log(`  --- section total: ${total}`);
    grandTotal += total;
  }
  if (grandTotal === 0) console.log("\n(no BD has a pending reminder — the section would not render for anyone)");

  // The same population, through the OTHER consumer of the shared fragment.
  const { rows: seqRows } = await listAllSequences();
  const badgeTotal = listView(seqRows).rows.reduce((acc, r) => acc + r.remindersToReview, 0);
  console.log(`\n=== cross-check through the Secuencias list badge ===`);
  console.log(`  section total across every BD : ${grandTotal}`);
  console.log(`  badge total across every BD   : ${badgeTotal}`);
  console.log(
    grandTotal === badgeTotal
      ? `  AGREE — the shared fragment renders the same rule on both call sites.`
      : `  DISAGREE — pendingReminderSql does not match what it replaced. Do not ship.`,
  );

  process.exit(0);
}

void main();
