/**
 * The payroll-conversion offer: the prompt half (messagePrompt.ts) and the check half (payrollConversionRule.ts,
 * enforced in generateMessage.ts). The flag-off byte-identity itself is pinned by messagePromptCharacterization.test.ts
 * against the golden fixtures, which this slice does not touch; the tests here prove the flag changes ONLY what it
 * should.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildOutreachMessagePrompt } from "@/lib/outreach/messagePrompt";
import { PAYROLL_CONVERSION_FACT, PAYROLL_CONVERSION_INSTRUCTION, timeframeClaimsInBody } from "@/lib/outreach/payrollConversionRule";
import { runGenerateOutreachMessage } from "@/lib/outreach/generateMessage";
import { CASES } from "./fixtures/messagePromptCases";

for (const name of Object.keys(CASES)) {
  test(`"${name}": an explicit false flag renders the same system and prompt as no flag at all`, () => {
    const absent = buildOutreachMessagePrompt(CASES[name]);
    const off = buildOutreachMessagePrompt({ ...CASES[name], mayOfferPayrollConversion: false });
    assert.deepEqual(off, absent);
  });
}

test("the flag on renders the fact line inside the company facts and the offer inside rule 4", () => {
  const { system } = buildOutreachMessagePrompt({ ...CASES["email-es-cold"], mayOfferPayrollConversion: true });
  const facts = system.slice(system.indexOf("Avalith — company facts"));
  assert.ok(facts.includes(PAYROLL_CONVERSION_FACT), "the fact line must sit in the facts block");
  const rule4 = system.slice(system.indexOf("\n4. "), system.indexOf("\n5. "));
  assert.ok(rule4.includes(PAYROLL_CONVERSION_INSTRUCTION), "the offer instruction must sit in rule 4, after the concession");
  assert.ok(rule4.indexOf("CONCESSION") < rule4.indexOf(PAYROLL_CONVERSION_INSTRUCTION));
});

test("the flag on forbids naming any period, and says a number is wrong even when it sounds helpful", () => {
  const { system } = buildOutreachMessagePrompt({ ...CASES["email-es-cold"], mayOfferPayrollConversion: true });
  assert.match(system, /NEVER state, imply or invent a number of months or any concrete timeframe/);
  assert.match(system, /Naming a period is wrong even if it would sound more helpful/);
  assert.ok(!/\d+ months/.test(PAYROLL_CONVERSION_FACT + PAYROLL_CONVERSION_INSTRUCTION), "the wording itself names no number of months");
});

test("the flag on changes only the system prompt: the user prompt is byte-identical", () => {
  const on = buildOutreachMessagePrompt({ ...CASES["email-es-cold"], mayOfferPayrollConversion: true });
  assert.equal(on.prompt, buildOutreachMessagePrompt(CASES["email-es-cold"]).prompt);
});

test("a subject-only rewrite renders nothing for the offer, so the subject is never invited to carry it", () => {
  const base = { ...CASES["email-es-cold"], subjectOnly: { existingBody: "Hola, cuerpo ya escrito." } };
  assert.deepEqual(buildOutreachMessagePrompt({ ...base, mayOfferPayrollConversion: true }), buildOutreachMessagePrompt(base));
});

test("a LinkedIn DM with the flag on also carries the offer and the prohibition", () => {
  const { system } = buildOutreachMessagePrompt({ ...CASES["linkedin-es-cold"], mayOfferPayrollConversion: true });
  assert.ok(system.includes(PAYROLL_CONVERSION_FACT));
  assert.ok(system.includes(PAYROLL_CONVERSION_INSTRUCTION));
});

const POSITIVES: Array<[string, string]> = [
  ["es digits", "Después de 6 meses pasan a tu nómina."],
  ["es spelled", "A los tres meses la persona pasa a tu nómina."],
  ["es spelled, accented source", "Al cabo de seis meses se suman a tu planilla."],
  ["es range", "Entre 3 y 6 meses después, pasan a tu equipo."],
  ["es hyphen range", "Tras 3-6 meses, pasan a tu equipo."],
  ["en digits after", "After 6 months they join your payroll."],
  ["en digits in", "In 3 months they can move onto your payroll."],
  ["en spelled", "After three months they join your payroll."],
  ["en hyphenated modifier", "A 6-month path to your payroll."],
  ["en twelve", "Within twelve months they are yours."],
  ["pt digits", "Depois de 6 meses passam para a sua folha."],
  ["pt accented", "Após três meses passam para a folha de pagamento."],
  ["pt singular unit", "Em 1 mês já estão na sua folha."],
];
for (const [label, text] of POSITIVES) {
  test(`timeframeClaimsInBody flags a stated period: ${label}`, () => {
    assert.ok(timeframeClaimsInBody(text).length > 0, text);
  });
}

const NEGATIVES: Array<[string, string]> = [
  ["closing ask, es", "¿Tendrías 15 minutos la semana próxima para conversar?"],
  ["closing ask, en", "Would a 15-minute call next week make sense? Maybe 15 minutes."],
  ["developer count", "Somos más de 2.000+ desarrolladores pre-validados."],
  ["founding year", "Desarrollamos software desde 2011 en cuatro oficinas."],
  ["team size", "Trabajamos con equipos de 5 personas, senior."],
  ["open period, es", "Después de unos meses pasan a tu nómina; los detalles los vemos en la llamada."],
  ["open period, en", "After some months, or a few months in, they can join your payroll."],
  ["open period, pt", "Depois de alguns meses passam para a sua folha de pagamento."],
  ["monthly without figure", "Un cargo mensual, sin 5 desarrolladores extra."],
  ["digit glued to a letter", "Usamos el plan x12 meses solo como etiqueta."],
];
for (const [label, text] of NEGATIVES) {
  test(`timeframeClaimsInBody lets through: ${label}`, () => {
    // "x12 meses" must stay unmatched: the look-behind refuses a figure glued to a letter.
    assert.deepEqual(timeframeClaimsInBody(text), [], text);
  });
}

test("timeframeClaimsInBody returns the offending fragment so the retry can quote it", () => {
  assert.deepEqual(timeframeClaimsInBody("A los TRES meses; luego, in 6 months."), ["tres meses", "6 months"]);
});

// ---- enforcement in the generator ---------------------------------------------------------------------------------

const input = {
  ...CASES["email-es-cold"],
  mayOfferPayrollConversion: true,
} as Parameters<typeof runGenerateOutreachMessage>[0];
type Call = { prompt?: string };
const reply = (body: string, subject = "Avalith <-> Affirm: Backend en Card y Fraud") => JSON.stringify({ subject, body });
const WITH_PERIOD = reply("Hola, después de seis meses pasan a tu nómina. ¿Tendrías 15 minutos?");
const OPEN = reply("Hola, después de unos meses pasan a tu nómina. ¿Tendrías 15 minutos?");
function fake(responses: string[], calls: Call[] = []) {
  let i = 0;
  return (async (args: Call) => {
    calls.push(args);
    const text = responses[Math.min(i, responses.length - 1)]!;
    i += 1;
    return { text, finishReason: "stop" };
  }) as unknown as Parameters<typeof runGenerateOutreachMessage>[2];
}

test("with the flag on, a body that states a period is regenerated and the retry quotes the fragment", async () => {
  const calls: Call[] = [];
  const r = await runGenerateOutreachMessage(input, 0, fake([WITH_PERIOD, OPEN], calls));
  assert.equal(r.ok && r.body?.includes("unos meses"), true);
  assert.equal(calls.length, 2);
  assert.ok((calls[1]!.prompt ?? "").includes('"seis meses"'));
});

test("with the flag on, a body that keeps stating a period is refused, not returned", async () => {
  const r = await runGenerateOutreachMessage(input, 0, fake([WITH_PERIOD]));
  assert.deepEqual(r, { ok: false, errorKey: "timeframeStated" });
});

test("with the flag on, a period in the SUBJECT is refused too, since no subject rule precludes it", async () => {
  const r = await runGenerateOutreachMessage(input, 0, fake([reply("Hola, después de unos meses pasan a tu nómina.", "Avalith <-> Affirm: Planilla en 6 meses")]));
  assert.deepEqual(r, { ok: false, errorKey: "timeframeStated" });
});

test("with the flag on, the check is language-independent: an English body is refused as well", async () => {
  const r = await runGenerateOutreachMessage({ ...input, language: "en" } as typeof input, 0, fake([reply("Hi, after 6 months they join your payroll.")]));
  assert.deepEqual(r, { ok: false, errorKey: "timeframeStated" });
});

test("with the flag off, a stated period in the body is not checked and costs no retry", async () => {
  const calls: Call[] = [];
  const r = await runGenerateOutreachMessage({ ...input, mayOfferPayrollConversion: false } as typeof input, 0, fake([WITH_PERIOD], calls));
  assert.equal(r.ok, true);
  assert.equal(calls.length, 1);
});

test("an open-ended body with the flag on passes in one call", async () => {
  const calls: Call[] = [];
  const r = await runGenerateOutreachMessage(input, 0, fake([OPEN], calls));
  assert.equal(r.ok, true);
  assert.equal(calls.length, 1);
});
