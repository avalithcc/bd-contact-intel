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
    // The threshold is part of the label: the same kind is measured against 60 (headerless), against the per-name ceiling
    // (a company row whose shape is broken), and never fires on a well-shaped row. One label over three maxima cannot be acted on.
    case "too_long":
      return `too_long:max${v.max}`;
    default:
      return v.kind;
  }
}

// THE CRITERION for the content bucket: a violation kind belongs here when the validator evaluates it over the WHOLE LINE on a
// row whose shape is broken, AND the rule predates the header format. Such a rule is meaningful on every row, in-format or not.
//   in:  banned_phrase, banned_word_pair, names_sender, asks_a_question, company_headline - all read the topic, which on a
//        broken shape is the whole line, and all predate the header.
//   in:  too_long - the whole line against 60 (headerless) or the per-name ceiling (broken shape); labelled with its max.
//   in:  names_avalith - the headerless branch's "para Avalith" check.
//   in:  avalith_outside_header - the same incident on a row WITH a company name: with no recognizable header the whole line
//        is "after" it, so "para Avalith" is caught by design (subjectRules.ts). Leaving it out hid one of two live incidents.
//   out: wrong_shape - it IS the format; a row written before the format breaks it by construction.
//   out: wrong_company - needs a parsed company segment, which a broken shape does not have.
//   out: topic_too_long - needs a parsed topic, and exists only because of the header.
const CONTENT_KINDS: ReadonlySet<SubjectViolation["kind"]> = new Set(["banned_phrase", "banned_word_pair", "too_long", "names_avalith", "avalith_outside_header", "company_headline", "names_sender", "asks_a_question"]);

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
    // "In the header format" means what the validator's branch choice means: a company name on file AND the prefix. A row with no
    // company name is judged by the headerless branch whatever it starts with, so it stays out of this rate.
    if (r.companyName === null || !r.subject.startsWith(SUBJECT_HEADER_PREFIX)) continue;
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

/** The printed form of a summary, shared by both measure scripts so a figure can never be reported two different ways. */
export function formatSummaryLines(sum: SubjectSummary, heading: string): string[] {
  const rate = sum.headerFormatRate === null ? "n/a (no row is in the format yet)" : `${Math.round(sum.headerFormatRate * 1000) / 10}%`;
  const lines = [
    `${heading}: ${sum.population} step-1 subjects (${sum.withoutCompanyName} with no company name, judged by the headerless branch)`,
    `  in the header format "Avalith <-> Company: topic": ${sum.inHeaderFormat}`,
    "    a subject generated before the format is deployed cannot satisfy it and reports wrong_shape:prefix by construction.",
    `    rule-breaking rate over the header-format rows: ${sum.headerFormatBreaking} of ${sum.inHeaderFormat} = ${rate}`,
  ];
  for (const [kind, n] of [...sum.headerFormat.entries()].sort((a, b) => b[1] - a[1])) lines.push(`    ${String(n).padStart(4)}  ${kind}`);
  lines.push("  content violations across ALL rows (rules that applied before the format):");
  for (const [kind, n] of [...sum.content.entries()].sort((a, b) => b[1] - a[1])) lines.push(`    ${String(n).padStart(4)}  ${kind}`);
  return lines;
}
