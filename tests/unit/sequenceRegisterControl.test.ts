/**
 * The register on the sequence card and in the draft pipeline (mockup registro-voseo.html, states 1-5). Each test names the mutation it
 * would catch. The pure pieces (spanishRegister.ts) are covered by spanishRegisterResolution.test.ts; this file covers the THREADING.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { es } from "@/lib/i18n/dictionaries/es";
import { buildMemberAudience } from "@/lib/sequences/audienceView";
import { memberRegister, registerClick, showsRegisterControl } from "@/lib/sequences/audienceCard";
import type { DetailMember } from "@/lib/sequences/detailQueries";
import { NO_REGISTER_FACTS, buildSequenceDraftInput, resolveDraftRegister, type RegisterFacts, type SequenceDraftInputArgs } from "@/lib/sequences/draftInput";
import type { ComplianceAudience } from "@/lib/sequences/complianceAudience";
import { buildOutreachMessagePrompt } from "@/lib/outreach/messagePrompt";
import { IDLE_LOCK, SEND } from "./sendContextFixture";

(globalThis as { React?: unknown }).React = React;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { MemberCard } = require("@/app/(app)/sequences/_components/MemberCard") as typeof import("@/app/(app)/sequences/_components/MemberCard");

const NOW = new Date("2026-12-14T15:00:00Z");
const facts = (over: { personCountry?: string | null; companyCountry?: string | null }) => ({ mobilePhone: null, phone: null, personCountry: null, companyCountry: null, postingMarkets: [], rosterCountries: [], ...over });
const member = (audience: Parameters<typeof buildMemberAudience>[0], over: Partial<DetailMember> = {}): DetailMember => ({
  memberId: "m1", personId: "00000000-0000-4000-8000-000000000001", state: "drafted", holdReason: null, firstName: "Mariano", lastName: "Loisotto", jobTitle: "EM", company: "Lemon Cash", companyKey: "lemon-cash",
  email: "p1@example.test", emailVerified: true, openIt: 0, florida: false, leadership: false, lastContactAt: null, repliedAt: null, sentAt: null, reminderDueAt: null, discardedAt: null, discardReason: null, discardedByBdId: null,
  draft: null, reminderDraft: null, languageChoice: null, preferredLanguage: null, companyCountry: audience.companyCountry ?? null,
  audience: buildMemberAudience(audience), ...over,
});
const card = (m: DetailMember, readOnly = false) =>
  renderToStaticMarkup(createElement(MemberCard, { member: m, now: NOW, labels: es.sequences, onAction: () => {}, ownView: true, readOnly, selection: { selected: false, onToggle: () => {} }, generation: IDLE_LOCK, send: SEND }));
const registerGroup = (html: string) => /<span class="segmented" role="group" aria-label="Registro[^"]*">.*?<\/span>/.exec(html)?.[0] ?? "";

test("state 1: an Argentine person gets the register segmented right after the language one, on voseo, with the reason sentence", () => {
  const html = card(member(facts({ personCountry: "Argentina" })));
  const group = registerGroup(html);
  assert.match(group, /aria-label="Registro: Mariano Loisotto"/);
  assert.ok(group.indexOf("neutro") < group.indexOf("voseo"), "neutro first, voseo second (mockup order)");
  assert.match(group, /class="on" aria-pressed="true">voseo/);
  assert.ok(html.indexOf("Idioma del borrador") < html.indexOf("Registro: Mariano"), "the language control comes first");
  assert.ok(html.includes("<strong>de vos</strong> porque su país propio es Argentina"), html);
  // Mutation caught: rendering the register without the language/register ORDER, or dropping the reason sentence.
});

test("state 2: an Argentine at a foreign company names the company that was not looked at", () => {
  const html = card(member(facts({ personCountry: "Argentina", companyCountry: "United States" })));
  assert.match(registerGroup(html), /class="on" aria-pressed="true">voseo/);
  assert.ok(html.includes("Lemon Cash figura en United States; para el registro no se mira"), html);
  // Mutation caught: a rule that read the company would flip this to neutro; and an unconditional note would also print for an Argentine company.
  const same = card(member(facts({ personCountry: "Argentina", companyCountry: "Argentina" })));
  assert.ok(!same.includes("para el registro no se mira"), "nothing to explain when the company is Argentine too");
});

test("state 3: no own country at an Argentine company stays neutro and says the company never decides the register", () => {
  const html = card(member(facts({ companyCountry: "Argentina" })));
  assert.match(registerGroup(html), /class="on" aria-pressed="true">neutro/);
  assert.ok(html.includes("<strong>neutro</strong>: el país de la empresa decide el idioma, nunca el registro"), html);
  // Mutation caught: resolving the register from the audience's iso alone (the 2.168 would flip to voseo).
});

test("state 4: a BD's override shows the badge, who and when, and the way back to what the system resolves", () => {
  const m = member(facts({ personCountry: "Uruguay" }), { registerChoice: { register: "voseo", byName: "Cristian Civita", at: new Date("2026-12-14T19:40:00Z") } });
  const html = card(m);
  assert.match(registerGroup(html), /class="on" aria-pressed="true">voseo/);
  assert.ok(html.includes('<span class="badge badge-info">elegido</span>'), html);
  assert.ok(html.includes("volver a neutro"), html);
  assert.ok(html.includes("Registro elegido por <strong>Cristian Civita</strong>"), html);
  assert.ok(html.includes("sin esa elección saldría <strong>neutro</strong>"), html);
  assert.ok(!card(member(facts({ personCountry: "Argentina" }))).includes("volver a"), "no way-back button without an override");
});

test("state 5: an English draft has NO register control at all, not a disabled one", () => {
  const html = card(member(facts({ personCountry: "United States" })));
  assert.ok(!html.includes("Registro:"), "no segmented");
  assert.ok(!html.includes("de vos") && !html.includes("para el registro"), "no sentence");
  // Mutation caught: gating by `disabled` instead of absence, or showing the control whatever the language.
  const chosenEn = member(facts({ personCountry: "Argentina" }), { languageChoice: { language: "en", byName: null, at: null }, registerChoice: { register: "voseo", byName: "Ana", at: null } });
  assert.ok(!card(chosenEn).includes("Registro:"), "an English override of an Argentine hides it too, even with a stored register choice");
  assert.equal(showsRegisterControl(chosenEn), false);
});

test("a read-only viewer sees the register but cannot click it", () => {
  const group = registerGroup(card(member(facts({ personCountry: "Argentina" })), true));
  assert.equal((group.match(/disabled=""/g) ?? []).length, 2, group);
});

test("the click: setting, clearing and doing nothing are decided by registerPick over the card's own decision", () => {
  const ar = member(facts({ personCountry: "Argentina" }));
  assert.deepEqual(registerClick(ar, "neutral"), { kind: "set", register: "neutral" });
  assert.deepEqual(registerClick(ar, "voseo"), { kind: "noop" });
  const overridden = member(facts({ personCountry: "Argentina" }), { registerChoice: { register: "neutral", byName: null, at: null } });
  assert.deepEqual(registerClick(overridden, "voseo"), { kind: "reset" }, "clicking what the system resolves clears instead of storing a redundant choice");
  const hold = member(facts({}));
  assert.deepEqual(registerClick(hold, "voseo"), { kind: "noop" }, "no audience, no register");
  assert.equal(memberRegister(hold), null);
});

// ---- the draft pipeline ----------------------------------------------------------------------------------------------------

const ES: ComplianceAudience = { language: "es", address: "mdp" };
const ARGS: SequenceDraftInputArgs = {
  person: { firstName: "Ana", lastName: "Gómez", jobTitle: "CTO", roleGroup: null, industry: null, companyKey: "acme", company: "Acme" },
  connection: null, signalBodies: [], company: null, senderName: "Cristian Civita",
};
const AR_FACTS: RegisterFacts = { reason: "person_country", iso: "AR", choice: null };

test("the builder resolves the register from recorded facts: voseo for an Argentine, nothing for everyone else", () => {
  assert.equal(buildSequenceDraftInput(ARGS, ES, "first", {}, false, undefined, AR_FACTS)!.register, "voseo");
  assert.notEqual(buildSequenceDraftInput(ARGS, ES, "first", {}, false, undefined, { ...AR_FACTS, reason: "company_country" })!.register, "voseo");
  // Mutation caught: dropping `register` from the buildPersonMessageInput call (everyone neutral) or from the facts.
});

test("a stored override beats the country, in both directions", () => {
  assert.equal(buildSequenceDraftInput(ARGS, ES, "first", {}, false, undefined, { ...AR_FACTS, choice: "neutral" })!.register, "neutral");
  assert.equal(buildSequenceDraftInput(ARGS, ES, "first", {}, false, undefined, { reason: "person_country", iso: "UY", choice: "voseo" })!.register, "voseo");
});

test("a smuggled register on the args cannot win over the recorded facts", () => {
  const smuggled = { ...ARGS, register: "voseo" } as unknown as SequenceDraftInputArgs;
  assert.notEqual(buildSequenceDraftInput(smuggled, ES)!.register, "voseo");
});

test("with no facts the prompt is byte-identical to a build that never heard of the register", () => {
  const withFacts = buildOutreachMessagePrompt(buildSequenceDraftInput(ARGS, ES, "first", {}, false, undefined, NO_REGISTER_FACTS)!);
  const { register: _dropped, ...bare } = buildSequenceDraftInput(ARGS, ES)!;
  void _dropped;
  assert.deepEqual(withFacts, buildOutreachMessagePrompt(bare));
  // Mutation caught: any wording that leaks into the 25.058 contacts who resolve to neutral.
});

test("a reminder keeps the register step 1 was written in, whatever the facts say today", () => {
  assert.equal(resolveDraftRegister("reminder", { ...AR_FACTS, step1Register: "neutral" }), "neutral");
  assert.equal(resolveDraftRegister("reminder", { ...AR_FACTS, choice: "neutral", step1Register: "voseo" }), "voseo");
  assert.equal(resolveDraftRegister("first", { ...AR_FACTS, step1Register: "neutral" }), "voseo", "step 1 never inherits from itself");
  assert.equal(resolveDraftRegister("reminder", AR_FACTS), "voseo", "no step 1 record: the resolver decides");
  // Mutation caught: removing the pin (a thread switching from vos to tú because an override moved in between).
});

test("the register is stamped on the draft row at generate AND regenerate, from the same function the prompt used", () => {
  const q = readFileSync("src/lib/sequences/draftQueries.ts", "utf8");
  assert.match(q, /const register = resolveDraftRegister\(reminder \? "reminder" : "first", facts\.register\);/);
  assert.match(q, /const values = \{ sequenceMemberId: memberId, step, \.\.\.draft, language: compliance\.language, register, \.\.\.offer \};/, "the insert");
  assert.match(q, /set: \{ \.\.\.draft, language: compliance\.language, register, \.\.\.offer, generatedAt/, "the regenerate's conflict update");
  // Mutation caught: dropping either stamp. A draft stamped 'neutral' by the column default would have a correct voseo body REFUSED at approval.
});

test("the override is written and cleared as one triple, owner-checked, like the language", () => {
  const q = readFileSync("src/lib/sequences/draftQueries.ts", "utf8");
  assert.match(q, /\{ draftRegister: null, draftRegisterByBdId: null, draftRegisterAt: null \} : \{ draftRegister: register, draftRegisterByBdId: bdId, draftRegisterAt: new Date\(\) \}/);
  const body = q.slice(q.indexOf("export async function setMemberDraftRegister"));
  assert.match(body.slice(0, 700), /loadFacts\(bdId, memberId\)[\s\S]*languageWriteRefusal\(facts\)/);
  const a = readFileSync("src/app/(app)/sequences/actions.ts", "utf8");
  assert.match(a, /parseRegisterChoice\(typeof register === "string" \? register : null\)/, "validated at the boundary");
});
