// Read-only: did enforcing the subject rule actually change what ships?
// Splits live subjects at the moment PR #447 deployed (2026-11-16T19:37:48Z) and
// judges both halves with the SAME validator the generator now enforces.
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { loadSubjectRows } from "./subject-rule-rows";
import { formatSummaryLines, summarizeSubjectRows } from "./subject-rule-judge";

const LIVE = new Date("2026-11-16T19:37:48Z");

async function main() {
  await db.execute(sql`set session characteristics as transaction read only`);
  const rows = await loadSubjectRows("asc");

  const halves = [
    ["BEFORE the rule was enforced", rows.filter((r) => r.generatedAt < LIVE)],
    ["AFTER ", rows.filter((r) => r.generatedAt >= LIVE)],
  ] as const;
  // Each half is reported exactly like subject-rule-violations.ts: the header-format count, the rate over THOSE rows only
  // (n/a while there are none) and the content violations across all rows. A single "share breaking the rule" is not
  // comparable across a format change: a subject written before the header existed breaks the shape by construction.
  for (const [label, set] of halves) {
    for (const line of formatSummaryLines(summarizeSubjectRows(set), label)) console.log(line);
    console.log("");
  }

  console.log("subjects generated since the rule went live (content violations only; the shape is not applicable before the format deploys):");
  for (const r of halves[1][1]) {
    const has = summarizeSubjectRows([r]).content.size > 0;
    console.log(`  ${has ? "BREAKS" : "ok    "} [${r.subject.length}] ${r.subject}`);
  }
  process.exit(0);
}
void main();
