// Read-only: did enforcing the subject rule actually change what ships?
// Splits live subjects at the moment PR #447 deployed (2026-11-16T19:37:48Z) and judges both halves with the SAME validator the
// generator now enforces. The computation is splitBeforeAfter in subject-rule-judge.ts, under test.
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { loadSubjectRows } from "./subject-rule-rows";
import { formatSummaryLines, splitBeforeAfter } from "./subject-rule-judge";

// THE BOUNDARY IS THE VOCABULARY RULE (PR #447), not the subject format. The format deploy is a second boundary: when it ships,
// add a second constant and a third split here, and until then the AFTER half means "after the vocabulary rule" only.
const LIVE = new Date("2026-11-16T19:37:48Z");

async function main() {
  await db.execute(sql`set session characteristics as transaction read only`);
  const rows = await loadSubjectRows("asc");
  const { before, after, marks } = splitBeforeAfter(rows, LIVE);

  // Each half is reported exactly like subject-rule-violations.ts: the header-format count, the rate over THOSE rows only
  // (n/a while there are none), the content violations, and the length of the pre-format rows against the rule in force then.
  for (const [label, summary] of [
    ["BEFORE the vocabulary rule", before.summary],
    ["AFTER the vocabulary rule", after.summary],
  ] as const) {
    for (const line of formatSummaryLines(summary, label)) console.log(line);
    console.log("");
  }

  // The verdict per row is the FULL validator verdict for a row in the header format, and content kinds plus length-vs-60 for
  // the rest, with the labels printed so nobody has to trust a binary.
  console.log("subjects generated since the vocabulary rule went live:");
  for (const m of marks) {
    console.log(`  ${m.breaking ? "BREAKS" : "ok    "} [${m.row.subject.length}] ${m.row.subject}${m.labels.length ? `   <- ${m.labels.join(", ")}` : ""}`);
  }
  process.exit(0);
}
void main();
