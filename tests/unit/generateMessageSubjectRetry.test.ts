/**
 * The enforcement half of the subject rule. subjectRules.ts proves the CHECK is right; this proves the generator
 * actually acts on it, which is the part that did not exist while 10 of 25 live subjects broke the rule.
 */
import { strict as assert } from "node:assert";
import test from "node:test";
import { closingTextFor } from "@/lib/outreach/closingRule";
import { SUBJECT_RETRY_ATTEMPTS, runGenerateOutreachMessage, runGenerateOutreachSubject, subjectRuleOptions } from "@/lib/outreach/generateMessage";

const input = {
  contact: { firstName: "Ana", lastName: "Lee", jobTitle: "VP Engineering", roleGroup: null, industry: null, companyName: "Affirm" },
  company: null,
  history: [],
  senderName: "Cristian Civita",
  language: "es",
  channel: "email",
} as unknown as Parameters<typeof runGenerateOutreachMessage>[0];

type Call = { prompt?: string };
const BAD = '{"subject":"Capacidad senior de ingeniería para tu equipo","body":"cuerpo"}';
const GOOD = '{"subject":"Avalith <-> Affirm: Backend en Card y Fraud","body":"cuerpo"}';

/** Returns each queued response in turn, repeating the last one once the queue runs out. */
function fakeSequence(responses: string[], calls: Call[] = []) {
  let i = 0;
  return (async (args: Call) => {
    calls.push(args);
    const text = responses[Math.min(i, responses.length - 1)]!;
    i += 1;
    return { text, finishReason: "stop" };
  }) as unknown as Parameters<typeof runGenerateOutreachMessage>[2];
}

test("a subject that breaks the rule is regenerated instead of shipped", async () => {
  const calls: Call[] = [];
  const r = await runGenerateOutreachMessage(input, 0, fakeSequence([BAD, GOOD], calls));
  assert.equal(r.ok, true);
  assert.equal(r.ok && r.subject, "Avalith <-> Affirm: Backend en Card y Fraud");
  assert.equal(calls.length, 2, "one generation plus one retry");
});

test("the retry is TOLD what it broke, rather than asked again blindly", async () => {
  const calls: Call[] = [];
  await runGenerateOutreachMessage(input, 0, fakeSequence([BAD, GOOD], calls));
  const retryPrompt = calls[1]!.prompt ?? "";
  assert.ok(retryPrompt.includes("REJECTED"), retryPrompt.slice(-400));
  assert.ok(retryPrompt.includes("Capacidad senior de ingeniería para tu equipo"), "it must quote the rejected subject");
  assert.ok(retryPrompt.includes("capacidad senior"), "it must name the term that was banned");
});

test("a subject that already obeys the rule costs no extra generation", async () => {
  const calls: Call[] = [];
  const r = await runGenerateOutreachMessage(input, 0, fakeSequence([GOOD], calls));
  assert.equal(r.ok, true);
  assert.equal(calls.length, 1);
});

test("retries are capped, and a still-bad draft is returned rather than lost", async () => {
  const calls: Call[] = [];
  const r = await runGenerateOutreachMessage(input, 0, fakeSequence([BAD], calls));
  assert.equal(calls.length, SUBJECT_RETRY_ATTEMPTS + 1, "the first call plus the capped retries, and no more");
  // A BD can edit a flawed subject; a BD cannot edit a draft that was never produced.
  assert.equal(r.ok, true);
  assert.equal(r.ok && r.subject, "Capacidad senior de ingeniería para tu equipo");
});

test("the split form is caught too, so it costs a retry like the exact phrase", async () => {
  const calls: Call[] = [];
  const split = '{"subject":"Capacidad de ingeniería senior para tu equipo","body":"cuerpo"}';
  await runGenerateOutreachMessage(input, 0, fakeSequence([split, GOOD], calls));
  assert.equal(calls.length, 2);
});

test("a subject naming the sender is rejected", async () => {
  const calls: Call[] = [];
  const named = '{"subject":"Avalith <-> Affirm: Cristian y backend","body":"cuerpo"}';
  await runGenerateOutreachMessage(input, 0, fakeSequence([named, GOOD], calls));
  assert.equal(calls.length, 2, "senderName comes from the input, so the check must use it");
});

// ---- The body is checked too (2026-11-17: 28 of 37 persisted bodies said "staff augmentation") ----
const BAD_BODY = '{"subject":"Avalith <-> Affirm: Backend en Card y Fraud","body":"Hacemos staff augmentation senior para ustedes."}';

test("a body with banned vocabulary is regenerated and the clean second attempt wins", async () => {
  const calls: Call[] = [];
  const r = await runGenerateOutreachMessage(input, 0, fakeSequence([BAD_BODY, GOOD], calls));
  assert.equal(calls.length, 2);
  // The accepted body also carries the closing the generation exit appends (closingRule.ts).
  assert.equal(r.ok && r.body, `cuerpo\n\n${closingTextFor("es")}`);
  assert.ok((calls[1]!.prompt ?? "").includes("staff augmentation"), "the retry must name the term");
});

test("when every attempt carries the vocabulary the draft is NOT returned: no silent save", async () => {
  const calls: Call[] = [];
  const r = await runGenerateOutreachMessage(input, 0, fakeSequence([BAD_BODY], calls));
  assert.equal(calls.length, SUBJECT_RETRY_ATTEMPTS + 1);
  assert.deepEqual(r, { ok: false, errorKey: "bannedVocabulary" });
});

// ---- The subject-only path must carry the company, or the placeholder guard silently degrades there ----

test("subjectRuleOptions gives both paths the company the prompt itself names", () => {
  const withPosting = { ...input, company: { displayName: " Tecnosoftware " } } as unknown as Parameters<typeof subjectRuleOptions>[0];
  assert.deepEqual(subjectRuleOptions(withPosting), { senderName: "Cristian Civita", companyName: "Tecnosoftware" });
  assert.deepEqual(subjectRuleOptions(input), { senderName: "Cristian Civita", companyName: "Affirm" });
});

test("a regenerated subject that names the wrong company is rejected and retried (subject-only path)", async () => {
  const calls: Call[] = [];
  const wrongCompany = '{"subject":"Avalith <-> Nubank: Backend en Card"}';
  const right = '{"subject":"Avalith <-> Affirm: Backend en Card"}';
  const subjectInput = { ...input, subjectOnly: { existingBody: "cuerpo" } } as unknown as Parameters<typeof runGenerateOutreachSubject>[0];
  const r = await runGenerateOutreachSubject(subjectInput, fakeSequence([wrongCompany, right], calls) as unknown as Parameters<typeof runGenerateOutreachSubject>[1]);
  assert.equal(calls.length, 2, "the wrong-company subject must cost a retry, so the check received the company");
  assert.equal(r.ok && r.subject, "Avalith <-> Affirm: Backend en Card");
  assert.match(calls[1]!.prompt ?? "", /was not the recipient's company/);
});
