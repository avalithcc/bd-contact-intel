/**
 * Owner decision: no informal voseo or slang in ANY outgoing prospect message, on any channel. These tests pin the
 * invariant across every (channel x language x purpose) prompt, not one string, so a new slang phrase fails too.
 *
 * SCOPE, since 2026-12-14: every test above the "VOSEO, SCOPED" divider renders with the DEFAULT register, which is
 * neutral, and that is what 25.058 of the 28.062 contacts get. They are no longer the whole story. The owner reversed
 * the ban for Argentine contacts that day - "para gente de ARG esta bien, para otros paises es mejor el neutral como
 * tenemos hoy" - so `register: "voseo"` renders a prompt that deliberately contains "vos" and would fail
 * VOSEO_OR_SLANG by design. What he had killed was ONE Argentine voice for every DM, which also reached Colombians and
 * Spaniards; what is scoped now is the 3.004 contacts whose OWN country field says Argentina.
 *
 * So read these names as "on the neutral path", not "ever". The voseo path has its own tests below, and the
 * SLANG half of the invariant still applies to BOTH registers: the register was reversed, the slang never was.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildOutreachMessagePrompt, type BuildOutreachMessagePromptInput } from "@/lib/outreach/messagePrompt";
import { wrongRegisterMarkersInBody } from "@/lib/outreach/spanishRegisterRule";

const BASE: BuildOutreachMessagePromptInput = {
  contact: { firstName: "Ana", lastName: "Gomez", position: "VP Engineering", roleGroup: "eng_leadership", isLeadership: true, connectedOn: "2024-01-01", companyName: "Affirm" },
  company: null,
  history: [],
  notes: [],
  senderName: "Cristian Civita",
  senderTitle: "COO de Avalith",
  language: "es",
  channel: "email",
};

const CHANNELS = ["email", "linkedin"] as const;
const LANGUAGES = ["es", "en", "pt"] as const;

// Two DISTINCT failure modes live here, so extend the right list: REJECTED pins regional vocabulary and informal register
// by PHRASE (match the phrase, never the bare word: "chicos" can be fine in another sense), and VOSEO_OR_SLANG below
// covers voseo conjugation and Argentine colloquialisms.
const REJECTED = [/te cierra/i, /te copa/i, /cómo va\?/i, /charlar/i, /rioplatense/i, /voseo/i, /equipos chicos/i, /bastante gente/i];
// The general rule: voseo conjugations and Argentine colloquialisms. Future-tense "-ás" (tendrás) is valid neutral Spanish, so it is not listed.
const VOSEO_OR_SLANG =
  /\b(vos|tenés|querés|podés|sabés|estás viendo|mirá|fijate|contame|decime|vení|dale|che|bárbaro|laburo|copa|charlemos|charlar|te cierra|cómo va)\b/i;

for (const channel of CHANNELS) {
  for (const language of LANGUAGES) {
    for (const purpose of channel === "email" ? (["first", "reminder"] as const) : (["first"] as const)) {
      test(`no voseo or slang in the ${channel}/${language}/${purpose} prompt`, () => {
        const { system } = buildOutreachMessagePrompt({ ...BASE, channel, language, purpose });
        for (const re of REJECTED) assert.doesNotMatch(system, re);
        assert.doesNotMatch(system, VOSEO_OR_SLANG);
      });
    }
  }
}

// The call length is a FACT the owner chose (15 minutes), not copy, so it must be the SAME number everywhere the prompt
// mentions one — rule and exemplar alike, in every language. This is the test that was missing on 2026-10-22: the
// exemplar was changed to 15 while the closing-ask RULE still said "~20 minutes", and 11 of 11 regenerated drafts asked
// for 20, because the model follows a rule and is told the exemplar is "tone example only, do not copy verbatim". The
// register test below could not catch it: it pins /20 minutos/, the SPANISH spelling, while the rules are written in
// English. So match the unit in BOTH languages, and report whatever wrong figure is found instead of guessing which one.
const DURATION = /(\d+)[\s-]?minut(?:e|o)s?/gi;

for (const channel of CHANNELS) {
  for (const language of LANGUAGES) {
    for (const purpose of channel === "email" ? (["first", "reminder"] as const) : (["first"] as const)) {
      test(`every call length the ${channel}/${language}/${purpose} prompt mentions is 15 minutes`, () => {
        const { system } = buildOutreachMessagePrompt({ ...BASE, channel, language, purpose });
        const wrong = [...system.matchAll(DURATION)].map((m) => m[1]).filter((n) => n !== "15");
        assert.deepEqual(wrong, [], `the prompt asks for ${wrong.join(", ")} minutes somewhere instead of 15`);
      });
    }
  }
}

// Owner's call, 2026-11-20, when told the audience is Argentina AND the rest of Latin America: the conditional, with
// its opening mark. "¿Tendrás...?" reads colloquial in Rioplatense and presumes the answer elsewhere in the region;
// the conditional is the polite default everywhere Spanish is written, and prospect-facing copy is neutral Spanish.
test("the Spanish email exemplar uses the owner-approved call to action verbatim", () => {
  const { system } = buildOutreachMessagePrompt({ ...BASE, channel: "email", language: "es" });
  assert.ok(system.includes("¿Tendrías 15 minutos la semana próxima para conversar y ver si podemos ayudarlos en alguna oportunidad?"));
  assert.doesNotMatch(system, /20 minutos/);
  // The exemplar teaches shape even over a contradicting rule, so it must not demonstrate the defect it is meant to avoid.
  assert.doesNotMatch(system, /Tendrás/);
});

/**
 * The prompt used to ORDER the omission ('Never use the opening marks "¿" or "¡"') while addSpanishOpeningMarks
 * repaired the output, so two steps cancelled each other and the first draft the repair missed would have shipped the
 * defect. The instruction is the thing under test: the repair being correct is not evidence that the prompt is.
 */
