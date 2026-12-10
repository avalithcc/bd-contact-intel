// Read-only: how the live step-1 sequence subjects fare against the subject rule, judged by the SAME validator the generator
// enforces (src/lib/outreach/subjectRules.ts).
//
// This exists because an earlier fix for vendor-vocabulary subjects shipped with no way to tell whether it had worked. It had
// not: the rule sat in the prompt for weeks while a large share of live subjects broke it, and that only surfaced when the
// owner read his own outbox. Run this before and after a prompt change.
//
// THE OUTPUT IS SPLIT ON PURPOSE. A subject generated before the header format was deployed cannot satisfy it and reports
// wrong_shape:prefix by construction, so a single "share breaking the rule" reads as a catastrophe that is an artifact (52 of 52
// before deploy). The shape result is therefore reported as how many rows are in the format at all, the rate is computed over
// THOSE rows only (not applicable while there are none), and the content rules, which applied before the format, are counted
// across all rows. Rows are step 1 only: see subject-rule-rows.ts, which also records the one divergence it cannot avoid.
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { loadSubjectRows } from "./subject-rule-rows";
import { summarizeSubjectRows } from "./subject-rule-judge";

async function main() {
  await db.execute(sql`set session characteristics as transaction read only`);

  // Each row carries the company name the prompt was given, so a header subject is judged as a header subject.
  const rows = await loadSubjectRows("desc");

  const sum = summarizeSubjectRows(rows);
  console.log(`population: ${sum.population} step-1 subjects (${sum.withoutCompanyName} with no company name, judged by the headerless branch)`);
  console.log(`\nin the header format "Avalith <-> Company: topic": ${sum.inHeaderFormat}`);
  console.log("  a subject generated before the format is deployed cannot satisfy it and reports wrong_shape:prefix by construction.");
  const rate = sum.headerFormatRate === null ? "n/a (no row is in the format yet)" : `${Math.round(sum.headerFormatRate * 1000) / 10}%`;
  console.log(`  rule-breaking rate over the header-format rows: ${sum.headerFormatBreaking} of ${sum.inHeaderFormat} = ${rate}`);
  for (const [kind, n] of [...sum.headerFormat.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${kind}`);
  console.log("\ncontent violations across ALL rows (banned vocabulary, question mark, sender name, Avalith in a headerless subject, length):");
  for (const [kind, n] of [...sum.content.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${kind}`);
  console.log("\nsample subjects with a content violation:");
  let shown = 0;
  for (const r of rows) {
    if (shown >= 15) break;
    if (summarizeSubjectRows([r]).content.size === 0) continue;
    shown += 1;
    console.log(`  [${r.subject.length}] ${r.subject}`);
  }

  process.exit(0);
}
void main();
