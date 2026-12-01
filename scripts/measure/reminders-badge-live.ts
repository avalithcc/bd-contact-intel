/**
 * Read-only: what the Secuencias list badge will ACTUALLY show after widening
 * `reminder_to_review`, read through the screen's own query.
 *
 * WHY NOT RE-RUN THE SQL BY HAND. The expected numbers (11 -> 21) were derived
 * from a measurement query written separately
 * (scripts/measure/overdue-step2-reminders.ts). Transcribing a screen's SQL
 * into a second query and comparing the two proves only that I typed the same
 * thing twice — and this repo has produced four wrong numbers in one task that
 * way. So this calls `listAllSequences` and `listView`, the exact pair the page
 * renders from, and prints `remindersToReview` per row. If that disagrees with
 * the independent measurement, the implementation is wrong, not the arithmetic.
 *
 * GUARD SCOPE (README rule 1): the guard covers the one connection it is set
 * on, not the pool; every read here is sequential and issues no write.
 *
 * Usage: npx tsx --env-file=.env scripts/measure/reminders-badge-live.ts
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { listAllSequences } from "@/lib/sequences/pageQueries";
import { listView } from "@/lib/sequences/listView";

async function main() {
  await db.execute(sql`set session characteristics as transaction read only`);

  const { rows, capped } = await listAllSequences();
  const view = listView(rows);

  console.log(`=== the badge, per sequence (from listAllSequences + listView) ===`);
  let total = 0;
  let written = 0;
  let notWritten = 0;
  for (const r of view.rows) {
    const v = r as typeof r & { remindersWritten?: number; remindersNotWritten?: number };
    total += r.remindersToReview;
    written += v.remindersWritten ?? 0;
    notWritten += v.remindersNotWritten ?? 0;
    if (r.remindersToReview > 0) {
      console.log(
        `  ${String(r.remindersToReview).padStart(3)} pending  (written ${v.remindersWritten ?? "?"} / not written ${v.remindersNotWritten ?? "?"})  "${r.name}"`,
      );
    }
  }
  console.log(`\n  sequences read : ${view.rows.length}${capped ? " (CAPPED — the page would page)" : ""}`);
  console.log(`  TOTAL pending  : ${total}`);
  console.log(`  of those, written and unapproved: ${written}`);
  console.log(`  of those, never written         : ${notWritten}`);
  console.log(`\n  Expected after the change: 21 total = 11 written + 10 never written.`);
  console.log(`  (Independent measurement, same day: scripts/measure/overdue-step2-reminders.ts)`);

  process.exit(0);
}

void main();
