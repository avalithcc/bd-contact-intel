// The pure half of subject-rule-rows.ts (no database import, so a unit test can load it): the row shape, the company-name
// precedence and the judge. See subject-rule-rows.ts for why every row must carry its company name.
import { subjectCompanyName } from "@/lib/outreach/messagePrompt";
import { validateSubject, type SubjectViolation } from "@/lib/outreach/subjectRules";

export interface SubjectRow {
  subject: string;
  generatedAt: Date;
  /** The name validateSubject is given; null judges the row by the headerless branch. */
  companyName: string | null;
}

export interface RawSubjectRow {
  subject: string;
  generated_at: Date | string;
  posting_name: string | null;
  person_company: string | null;
}

/** Pure, so the precedence and the Date normalization are testable without a database. */
export function toSubjectRow(r: RawSubjectRow): SubjectRow {
  return {
    subject: r.subject,
    generatedAt: new Date(r.generated_at),
    companyName: subjectCompanyName(r.posting_name ? { displayName: r.posting_name } : null, r.person_company),
  };
}

export function judgeRow(r: SubjectRow): SubjectViolation[] {
  return validateSubject(r.subject, { companyName: r.companyName });
}
