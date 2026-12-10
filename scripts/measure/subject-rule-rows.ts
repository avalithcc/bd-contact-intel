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
// STEP 1 ONLY (`d.step = 1` below). A step-2 reminder's subject is not chosen by a model: reminderSubject(step1) puts "Re: "
// in front of step 1's subject (src/lib/sequences/draftQueries.ts), and the generator never validates it. So a reminder can
// never satisfy a format that requires the line to START with the header, and judging it separately only measures the "Re: "
// prefix. It inherits step 1's subject, so validating step 1 validates both. Measured on production 2026-12-04: 36 of 88
// rows were step-2 reminders (30 starting "Re:"), 41% of the population, all reporting the shape failure by construction.
//
// The step filter also drops 6 of the 36 step-2 rows that do NOT start with "Re:": older, model-chosen subjects. That history is
// out of this measure by decision, not by accident.
//
// ONE DIVERGENCE THIS MEASUREMENT CANNOT AVOID. The generator takes the hiring company's name from getCompanyPostingsForKey,
// which returns null unless the company has open, fresh IT postings (src/lib/hiring/queries.ts); this loader takes
// target_company.display_name whenever a row exists, and it reads CURRENT values, not the values at generated_at. A company
// with a target_company row but no open postings at draft time was generated with person.company, and is judged here
// against display_name: if the two differ, a CORRECT subject reads as wrong_company. History is not reconstructed. What it
// looks like in the output: wrong_company concentrated on rows whose hiring name differs from the person's company. It is
// zero today, but only because no row carries the header yet (the format is not deployed), so the zero is not evidence
// that the divergence is absent.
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
    where d.subject is not null and d.step = 1
    order by d.generated_at ${sql.raw(order === "asc" ? "asc" : "desc")}
  `)) as unknown as RawSubjectRow[];
  return raw.map(toSubjectRow);
}

export { judgeRow } from "./subject-rule-judge";
export type { SubjectRow } from "./subject-rule-judge";