test("the Spanish prompt requires the opening marks on every channel, and never bans them", () => {
  for (const channel of ["email", "linkedin"] as const) {
    const { system } = buildOutreachMessagePrompt({ ...BASE, channel, language: "es" });
    assert.match(system, /Open every question with "¿" and every exclamation with "¡"/, channel);
    assert.doesNotMatch(system, /[Nn]ever use the opening marks/, channel);
  }
});

test("the Spanish LinkedIn prompt is neutral, introduces the sender by name and proposes 15 minutes", () => {
  const { system } = buildOutreachMessagePrompt({ ...BASE, channel: "linkedin", language: "es" });
  assert.match(system, /neutral, professional Spanish/);
  assert.match(system, /Soy Cristian Civita, COO de Avalith/);
  assert.match(system, /15 minutos/);
});

test("the prompt builder is pure: the same input twice gives the same output", () => {
  const input = { ...BASE, channel: "linkedin" as const };
  const snapshot = JSON.stringify(input);
  const a = buildOutreachMessagePrompt(input);
  const b = buildOutreachMessagePrompt(input);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(input), snapshot);
});

/**
 * Macarena generated her first sequence draft and it introduced her as Cristian. The rule text was never the problem:
 * the reference-style exemplar hardcoded "Cristian Civita, COO de Avalith" in its sign-off AND its opening clause, and
 * the comment above that exemplar says it out loud — "SHAPE is copied from the example even over a contradicting rule".
 * The sender's real identity was already computed one function away (`signOff`) and simply never reached the exemplar.
 *
 * Caught before it was sent: one draft, zero deliveries. Every BD's name must flow through, and no other BD's name may
 * appear anywhere in the prompt.
 */
for (const channel of ["email", "linkedin"] as const) {
  for (const language of ["es", "en"] as const) {
    test(`${channel}/${language}: the prompt carries the real sender and never another BD's name`, () => {
      const sender = { senderName: "Macarena Dávila", senderTitle: undefined };
      const { system } = buildOutreachMessagePrompt({ ...BASE, channel, language, ...sender });
      assert.ok(system.includes("Macarena Dávila"), "the sender's own name never reached the prompt");
      assert.doesNotMatch(system, /Cristian/, "another BD's name is in the prompt and the model will copy it");
    });
  }
}

test("a sender with a title is rendered with it, and one without a title gets no invented title", () => {
  const withTitle = buildOutreachMessagePrompt({ ...BASE, channel: "email", language: "es", senderName: "Cristian Civita", senderTitle: "COO de Avalith" }).system;
  assert.ok(withTitle.includes("Cristian Civita, COO de Avalith"));
  const without = buildOutreachMessagePrompt({ ...BASE, channel: "email", language: "es", senderName: "Macarena Dávila", senderTitle: undefined }).system;
  assert.doesNotMatch(without, /Macarena Dávila,\s*(COO|Chief)/, "a title was invented for a sender who has none on file");
});

