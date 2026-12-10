// Shared by the two subject-rule measurement scripts: the live sequence subjects, each WITH the company name the prompt
// was given, so a header subject ("Avalith <-> Co: topic") is judged as a header subject.
//
// Why this exists: both scripts used to call validateSubject(subject) with no company name, which is the HEADERLESS branch.
// After the 2026-12-03 format change every correct subject names Avalith in its header, so that branch reports
// names_avalith (and too_long over 60) on all of them, and the format trial the owner means to measure with these scripts
// would read as roughly 100% violations.
//
// The company name follows the prompt's own precedence (subjectCompanyName in messagePrompt.ts, which subjectRuleOptions in
// generateMessage.ts uses too): the hiring company's display name first, then the contact's own company. The hiring name is
// target_company.display_name, found the way getCompanyPostingsForKey finds it: the person's company_key directly, else
// through company_alias. A row with no name by either route is judged by the headerless branch, as the generator does.
//
// Read-only. Printing subjects and company names is local-only, never into a PR body or any shared artifact.
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { toSubjectRow, type RawSubjectRow, type SubjectRow } from "./subject-rule-judge";

/** One round trip. `order` is a fixed literal, never caller text. */
export async function loadSubjectRows(order: "asc" | "desc"): Promise<SubjectRow[]> {
  const raw = (await db.execute(sql`
    select
      d.subject,
      d.generated_at,
      coalesce(
        (select tc.display_name from target_company tc where tc.company_key = p.company_key),
        (select tc.display_name from company_alias ca join target_company tc on tc.company_key = ca.company_key where ca.alias_key = p.company_key limit 1)
      ) as posting_name,
      p.company as person_company
    from sequence_draft d
    join sequence_member sm on sm.id = d.sequence_member_id
    join person p on p.id = sm.person_id
    where d.subject is not null
    order by d.generated_at ${sql.raw(order === "asc" ? "asc" : "desc")}
  `)) as unknown as RawSubjectRow[];
  return raw.map(toSubjectRow);
}

export { judgeRow } from "./subject-rule-judge";
export type { SubjectRow } from "./subject-rule-judge";
