/**
 * The Sequence draft input carries the owner's mail history, for both steps, and the generator / preview / subject
 * sites cannot diverge. The producer is the real buildSequenceDraftInput + emailRowsToHistory, never a hand-built input.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildSequenceDraftInputWithHistory } from "@/lib/sequences/draftHistory";
import { buildSequenceDraftInput, type SequenceDraftInputArgs } from "@/lib/sequences/draftInput";
import { emailRowsToHistory } from "@/lib/outreach/emailHistory";
import { buildOutreachMessagePrompt } from "@/lib/outreach/messagePrompt";
import type { ComplianceAudience } from "@/lib/sequences/complianceAudience";

const AUDIENCE: ComplianceAudience = { address: "miami", language: "en" };
const ARGS: SequenceDraftInputArgs = {
  person: { firstName: "Ana", lastName: "Lee", jobTitle: "VP Engineering", roleGroup: null, industry: null, companyKey: "acme", company: "Acme Inc" },
  connection: null,
  signalBodies: [],
  company: null,
  senderName: "Cristian Civita",
  senderTitle: "COO at Avalith",
};

const step1Mail = emailRowsToHistory([{ direction: "outbound", subject: "Hello Ana", bodyText: "First pitch body", bodyTruncated: false, sentAt: new Date("2026-11-20T10:00:00Z") }]);

function counting(history = step1Mail) {
  let calls = 0;
  return { read: async () => { calls++; return history; }, calls: () => calls };
}

test("a reminder build receives the step 1 email in history and the prompt shows it", async () => {
  const c = counting();
  const input = await buildSequenceDraftInputWithHistory([ARGS, AUDIENCE, "reminder", {}, false], c.read);
  assert.equal(input!.purpose, "reminder");
  assert.equal(input!.history.length, 1);
  assert.match(input!.history[0].content, /Subject: Hello Ana/);
  assert.match(JSON.stringify(buildOutreachMessagePrompt(input!)), /First pitch body/);
});

test("a first-step build receives the history too", async () => {
  const input = await buildSequenceDraftInputWithHistory([ARGS, AUDIENCE, "first", {}, false], counting().read);
  assert.equal(input!.history.length, 1);
});

test("a contact with no prior mail gets history [] and an input otherwise identical to the bare builder's", async () => {
  const input = await buildSequenceDraftInputWithHistory([ARGS, AUDIENCE, "reminder", {}, true], counting([]).read);
  assert.deepEqual(input!.history, []);
  // `historySource` is the ONLY field the wrapper adds beyond the history itself. Pinned by equality against the bare
  // builder plus that one key, so a future field smuggled in here fails rather than reaching a live prompt unnoticed.
  assert.deepEqual(input, { ...buildSequenceDraftInput(ARGS, AUDIENCE, "reminder", {}, true), historySource: "email" });
  assert.equal(input!.historySource, "email", "the sequence path feeds mail, so the prompt must not call it LinkedIn");
});

// Named for what it checks. That the three real sites AGREE is pinned by them all calling one function, which the
// source-text test below asserts — this one only pins that the function is deterministic for equal arguments.
test("the wrapper returns the same input for the same arguments and history", async () => {
  const gen = await buildSequenceDraftInputWithHistory([ARGS, AUDIENCE, "reminder", {}, false], counting().read);
  const preview = await buildSequenceDraftInputWithHistory([ARGS, AUDIENCE, "reminder", {}, false], counting().read);
  assert.deepEqual(preview, gen);
  assert.notDeepEqual(gen!.history, []);
});

test("history is read exactly once per build, and not at all when there is no audience", async () => {
  const c = counting();
  await buildSequenceDraftInputWithHistory([ARGS, AUDIENCE, "reminder", {}, false], c.read);
  assert.equal(c.calls(), 1);
  const none = counting();
  assert.equal(await buildSequenceDraftInputWithHistory([ARGS, null, "first", {}, false], none.read), null);
  assert.equal(none.calls(), 0);
});

// SOURCE TEXT, not behaviour: it proves no call site was left on the bare builder and that one reader is named. It
// cannot see a wrong bdId, a swapped argument or a hollowed-out helper — tests/db/sequenceDrafting.test.ts covers
// those by running the real path.
test("no draftQueries call site is left on the bare builder, and one history reader is named", () => {
  const src = readFileSync("src/lib/sequences/draftQueries.ts", "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  assert.equal((src.match(/\bbuildSequenceDraftInput\(/g) ?? []).length, 0, "no site may bypass the history-aware builder");
  assert.equal((src.match(/\bmemberDraftInput\(/g) ?? []).length, 4, "definition + generator + preview + subject sites");
  assert.equal((src.match(/getRecentEmailHistory\(/g) ?? []).length, 1, "the reader is named in exactly one place");
});
