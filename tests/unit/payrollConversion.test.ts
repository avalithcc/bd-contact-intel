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

test("the offer's own wording never trips its own checker: the fact and the instruction state no period", () => {
  // Behaviour, not a pinned sentence: whatever the wording becomes, it must not contain a period near a payroll cue, or
  // the model would be handed an example of exactly what the check refuses.
  assert.deepEqual(timeframeClaimsInBody(`${PAYROLL_CONVERSION_FACT} ${PAYROLL_CONVERSION_INSTRUCTION}`), []);
});

test("the instruction forbids stating or inventing a period but does not promise a check on 'imply'", () => {
  assert.ok(/never state/i.test(PAYROLL_CONVERSION_INSTRUCTION) && /timeframe/i.test(PAYROLL_CONVERSION_INSTRUCTION));
  assert.ok(!/\bimply\b/i.test(PAYROLL_CONVERSION_INSTRUCTION), "no guard can check an implication, so the instruction must not promise one");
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
  ["es range", "Entre 3 y 6 meses después, pasan a tu nómina."],
  ["es hyphen range", "Tras 3-6 meses, pasan a tu nómina."],
  ["es thirteen", "A los trece meses pasan a tu nómina."],
  ["es singular word", "Después de un mes pasan a tu nómina."],
  ["es a year", "Después de un año pasan a tu nómina."],
  ["es half a year", "Después de medio año pasan a tu nómina."],
  ["es days", "Luego de 90 días pasan a tu nómina."],
  ["es weeks", "A las 8 semanas pasan a tu nómina."],
  ["es completed adjective after unit", "Tras seis meses completos pasan a tu nómina."],
  ["es ordinal month", "Al sexto mes pasan a tu nómina."],
  ["es month number", "Desde el mes 6 pasan a tu nómina."],
  ["es figure in parentheses", "Dentro de seis (6) meses pasan a tu nómina."],
  ["es quarters", "Tras 2 trimestres pasan a tu nómina."],
  ["es plantilla cue", "A los 6 meses pasan a tu plantilla."],
  ["en digits after", "After 6 months they join your payroll."],
  ["en digits in", "In 3 months they can move onto your payroll."],
  ["en spelled", "After three months they join your payroll."],
  ["en hyphenated modifier", "A 6-month path to your payroll."],
  ["en non-breaking hyphen", "A 6\u2011month path to your payroll."],
  ["en en-dash", "A 6\u2013month path to your payroll."],
  ["en twelve", "Within twelve months they are on your payroll."],
  ["en a year", "After a year they join your payroll."],
  ["en two years", "After two years they join your payroll."],
  ["en days", "After 90 days they join your payroll."],
  ["en full months", "After 6 full months they join your payroll."],
  ["en calendar months", "After 6 calendar months they join your payroll."],
  ["en plus sign", "After 6+ months they join your payroll."],
  ["en abbreviation", "After 6 mo they join your payroll."],
  ["en sixty", "After sixty months they join your payroll."],
  ["en half a year", "After half a year they join your payroll."],
  ["en singular word", "After one month they join your payroll."],
  ["en ordinal", "In the 6th month they move onto your payroll."],
  ["en convert cue", "After 6 months they convert to your team at no fee."],
  ["pt digits", "Depois de 6 meses passam para a sua folha de pagamento."],
  ["pt accented", "Após três meses passam para a folha de pagamento."],
  ["pt singular unit", "Em 1 mês já estão na sua folha de pagamento."],
  ["pt a year", "Em um ano passam para a folha de pagamento."],
  ["window edge: a period 35 characters before the cue", "A los 6 meses de trabajo conjunto ya pasan a tu nómina."],
];
for (const [label, text] of POSITIVES) {
  test(`timeframeClaimsInBody flags a stated period near a payroll cue: ${label}`, () => {
    assert.ok(timeframeClaimsInBody(text).length > 0, text);
  });
}

const NEGATIVES: Array<[string, string]> = [
  ["closing ask, es", "¿Tendrías 15 minutos la semana próxima para conversar sobre cómo pasan a tu nómina?"],
  ["closing ask, en", "Would a 15-minute call next week make sense to cover how they join your payroll? Maybe 15 minutes."],
  ["developer count", "Somos más de 2.000+ desarrolladores pre-validados y pasan a tu nómina."],
  ["founding year", "Desarrollamos software desde 2011 y después de unos meses pasan a tu nómina."],
  ["team size", "Trabajamos con equipos de 5 personas, senior, que pasan a tu nómina."],
  ["open period, es", "Después de unos meses pasan a tu nómina; los detalles los vemos en la llamada."],
  ["open period, en", "After some months, or a few months in, they can join your payroll."],
  ["open period, pt", "Depois de alguns meses passam para a sua folha de pagamento."],
  ["vague within days, en", "Within days you have the team; after some months they can join your payroll."],
  ["vague en pocos dias, es", "En pocos días tenés el equipo y, más adelante, pasan a tu nómina."],
  ["placement speed with a figure, other sentence", "Con Avalith, en 5 días tenés el equipo armado. Después de algunos meses pasan a tu nómina sin cargo."],
  ["one day is the vague idiom", "Algún día pasan a tu nómina, y one day they join your payroll."],
  ["ad-derived contract in a hook, no cue in the sentence", "Vi que el contrato es de 12 meses. Después de unos meses pasan a tu nómina."],
  ["ad-derived hyphenated contract, no cue in the sentence", "The 6-month contract suggests a rush. After some months they can join your payroll."],
  ["ad-derived trial, no cue anywhere", "Mencionan 2 meses de prueba y un equipo en crecimiento."],
  ["period more than 40 characters from the cue, same sentence", "El contrato es de 12 meses, y como parte de lo que hacemos con perfiles senior de backend y datos, a veces pasan a tu nómina."],
  ["month unit present but no number before it", "El plan se factura por mes y suma 5 desarrolladores a tu nómina."],
  ["digit glued to a letter", "Usamos la etiqueta x12 meses en la nómina."],
  ["decimal thousands before a unit", "Pasan a tu nómina; son 2.000 dias de experiencia acumulada."],
  ["a month without a payroll cue", "Hace 6 meses publicaron la vacante; después de unos meses lo vemos en la llamada."],
];
for (const [label, text] of NEGATIVES) {
  test(`timeframeClaimsInBody lets through: ${label}`, () => {
    assert.deepEqual(timeframeClaimsInBody(text), [], text);
  });
}

test("timeframeClaimsInBody returns the offending fragment so the retry can quote it", () => {
  assert.deepEqual(timeframeClaimsInBody("A los TRES meses pasan a tu nómina; luego, in 6 months they join your payroll."), ["tres meses", "6 months"]);
});

test("timeframeClaimsInBody gives the same answer when called twice with the same input", () => {
  // The pattern is global and stateful (lastIndex): a shared instance reused across calls would skip the second match.
  const text = "Después de 6 meses pasan a tu nómina.";
  assert.deepEqual(timeframeClaimsInBody(text), timeframeClaimsInBody(text));
  assert.equal(timeframeClaimsInBody(text).length, 1);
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
  assert.deepEqual(r, { ok: false, errorKey: "timeframeStated", timeframes: ["seis meses"] });
});

test("with the flag on, a period in the SUBJECT is refused too, since no subject rule precludes it", async () => {
  const r = await runGenerateOutreachMessage(input, 0, fake([reply("Hola, después de unos meses pasan a tu nómina.", "Avalith <-> Affirm: Planilla en 6 meses")]));
  assert.deepEqual(r, { ok: false, errorKey: "timeframeStated", timeframes: ["6 meses"] });
});

test("with the flag on, the check is language-independent: an English body is refused as well", async () => {
  const r = await runGenerateOutreachMessage({ ...input, language: "en" } as typeof input, 0, fake([reply("Hi, after 6 months they join your payroll.")]));
  assert.deepEqual(r, { ok: false, errorKey: "timeframeStated", timeframes: ["6 months"] });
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

test("with the flag on, an ad-derived contract length in the hook is NOT refused and costs no retry", async () => {
  const calls: Call[] = [];
  const r = await runGenerateOutreachMessage(input, 0, fake([reply("Hola, vi que el contrato es de 12 meses. Después de unos meses pasan a tu nómina. ¿Tendrías 15 minutos?")], calls));
  assert.equal(r.ok, true);
  assert.equal(calls.length, 1);
});

// ---- the LinkedIn path --------------------------------------------------------------------------------------------

const dm = { ...CASES["linkedin-es-cold"], mayOfferPayrollConversion: true } as Parameters<typeof runGenerateOutreachMessage>[0];

test("a LinkedIn DM that states a period for the payroll move is refused with the flag on, never returned ok", async () => {
  const calls: Call[] = [];
  const r = await runGenerateOutreachMessage(dm, 0, fake(["Hola Ana, a los 6 meses pasan a tu nómina. ¿Hablamos?"], calls));
  assert.deepEqual(r, { ok: false, errorKey: "timeframeStated", timeframes: ["6 meses"] });
  assert.equal(calls.length, 1, "the DM path has no retry loop: refusal is immediate and costs no second paid call");
});

test("a LinkedIn DM that keeps the period open is returned with the flag on", async () => {
  const r = await runGenerateOutreachMessage(dm, 0, fake(["Hola Ana, después de unos meses pasan a tu nómina, sin cargo. ¿Hablamos?"]));
  assert.equal(r.ok, true);
});

test("a LinkedIn DM citing an ad-derived duration away from the offer is returned with the flag on", async () => {
  const r = await runGenerateOutreachMessage(dm, 0, fake(["Hola Ana, vi que el contrato es de 12 meses. Después de unos meses pasan a tu nómina."]));
  assert.equal(r.ok, true);
});

test("with the flag off, a LinkedIn DM stating a period is not checked", async () => {
  const r = await runGenerateOutreachMessage({ ...dm, mayOfferPayrollConversion: false } as typeof dm, 0, fake(["Hola Ana, a los 6 meses pasan a tu nómina."]));
  assert.equal(r.ok, true);
});
