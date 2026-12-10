/**
 * The measurement scripts (scripts/measure/subject-rule-*.ts) must judge a header subject as a header subject. They used to
 * call validateSubject(subject) with no company name, i.e. the HEADERLESS branch, where every correctly formatted subject
 * reports names_avalith. Rows here are built through the real producer (toSubjectRow), never by hand.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeRow, toSubjectRow } from "../../scripts/measure/subject-rule-judge";
import { buildSubjectHeader, validateSubject } from "@/lib/outreach/subjectRules";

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
