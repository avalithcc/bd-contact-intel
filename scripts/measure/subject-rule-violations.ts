// Read-only: what share of live sequence subjects break the subject rule, judged by the SAME validator the generator
// now enforces (src/lib/outreach/subjectRules.ts).
//
// This exists because the previous attempt to fix vendor-vocabulary subjects shipped with no way to tell whether it
// had worked. It had not: the rule sat in the prompt for weeks while roughly 4 in 10 live subjects broke it, and that
// only surfaced when the owner read his own outbox. Run this before and after a prompt change.
import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { SubjectViolation } from "@/lib/outreach/subjectRules";
import { judgeRow, loadSubjectRows } from "./subject-rule-rows";

function label(v: SubjectViolation): string {
  switch (v.kind) {
    case "banned_phrase":
      return `banned_phrase:${v.term}`;
    case "banned_word_pair":
      return `banned_word_pair:${v.terms.join("+")}`;
    case "too_long":
      return "too_long";
    case "names_avalith":
      return "names_avalith";
    case "topic_too_long":
      return "topic_too_long";
    case "wrong_shape":
      return `wrong_shape:${v.detail}`;
    case "wrong_company":
      return "wrong_company";
    case "avalith_outside_header":
      return "avalith_outside_header";
    case "names_sender":
      return "names_sender";
    case "asks_a_question":
      return "asks_a_question";
    case "company_headline":
      return "company_headline";
  }
}

async function main() {
  await db.execute(sql`set session characteristics as transaction read only`);

  // Each row carries the company name the prompt was given, so a header subject is judged as a header subject.
  const rows = await loadSubjectRows("desc");

  const counts = new Map<string, number>();
  let bad = 0;
  const offenders: string[] = [];

  for (const r of rows) {
    const violations = judgeRow(r);
    if (violations.length === 0) continue;
    bad += 1;
    if (offenders.length < 15) offenders.push(`[${r.subject.length}] ${r.subject}`);
    for (const v of violations) counts.set(label(v), (counts.get(label(v)) ?? 0) + 1);
  }

  const pct = rows.length > 0 ? Math.round((bad / rows.length) * 1000) / 10 : 0;
  const headerless = rows.filter((r) => r.companyName === null).length;
  console.log(`live subjects: ${rows.length} (${headerless} with no company name, judged by the headerless branch)`);
  console.log(`breaking the rule: ${bad} (${pct}%)`);
  console.log("\nby violation:");
  for (const [kind, n] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(n).padStart(4)}  ${kind}`);
  }
  console.log("\nsample offenders:");
  for (const o of offenders) console.log(`  ${o}`);

  process.exit(0);
}
void main();
