/**
 * The payroll-conversion offer inside Sequences. It is a person's recorded decision on the MEMBER (offer_payroll_conversion,
 * with who and when), carried onto the step 1 draft at generation, and inherited by the step 2 reminder from THAT draft:
 * the release cron never decides it. NULL ("never decided") resolves to OFF everywhere.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildOutreachMessagePrompt } from "@/lib/outreach/messagePrompt";
import { PAYROLL_CONVERSION_INSTRUCTION } from "@/lib/outreach/payrollConversionRule";
import { buildSequenceDraftInput, type SequenceDraftInputArgs } from "@/lib/sequences/draftInput";
import { NO_PAYROLL_OFFER, payrollOfferFactsFromRow, resolvePayrollOffer, type PayrollOfferFacts } from "@/lib/sequences/payrollOffer";
import type { ComplianceAudience } from "@/lib/sequences/complianceAudience";

const ES: ComplianceAudience = { address: "mdp", language: "es" };
const AT = new Date("2026-12-10T15:00:00.000Z");
const ON = { enabled: true, byBdId: "bd-1", at: AT };
const OFF = { enabled: false, byBdId: null, at: null };

const facts = (member: PayrollOfferFacts["member"], step1Draft: PayrollOfferFacts["step1Draft"]): PayrollOfferFacts => ({ member, step1Draft });

const base: SequenceDraftInputArgs = {
  person: { firstName: "Ana", lastName: "Lee", jobTitle: "VP Engineering", roleGroup: null, industry: null, companyKey: "acme", company: "Acme Inc" },
  connection: null,
  signalBodies: [],
  company: null,
  senderName: "Cristian Civita",
  senderTitle: "COO",
};

test("step 1 follows the member's recorded decision, with who and when", () => {
  assert.deepEqual(resolvePayrollOffer("first", facts(ON, OFF)), ON);
});

test("NULL (never decided) and an explicit false both resolve to OFF, with no attribution", () => {
  assert.deepEqual(resolvePayrollOffer("first", NO_PAYROLL_OFFER), OFF);
  assert.deepEqual(resolvePayrollOffer("first", facts({ enabled: null, byBdId: null, at: null }, OFF)), OFF);
  assert.deepEqual(resolvePayrollOffer("first", facts({ enabled: false, byBdId: "bd-1", at: AT }, OFF)), OFF);
});

test("the reminder inherits from the step 1 DRAFT, not from the member's current choice", () => {
  assert.deepEqual(resolvePayrollOffer("reminder", facts(OFF, ON)), ON);
  // A member toggled on AFTER step 1 was written: the thread was not written with the offer, so the reminder is not either.
  assert.deepEqual(resolvePayrollOffer("reminder", facts(ON, OFF)), OFF);
  // A step 1 draft stored before the column existed carries no record at all.
  assert.deepEqual(resolvePayrollOffer("reminder", facts(ON, NO_PAYROLL_OFFER.step1Draft)), OFF);
});

test("the resolver never mutates its input and answers the same twice", () => {
  const input = Object.freeze(facts(Object.freeze({ ...ON }), Object.freeze({ ...ON })));
  const first = resolvePayrollOffer("reminder", input);
  assert.deepEqual(resolvePayrollOffer("reminder", input), first);
  assert.notEqual(first, input.step1Draft);
  first.byBdId = "tampered";
  assert.equal(input.step1Draft.byBdId, "bd-1");
});

test("a raw row maps through the one reader: booleans strict, timestamps as Date, absent columns as never decided", () => {
  const mapped = payrollOfferFactsFromRow({
    offer_payroll_conversion: true,
    offer_payroll_conversion_by_bd_id: "bd-1",
    offer_payroll_conversion_at: "2026-12-10 15:00:00+00",
    step1_offer_payroll_conversion: "true",
    step1_offer_payroll_conversion_by_bd_id: "bd-2",
    step1_offer_payroll_conversion_at: null,
  });
  assert.deepEqual(mapped.member, ON);
  assert.deepEqual(mapped.step1Draft, { enabled: null, byBdId: "bd-2", at: null });
  assert.deepEqual(payrollOfferFactsFromRow({}), NO_PAYROLL_OFFER);
});

test("the Sequence input builder turns the offer on only from stored facts, and the prompt carries it", () => {
  const on = buildSequenceDraftInput(base, ES, "first", {}, false, facts(ON, OFF))!;
  assert.equal(on.mayOfferPayrollConversion, true);
  assert.ok(buildOutreachMessagePrompt(on).system.includes(PAYROLL_CONVERSION_INSTRUCTION.split("\n")[0]));
  const off = buildSequenceDraftInput(base, ES)!;
  assert.equal(off.mayOfferPayrollConversion, false);
  assert.ok(!buildOutreachMessagePrompt(off).system.includes(PAYROLL_CONVERSION_INSTRUCTION.split("\n")[0]));
});

test("a reminder is built with the offer when step 1 had it, and without it when only the member does", () => {
  assert.equal(buildSequenceDraftInput(base, ES, "reminder", {}, false, facts(OFF, ON))!.mayOfferPayrollConversion, true);
  assert.equal(buildSequenceDraftInput(base, ES, "reminder", {}, false, facts(ON, OFF))!.mayOfferPayrollConversion, false);
});

test("a flag smuggled inside the args can never turn the offer on", () => {
  const smuggled = { ...base, mayOfferPayrollConversion: true } as SequenceDraftInputArgs;
  assert.equal(buildSequenceDraftInput(smuggled, ES)!.mayOfferPayrollConversion, false);
});

test("a contact with no audience still yields no input, whatever the offer says", () => {
  assert.equal(buildSequenceDraftInput(base, null, "first", {}, false, facts(ON, ON)), null);
});

const src = (p: string) => readFileSync(p, "utf8");

test("loadFacts selects both records and LEFT JOINs the step 1 draft they come from", () => {
  const q = src("src/lib/sequences/draftQueries.ts");
  const load = q.slice(q.indexOf("async function loadFacts"), q.indexOf("async function loadFacts") + 3000);
  assert.match(load, /sm\.offer_payroll_conversion\b/);
  assert.match(load, /s1\.offer_payroll_conversion\b/);
  assert.match(load, /left join sequence_draft s1 on s1\.sequence_member_id = sm\.id and s1\.step = \$\{STEP\}/, "without the join every s1 column is an unknown alias");
});

test("every memberDraftInput call site hands it the stored facts, and the parameter has no default", () => {
  const q = src("src/lib/sequences/draftQueries.ts");
  assert.match(q, /async function memberDraftInput\([^)]*payrollOffer: PayrollOfferFacts, register: RegisterFacts\)/, "required parameters, never defaulted");
  const calls = q.match(/await memberDraftInput\([^\n]*\)/g) ?? [];
  assert.equal(calls.length, 3, "the three call sites");
  for (const c of calls) assert.match(c, /, facts\.payrollOffer, facts\.register\)$/, c);
});

test("draftQueries reads the facts in one place and writes the record on insert AND regenerate", () => {
  const q = src("src/lib/sequences/draftQueries.ts");
  assert.equal((q.match(/payrollOfferFactsFromRow\(/g) ?? []).length, 1, "facts are read in one place");
  assert.equal((q.match(/payrollOfferRecord\(/g) ?? []).length, 1, "the record is built once");
  assert.equal((q.match(/\.\.\.offer\b/g) ?? []).length, 2, "and written on the insert values and on the conflict update");
});

test("the offer record is cleared with the draft it describes, never left stale on a regenerate", () => {
  const q = src("src/lib/sequences/draftQueries.ts");
  const update = q.slice(q.indexOf("onConflictDoUpdate"), q.indexOf("onConflictDoUpdate") + 700);
  assert.match(update, /\.\.\.offer\b/);
});
