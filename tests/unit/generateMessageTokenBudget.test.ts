import { test } from "node:test";
import assert from "node:assert/strict";
import { runGenerateOutreachMessage } from "@/lib/outreach/generateMessage";

const input = {
  contact: { firstName: "Ana", lastName: "Lee", jobTitle: "VP Engineering", roleGroup: null, industry: null },
  company: null,
  history: [],
  senderName: "Cristian Civita",
  language: "en",
  channel: "email",
} as unknown as Parameters<typeof runGenerateOutreachMessage>[0];

type Call = { maxOutputTokens?: number };
const fake = (text: string, finishReason: string, calls: Call[] = []) =>
  (async (args: Call) => {
    calls.push(args);
    return { text, finishReason };
  }) as unknown as Parameters<typeof runGenerateOutreachMessage>[2];

test("the output cap is sized for the model's reasoning, not for the draft", async () => {
  // This floor was 1500, set from an observation that "reasoning alone reached
  // 500". It was an under-estimate, and the same failure came back: on
  // `anthropic/claude-sonnet-5` omitting a `thinking` setting runs ADAPTIVE
  // thinking with effort defaulting to `high`, and that reasoning is billed out
  // of this same allowance with no fixed ceiling. At 2000 the answer got cut off
  // mid-JSON, the call returned `finishReason: "length"`, and the UI blamed the
  // format — intermittently, since how much a prompt makes the model think
  // varies with the contact.
  //
  // The floor is therefore nowhere near the draft's size (a JSON object whose
  // body is capped at 2000 chars, ~500 tokens). Unused allowance is not billed,
  // so there is no cost argument for keeping it tight — and a tight one is what
  // broke twice.
  const calls: Call[] = [];
  await runGenerateOutreachMessage(input, 0, fake('{"subject":"s","body":"b"}', "stop", calls));
  assert.ok(
    calls[0]!.maxOutputTokens! >= 8000,
    `maxOutputTokens was ${calls[0]!.maxOutputTokens}: too tight for adaptive thinking at default effort`,
  );
});

test("a cut-off generation is invalid output even when the truncated text happens to parse", async () => {
  const r = await runGenerateOutreachMessage(input, 0, fake('{"subject":"s","body":"b"}', "length"));
  assert.deepEqual(r, { ok: false, errorKey: "invalidModelOutput" });
});

test("a complete generation still parses", async () => {
  const r = await runGenerateOutreachMessage(input, 0, fake('{"subject":"s","body":"b"}', "stop"));
  assert.equal(r.ok, true);
});
