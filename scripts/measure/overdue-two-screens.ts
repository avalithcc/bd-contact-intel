/**
 * Read-only: the Secuencias list and the Seguimientos section must report the
 * SAME overdue numbers, per sequence, because they now share one SQL
 * definition of "pending" and one of "overdue".
 *
 * WHY THIS IS THE CHECK THAT MATTERS. Each screen could be verified alone and
 * both could still be wrong together, or right alone and inconsistent. The
 * owner reads them minutes apart; two numbers that disagree in front of him is
 * the failure this refactor exists to prevent. So this calls BOTH screens'
 * own readers and compares them row by row:
 *
 *   list    -> listAllSequences + listView        (pageQueries.readListRows)
 *   section -> listPendingRemindersBySequence     (buildPendingRemindersQuery)
 *
 * The two reach the data by different shapes — the list is a flat per-member
 * join grouped in JavaScript, the section is a SQL aggregate — so agreement is
 * evidence about the shared fragments and not a tautology.
 *
 * GUARD SCOPE (README rule 1): the guard covers the one connection it is set
 * on, not the pool; every read here is sequential and issues no write.
 *
 * Usage: npx tsx --env-file=.env scripts/measure/overdue-two-screens.ts
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { listAllSequences } from "@/lib/sequences/pageQueries";
import { listView } from "@/lib/sequences/listView";
import { listPendingRemindersBySequence } from "@/lib/sequences/pendingRemindersDb";

async function main() {
  await db.execute(sql`set session characteristics as transaction read only`);

  const { rows } = await listAllSequences();
  const list = listView(rows).rows;

  const owners = [
    ...(await db.execute<{ id: string; name: string | null }>(sql`
      select b.id::text as id, b.name from bd b
      where exists (select 1 from sequence s where s.owner_bd_id = b.id)
    `)),
  ];
  const section = new Map<string, { pending: number; overdue: number; days: number }>();
  for (const o of owners) {
    for (const r of await listPendingRemindersBySequence(o.id)) {
      section.set(r.name, { pending: r.pending, overdue: r.overdue, days: r.oldestOverdueDays });
    }
  }

  console.log("=== Secuencias list, as the row will render ===");
  for (const r of list) {
    if (r.remindersToReview === 0) {
      console.log(`  ${r.finished ? "(terminada)" : "(sin recordatorios)"}  "${r.name}"`);
      continue;
    }
    const overdueBadge = r.remindersOverdue > 0 ? `[${r.remindersOverdue} vencidos]` : "[no overdue badge]";
    const oldest = r.remindersOverdue > 0 ? `el mas viejo, hace ${r.remindersOldestOverdueDays} dias` : "(no oldest phrase)";
    console.log(`  [${r.remindersToReview} pendientes] ${overdueBadge.padEnd(18)} ${oldest.padEnd(32)} "${r.name}"`);
  }

  console.log("\n=== do the two screens agree, per sequence? ===");
  let disagreements = 0;
  for (const r of list) {
    const s = section.get(r.name);
    if (r.remindersToReview === 0 && !s) continue;
    if (!s) {
      console.log(`  MISSING from the Seguimientos section: "${r.name}" (list says ${r.remindersToReview} pending)`);
      disagreements++;
      continue;
    }
    const same =
      s.pending === r.remindersToReview && s.overdue === r.remindersOverdue && s.days === r.remindersOldestOverdueDays;
    console.log(
      `  ${same ? "agree  " : "DIFFER "} "${r.name}": list ${r.remindersToReview}/${r.remindersOverdue}/${r.remindersOldestOverdueDays}d  vs  section ${s.pending}/${s.overdue}/${s.days}d`,
    );
    if (!same) disagreements++;
  }
  for (const [name, s] of section) {
    if (!list.some((r) => r.name === name)) {
      console.log(`  MISSING from the Secuencias list: "${name}" (section says ${s.pending} pending)`);
      disagreements++;
    }
  }
  console.log(
    disagreements === 0
      ? `\n  ALL AGREE — one definition of pending and one of overdue, two screens.`
      : `\n  ${disagreements} DISAGREEMENT(S) — do not ship.`,
  );

  process.exit(0);
}

void main();
