/**
 * The measurement scripts (scripts/measure/subject-rule-*.ts) must judge a header subject as a header subject. They used to
 * call validateSubject(subject) with no company name, i.e. the HEADERLESS branch, where every correctly formatted subject
 * reports names_avalith. Rows here are built through the real producer (toSubjectRow), never by hand.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeRow, toSubjectRow } from "../../scripts/measure/subject-rule-judge";
import { buildSubjectHeader, subjectHeaderCeiling, validateSubject } from "@/lib/outreach/subjectRules";

const raw = (over: Partial<Parameters<typeof toSubjectRow>[0]> = {}) => ({
  subject: `${buildSubjectHeader("Affirm")}Backend en Card`,
  generated_at: "2026-12-04T10:00:00.000Z",
  posting_name: null,
  person_company: "Affirm",
  ...over,
});

// Mutation: dropping the company name when judging a row (the old call), which flags every correct header subject.
test("a correctly formatted header subject is judged as a header subject and reports no violation", () => {
  const row = toSubjectRow(raw());
  assert.deepEqual(judgeRow(row), []);
  assert.deepEqual(validateSubject(row.subject).map((v) => v.kind), ["names_avalith"], "precondition: the old headerless call does flag it");
});

// Mutation: swapping the precedence so the contact's company wins over the posting company the prompt wrote.
test("the posting display name wins over the contact's company, as in the prompt", () => {
  assert.equal(toSubjectRow(raw({ posting_name: " Affirm Inc ", person_company: "Other Co" })).companyName, "Affirm Inc");
  assert.equal(toSubjectRow(raw({ posting_name: null, person_company: "Affirm" })).companyName, "Affirm");
  assert.equal(toSubjectRow(raw({ posting_name: "   ", person_company: "Affirm" })).companyName, "Affirm");
});

// Mutation: judging a row with no company by the header branch, which would call every such subject wrong_shape.
test("a row with no company name at all is judged by the headerless branch", () => {
  const row = toSubjectRow(raw({ subject: "Perfiles Staff en pagos, fraude e identidad", posting_name: null, person_company: null }));
  assert.equal(row.companyName, null);
  assert.deepEqual(judgeRow(row), []);
  assert.deepEqual(judgeRow(toSubjectRow(raw({ posting_name: null, person_company: "  " }))).map((v) => v.kind), ["names_avalith"], "a blank name is no name: a header subject there is the invented-company defect");
});

// Mutation: leaving the timestamp as the string postgres-js returns, so `<` against a Date compares nonsense.
test("generated_at comes back as a Date whether the driver gave a string or a Date", () => {
  assert.ok(toSubjectRow(raw()).generatedAt instanceof Date);
  assert.equal(toSubjectRow(raw({ generated_at: new Date("2026-12-04T10:00:00.000Z") })).generatedAt.toISOString(), "2026-12-04T10:00:00.000Z");
});

// Mutation: a wrong company in the header going unnoticed once the company name is carried.
test("a header naming another company than the one on the row is still caught", () => {
  assert.deepEqual(judgeRow(toSubjectRow(raw({ subject: `${buildSubjectHeader("Otra Cosa")}Backend en Card` }))).map((v) => v.kind), ["wrong_company"]);
});

// The headline of the violations script must not read a not-yet-deployed format as a catastrophe. Rows are built through the
// real producer (toSubjectRow) and the real header builder.
import { summarizeSubjectRows } from "../../scripts/measure/subject-rule-judge";

const rowOf = (subject: string, over: Partial<Parameters<typeof toSubjectRow>[0]> = {}) => toSubjectRow(raw({ subject, ...over }));

// Mutation: counting a pre-format subject's wrong_shape:prefix as a rule break in the rate, so the rate reads 100% before deploy.
test("while no subject carries the header, the header-format rate is not applicable and the shape failure is not a content violation", () => {
  const s = summarizeSubjectRows([rowOf("Backend senior para tu equipo"), rowOf("Capacidad senior para tu equipo")]);
  assert.equal(s.population, 2);
  assert.equal(s.inHeaderFormat, 0);
  assert.equal(s.headerFormatBreaking, 0);
  assert.equal(s.headerFormatRate, null);
  assert.equal(s.content.get("banned_phrase:capacidad senior"), 1);
  assert.ok(![...s.content.keys()].some((k) => k.startsWith("wrong_shape")), "a shape failure is not a content violation");
});

// Mutation: computing the rate over every row instead of the rows that are in the format.
test("the header-format rate is computed over the header-format rows only", () => {
  const good = rowOf(`${buildSubjectHeader("Affirm")}Backend en Card`);
  const bad = rowOf(`${buildSubjectHeader("Affirm")}Squads nearshore`);
  const s = summarizeSubjectRows([good, bad, rowOf("Capacidad senior para tu equipo")]);
  assert.equal(s.inHeaderFormat, 2);
  assert.equal(s.headerFormatBreaking, 1);
  assert.equal(s.headerFormatRate, 0.5);
});

// Mutation: a printed half that reports one share-breaking-the-rule figure over every row again, which reads 100% before the
// format is deployed. Both scripts print through formatSummaryLines.
import { formatSummaryLines } from "../../scripts/measure/subject-rule-judge";
test("a half with no header-format row prints the rate as not applicable and still prints its content violations", () => {
  const text = formatSummaryLines(summarizeSubjectRows([rowOf("Capacidad senior para tu equipo")]), "BEFORE").join("\n");
  assert.match(text, /in the header format "Avalith <-> Company: topic": 0/);
  assert.match(text, /= n\/a \(no row is in the format yet\)/);
  assert.match(text, /1 {2}banned_phrase:capacidad senior/);
  assert.doesNotMatch(text, /100%|= 0%/);
});

// The incident behind four sent emails: a subject ending "para Avalith". On a row WITH a company name and a broken shape the
// validator reports it as avalith_outside_header (the whole line is "after the header"), which an earlier bucket counted nowhere.
// Mutation: dropping avalith_outside_header from the content kinds.
test("a company row with no header and a subject ending 'para Avalith' lands in the content bucket", () => {
  const s = summarizeSubjectRows([rowOf("Backend en Card para Avalith")]);
  assert.equal(s.content.get("avalith_outside_header"), 1);
});

// Mutation: dropping company_headline from the content kinds; the no-headline rule predates the header and reads the whole line.
test("a company row with no header whose line is a headline about the company lands in the content bucket", () => {
  assert.equal(summarizeSubjectRows([rowOf("Affirm abre backend")]).content.get("company_headline"), 1);
});

// Mutation: "in the header format" decided by the prefix alone, which counts a row the validator judged by the OTHER branch.
test("a company-less row that starts with the header is not header-format, and its names_avalith is a content violation", () => {
  const s = summarizeSubjectRows([rowOf(`${buildSubjectHeader("Affirm")}Backend en Card`, { person_company: null })]);
  assert.equal(s.inHeaderFormat, 0);
  assert.equal(s.headerFormatRate, null);
  assert.equal(s.content.get("names_avalith"), 1);
  assert.equal(s.withoutCompanyName, 1);
});

// Mutation: counting content only for rows outside the format.
test("a header-format row with a banned phrase also appears in the content bucket", () => {
  const s = summarizeSubjectRows([rowOf(`${buildSubjectHeader("Affirm")}Squads nearshore`)]);
  assert.equal(s.inHeaderFormat, 1);
  assert.equal(s.content.get("banned_phrase:squads"), 1);
  assert.equal(s.content.get("banned_phrase:nearshore"), 1);
});

// Mutation: counting violations instead of rows in the numerator.
test("a header-format row with several violations counts once in the breaking total", () => {
  const s = summarizeSubjectRows([rowOf(`${buildSubjectHeader("Affirm")}Squads nearshore?`)]);
  assert.ok(s.headerFormat.size >= 3);
  assert.equal(s.headerFormatBreaking, 1);
  assert.equal(s.headerFormatRate, 1);
});

// Mutation: one "too_long" label over three different thresholds, a count nobody can act on.
test("too_long is labelled with the threshold it was measured against", () => {
  const headerless = rowOf("a".repeat(61), { person_company: null });
  const withCompany = rowOf("a".repeat(subjectHeaderCeiling("Affirm") + 1));
  const s = summarizeSubjectRows([headerless, withCompany]);
  assert.equal(s.content.get("too_long:max60"), 1);
  assert.equal(s.content.get(`too_long:max${subjectHeaderCeiling("Affirm")}`), 1);
  assert.equal(s.content.has("too_long"), false);
});
