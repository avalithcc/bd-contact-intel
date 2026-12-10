// The pure half of subject-rule-rows.ts (no database import, so a unit test can load it): the row shape, the company-name
// precedence and the judge. See subject-rule-rows.ts for why every row must carry its company name.
import { subjectCompanyName } from "@/lib/outreach/messagePrompt";
import { SUBJECT_HEADER_PREFIX, validateSubject, type SubjectViolation } from "@/lib/outreach/subjectRules";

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

export function violationLabel(v: SubjectViolation): string {
  switch (v.kind) {
    case "banned_phrase":
      return `banned_phrase:${v.term}`;
    case "banned_word_pair":
      return `banned_word_pair:${v.terms.join("+")}`;
    case "wrong_shape":
      return `wrong_shape:${v.detail}`;
    default:
      return v.kind;
  }
}

// The rules that applied BEFORE the header format existed, so they are meaningful on every row: the validator falls back to
// the whole line for them when the shape is broken. The shape rules (wrong_shape, wrong_company, avalith_outside_header,
// topic_too_long, company_headline) only mean something on a row that is in the format.
const CONTENT_KINDS: ReadonlySet<SubjectViolation["kind"]> = new Set(["banned_phrase", "banned_word_pair", "too_long", "names_avalith", "names_sender", "asks_a_question"]);

export interface SubjectSummary {
  population: number;
  withoutCompanyName: number;
  inHeaderFormat: number;
  headerFormatBreaking: number;
  /** Null while no row is in the format: a rate over zero rows is not applicable, never 0% and never 100%. */
  headerFormatRate: number | null;
  /** Content violations by label, counted across ALL rows. */
  content: Map<string, number>;
  /** Violations of the header-format rows, by label (shape rules included). */
  headerFormat: Map<string, number>;
}

export function summarizeSubjectRows(rows: readonly SubjectRow[]): SubjectSummary {
  const content = new Map<string, number>();
  const headerFormat = new Map<string, number>();
  let inHeaderFormat = 0;
  let headerFormatBreaking = 0;
  for (const r of rows) {
    const violations = judgeRow(r);
    for (const v of violations) {
      if (CONTENT_KINDS.has(v.kind)) content.set(violationLabel(v), (content.get(violationLabel(v)) ?? 0) + 1);
    }
    if (!r.subject.startsWith(SUBJECT_HEADER_PREFIX)) continue;
    inHeaderFormat += 1;
    if (violations.length > 0) headerFormatBreaking += 1;
    for (const v of violations) headerFormat.set(violationLabel(v), (headerFormat.get(violationLabel(v)) ?? 0) + 1);
  }
  return {
    population: rows.length,
    withoutCompanyName: rows.filter((r) => r.companyName === null).length,
    inHeaderFormat,
    headerFormatBreaking,
    headerFormatRate: inHeaderFormat > 0 ? headerFormatBreaking / inHeaderFormat : null,
    content,
    headerFormat,
  };
}