/* ------------------------------------------------------------------ VOSEO, SCOPED (2026-12-14)
 * Everything above renders the DEFAULT register and pins the neutral path. These pin the other one: that asking for
 * voseo actually changes the two places it must - the instruction and the exemplar's closing ask - and changes nothing
 * anywhere else.
 *
 * The exemplar assertion is not decoration. This file's own subject is that the model copies the example OVER a
 * contradicting rule, so an instruction the example does not demonstrate is an instruction that loses. It also catches
 * a lost interpolation: an `sd` edit silently ate the `${ask}` out of both Spanish template literals while this was
 * being written, and `tsc` passed, because a template literal is not typechecked.
 */
const es = (over: Partial<BuildOutreachMessagePromptInput>) => buildOutreachMessagePrompt({ ...BASE, channel: "linkedin", language: "es", ...over }).system;

test("voseo renders its instruction; neutral and an absent field render none", () => {
  assert.match(es({ register: "voseo" }), /Argentine/);
  assert.doesNotMatch(es({ register: "neutral" }), /Argentine/);
  assert.doesNotMatch(es({}), /Argentine/);
});

test("the exemplar's closing ask carries the register, and the interpolation is not lost", () => {
  for (const register of ["neutral", "voseo"] as const) {
    for (const channel of CHANNELS) {
      const system = es({ register, channel });
      const all = [...system.matchAll(/15 minutos/g)].length;
      const withQuestion = [...system.matchAll(/¿(?:Tenés|Tendrías) 15 minutos/g)].length;
      assert.ok(all > 0, `${channel}/${register}: the closing ask is not in the prompt at all`);
      assert.equal(withQuestion, all, `${channel}/${register}: ${all - withQuestion} occurrence(s) of the ask lost their question word`);
    }
  }
  assert.match(es({ register: "voseo" }), /¿Tenés 15 minutos/);
  assert.doesNotMatch(es({ register: "voseo" }), /¿Tendrías 15 minutos/);
  assert.match(es({ register: "neutral" }), /¿Tendrías 15 minutos/);
});

test("the voseo exemplar does not contradict the register it is rendered for", () => {
  // The same discipline messagePromptExemplars.test.ts applies to the subject: an exemplar that breaks the rule
  // rendered beside it teaches the model to break it. Read from the real checker, not a second list.
  for (const channel of CHANNELS) {
    for (const register of ["neutral", "voseo"] as const) {
      const system = es({ register, channel });
      const exemplar = /Reference style[\s\S]*$/.exec(system)?.[0] ?? "";
      assert.ok(exemplar.length > 0, `${channel}/${register}: no exemplar found to check`);
      assert.deepEqual(wrongRegisterMarkersInBody(exemplar, register), [], `${channel}/${register}: the exemplar contradicts its own register`);
    }
  }
});

test("THE SLANG BAN SURVIVES THE REVERSAL: voseo is a register, not a licence", () => {
  // The owner's objection to the first Rioplatense voice was that it was "muy muy informal". The register was reversed
  // for Argentine contacts; the slang was not, and this is the test that keeps those two apart. Deliberately excludes
  // the voseo CONJUGATIONS, which are now legitimate, and keeps every colloquialism from VOSEO_OR_SLANG.
  const SLANG_ONLY = /\b(dale|che|bárbaro|laburo|copa|charlemos|charlar|te cierra|te copa|cómo va)\b/i;
  for (const channel of CHANNELS) {
    const system = es({ register: "voseo", channel });
    assert.doesNotMatch(system, SLANG_ONLY, `${channel}: the voseo prompt carries slang the owner rejected`);
    // And it must say so to the model, not merely omit it.
    assert.match(system, /no Rioplatense slang/, `${channel}: nothing tells the model to keep the register without the slang`);
  }
});

test("voseo does nothing outside Spanish, and nothing in a subject-only rewrite", () => {
  for (const language of ["en", "pt"] as const) {
    assert.equal(es({ register: "voseo", language }), es({ register: "neutral", language }), `${language}: the register leaked into a language with no voseo`);
  }
  // The subject is "Avalith <-> {company}: {topic}": a relationship header with no verb addressed to the reader.
  const subjectOnly = { subjectOnly: { existingBody: "Hola Mariano, ¿cómo andás? Si querés, te cuento." } };
  assert.equal(es({ ...subjectOnly, register: "voseo" }), es({ ...subjectOnly, register: "neutral" }));
});
