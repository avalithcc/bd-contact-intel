/**
 * closingRule.ts: the repair that guarantees every generated email body ends with a nudge and a greeting. Each test
 * names the mutation it catches.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { MESSAGE_LANGUAGES, type MessageLanguage } from "@/lib/outreach/messageLanguage";
import { runGenerateOutreachMessage } from "@/lib/outreach/generateMessage";
import { CLOSING_LINES, GENDERED_CLOSING_PATTERNS, bodyHasClosing, closingTextFor, repairClosing } from "@/lib/outreach/closingRule";

const ASK: Record<MessageLanguage, string> = {
  es: "Hola Ana,\n\nTenemos un equipo dedicado.\n\n¿Tendrías 15 minutos la semana próxima?",
  en: "Hi Ana,\n\nWe have a dedicated team.\n\nWould a 15-minute call next week make sense?",
  pt: "Olá Ana,\n\nTemos uma equipe dedicada.\n\nTeria 15 minutos na próxima semana?",
};

for (const language of MESSAGE_LANGUAGES) {
  const { nudge, salutation } = CLOSING_LINES[language];

  // Mutation: repairClosing returning its input unchanged.
  test(`${language}: a body ending on the ask gets the nudge, a blank line and the greeting appended`, () => {
    assert.equal(repairClosing(ASK[language], language), `${ASK[language]}\n\n${nudge}\n\n${salutation}`);
  });

  // Mutation: appending without trimming, which would stack blank lines.
  test(`${language}: trailing whitespace is trimmed so exactly one blank line precedes the closing`, () => {
    assert.equal(repairClosing(`${ASK[language]}\n\n\n  `, language), `${ASK[language]}\n\n${nudge}\n\n${salutation}`);
  });

  // Mutation: appending even when the closing is already there (a second closing under ours).
  test(`${language}: a body that already ends with the exact closing is returned unchanged`, () => {
    const body = `${ASK[language]}\n\n${closingTextFor(language)}`;
    assert.equal(repairClosing(body, language), body);
  });

  // Mutation: idempotence lost, e.g. checking only the last line when a name line follows.
  test(`${language}: repairing twice gives the same result as repairing once`, () => {
    const once = repairClosing(ASK[language], language);
    assert.equal(repairClosing(once, language), once);
  });

  // Mutation: the greeting search ignoring lines above a trailing name line (omitSignOff=false path).
  test(`${language}: a closing followed by the sender's name line still counts as present`, () => {
    const body = `${ASK[language]}\n\n${closingTextFor(language)}\n\nCristian Civita, COO`;
    assert.equal(bodyHasClosing(body, language), true);
    assert.equal(repairClosing(body, language), body);
  });

  // Mutation: the repair reading its input in place (the planner-purity rule).
  test(`${language}: calling the repair twice with the same input returns the same output`, () => {
    const input = ASK[language];
    assert.equal(repairClosing(input, language), repairClosing(input, language));
    assert.equal(input, ASK[language]);
  });
}

for (const [variant, language] of [
  ["Saludos cordiales,", "es"],
  ["Un saludo,", "es"],
  ["Best regards", "en"],
  ["Kind regards,", "en"],
  ["Atenciosamente", "pt"],
] as const) {
  // Mutation: only the exact CLOSING_LINES string being recognised, which would append a second greeting under the model's own.
  test(`a model-written "${variant}" counts as a closing, so nothing is appended`, () => {
    const body = `${ASK[language]}\n\n${variant}`;
    assert.equal(bodyHasClosing(body, language), true);
    assert.equal(repairClosing(body, language), body);
  });
}

// Mutation: matching "saludos" anywhere in the text instead of as a whole greeting line.
test("a sentence that merely mentions saludos in prose does not count as a closing", () => {
  assert.equal(bodyHasClosing("Te envío saludos de parte de Marcos. ¿Tendrías 15 minutos?", "es"), false);
});

// Mutation: dropping GENDERED_CLOSING_PATTERNS from the repair.
for (const gendered of ["Quedo atento a tu respuesta.", "Quedo atenta a tu respuesta.", "Quedo atento/a a tu respuesta.", "quedo atento a tu respuesta"]) {
  test(`the gendered closing "${gendered}" is rewritten to the neutral nudge`, () => {
    const out = repairClosing(`${ASK.es}\n\n${gendered}\n\nSaludos,`, "es");
    assert.equal(out, `${ASK.es}\n\n${CLOSING_LINES.es.nudge}\n\nSaludos,`);
    assert.ok(!/atent[oa]/i.test(out));
  });
}

// Mutation: normalising but then also appending a full block, doubling the nudge.
test("a gendered nudge with no greeting becomes the neutral nudge plus only the greeting", () => {
  const out = repairClosing(`${ASK.es}\n\nQuedo atento a tu respuesta.`, "es");
  assert.equal(out, `${ASK.es}\n\n${CLOSING_LINES.es.nudge}\n\n${CLOSING_LINES.es.salutation}`);
});

test("the gendered pattern list is non-empty and every pattern is global, so the repair reaches every occurrence", () => {
  assert.ok(GENDERED_CLOSING_PATTERNS.length > 0);
  for (const p of GENDERED_CLOSING_PATTERNS) assert.ok(p.global, String(p));
});

// Mutation: changing the Spanish nudge back to the gendered "atento". The wording is the whole decision (bd has no gender column).
test("the Spanish nudge carries no gendered word", () => {
  assert.doesNotMatch(CLOSING_LINES.es.nudge, /atent[oa]/i);
  assert.equal(CLOSING_LINES.es.nudge, "Quedo a la espera de tu respuesta.");
});

// Mutation: adding a voseo branch to the Spanish closing. "tu respuesta" is identical in tuteo and voseo, so there is
// one string for both and the module reads no register.
//
// Asserted BEHAVIOURALLY, on a voseo body and a tuteo body, not on `repairClosing.length`. The arity was the pin until
// 2026-12-15, when a third argument (`signOff`, which is not a register) broke it and proved nothing had regressed:
// a count cannot say WHICH parameter appeared. Keep the question, not the number.
test("the Spanish closing is the same string in a voseo body and a tuteo body", () => {
  const voseo = "Hola Ana,\n\n¿Tenés 15 minutos la semana próxima?";
  const tuteo = "Hola Ana,\n\n¿Tendrías 15 minutos la semana próxima?";
  assert.equal(repairClosing(voseo, "es").slice(voseo.length), repairClosing(tuteo, "es").slice(tuteo.length));
  assert.doesNotMatch(CLOSING_LINES.es.nudge, /(?:tenés|querés|podés|vos)\b/i);
  // And no exported entry point takes a SpanishRegister: closingTextFor's only argument is the language.
  assert.equal(closingTextFor.length, 1);
});

test("the closing blocks are exactly the three the owner chose", () => {
  assert.equal(closingTextFor("es"), "Quedo a la espera de tu respuesta.\n\nSaludos,");
  assert.equal(closingTextFor("en"), "Looking forward to hearing from you.\n\nBest regards,");
  assert.equal(closingTextFor("pt"), "Fico no aguardo da sua resposta.\n\nAtenciosamente,");
});

// ---- The generation exit applies the repair (email only) ----

type Input = Parameters<typeof runGenerateOutreachMessage>[0];
const baseInput = {
  contact: { firstName: "Ana", lastName: "Lee", jobTitle: "VP Engineering", roleGroup: null, industry: null, companyName: "Affirm" },
  company: null,
  history: [],
  senderName: "Cristian Civita",
} as const;
const fake = (text: string) => (async () => ({ text, finishReason: "stop" })) as unknown as Parameters<typeof runGenerateOutreachMessage>[2];
const email = (language: MessageLanguage, body: string) => JSON.stringify({ subject: "Avalith <-> Affirm: Backend en Card y Fraud", body });

test("an email body the model wrote without a closing comes out of generation with the closing appended", async () => {
  const input = { ...baseInput, language: "es", channel: "email" } as unknown as Input;
  const r = await runGenerateOutreachMessage(input, 0, fake(email("es", "Hola Ana,\n\n¿Tendrías 15 minutos?")));
  assert.equal(r.ok && r.body, `Hola Ana,\n\n¿Tendrías 15 minutos?\n\n${closingTextFor("es")}`);
});

test("an email body with the model's gendered closing comes out of generation with the neutral one", async () => {
  const input = { ...baseInput, language: "es", channel: "email" } as unknown as Input;
  const r = await runGenerateOutreachMessage(input, 0, fake(email("es", "Hola Ana,\n\n¿Tendrías 15 minutos?\n\nQuedo atento a tu respuesta.\n\nSaludos,")));
  assert.equal(r.ok && r.body, `Hola Ana,\n\n¿Tendrías 15 minutos?\n\n${closingTextFor("es")}`);
});

// Mutation: running the closing repair on the LinkedIn exit too.
test("a LinkedIn DM comes out of generation without any closing", async () => {
  const input = { ...baseInput, language: "es", channel: "linkedin" } as unknown as Input;
  const r = await runGenerateOutreachMessage(input, 0, fake("Hola Ana, ¿tendrías 15 minutos?"));
  assert.equal(r.ok && r.message, "Hola Ana, ¿tendrías 15 minutos?");
});

// A BD with NO signature on file gets rule 11's other branch: the closing and THEN the sender's name. When the model
// writes the name but forgets the closing, the closing belongs ABOVE that line. Appending it blindly put the greeting
// under the signature, which is backwards. Latent on 2026-12-15 (all 4 BDs have a signature) and live the day one
// clears theirs.
// Mutation: dropping the signOff argument, or appending the closing after the name line.
test("the closing goes ABOVE a sign-off line the model wrote, never below it", () => {
  const signOff = "Cristian Civita, COO de Avalith";
  const body = `Hola Ana,\n\n¿Tendrías 15 minutos la semana próxima?\n\n${signOff}`;
  assert.equal(repairClosing(body, "es", signOff), `Hola Ana,\n\n¿Tendrías 15 minutos la semana próxima?\n\n${closingTextFor("es")}\n\n${signOff}`);
});

// Mutation: matching the last line loosely (`endsWith`, `includes`, a name-shaped regex) instead of comparing it to the
// exact string the prompt handed the model. A loose match CUTS a real sentence in half and files the remainder under the
// greeting. The second case is the one that bites: `endsWith` alone passed the first case and the whole suite.
test("a last line that merely resembles or merely ends with the sign-off is not treated as it", () => {
  const signOff = "Cristian Civita, COO de Avalith";
  const unrelated = "Hola Ana,\n\n¿Tendrías 15 minutos?\n\nGracias por el tiempo de tu equipo";
  assert.equal(repairClosing(unrelated, "es", signOff), `${unrelated}\n\n${closingTextFor("es")}`);
  // A SENTENCE that happens to end with the sign-off is prose, not a sign-off line.
  const embedded = `Hola Ana,\n\n¿Tendrías 15 minutos?\n\nCualquier cosa me escribís a mí, ${signOff}`;
  assert.equal(repairClosing(embedded, "es", signOff), `${embedded}\n\n${closingTextFor("es")}`);
});

// Mutation: inserting above the name even when the body already closes correctly.
test("a body that already closes above its sign-off is left untouched", () => {
  const signOff = "Cristian Civita, COO de Avalith";
  const body = `Hola Ana,\n\n¿Tendrías 15 minutos?\n\n${closingTextFor("es")}\n\n${signOff}`;
  assert.equal(repairClosing(body, "es", signOff), body);
});

test("generation puts the closing above the sender's name when the model wrote the name alone", async () => {
  const input = { ...baseInput, language: "es", channel: "email" } as unknown as Input;
  const r = await runGenerateOutreachMessage(input, 0, fake(email("es", "Hola Ana,\n\n¿Tendrías 15 minutos?\n\nCristian Civita")));
  assert.equal(r.ok && r.body, `Hola Ana,\n\n¿Tendrías 15 minutos?\n\n${closingTextFor("es")}\n\nCristian Civita`);
});
