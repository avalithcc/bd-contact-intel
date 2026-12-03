/**
 * What actually survives of a pasted note on its way into the prompt, through the real seam and the real prompt builder. Ordering
 * (personNotes.ts) protects a paste from being DROPPED; it does not protect its length: summarizeNotes cuts every note at
 * MAX_NOTE_CHARS and the paste writer has no cap of its own. This pins today's behaviour so that changing the cap is a measured
 * decision. If the cap is raised, update the numbers here on purpose.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_NOTE_CHARS, MAX_NOTES, buildOutreachMessagePrompt } from "@/lib/outreach/messagePrompt";
import { buildPersonMessageInput } from "@/lib/outreach/personMessageInput";
import { loadPersonNotes, MANUAL_PASTE_SOURCE, type PastedSignalRow } from "@/lib/outreach/personNotes";

const HEAD = "HEADMARK";
const TAIL = "TAILMARK";
// Synthetic text, 1000 characters: the head marker at the start, the tail marker at the very end.
const longPaste = HEAD + "x".repeat(1000 - HEAD.length - TAIL.length) + TAIL;
assert.equal(longPaste.length, 1000);

async function notesBlock(paste: string, ads: number): Promise<string> {
  const pasted: PastedSignalRow[] = [{ source: MANUAL_PASTE_SOURCE, data: { body: paste } }];
  const adTexts = Array.from({ length: ads }, (_, i) => ({ title: `Role ${i}`, description: `Distinct responsibilities for role ${i}: ${"build and run services ".repeat(8)}` }));
  const signalBodies = await loadPersonNotes({ personId: "p", companyKey: "acme" }, async () => adTexts, async () => pasted);
  const input = buildPersonMessageInput({
    person: { firstName: "Ana", lastName: "Test", jobTitle: "CTO", roleGroup: null, industry: null, companyKey: "acme", company: "Acme" },
    connection: null,
    signalBodies,
    company: null,
    senderName: "Sender",
    language: "en",
    channel: "email",
  });
  const { prompt } = buildOutreachMessagePrompt(input);
  const m = /<<<CONTACT_NOTES_START>>>\n([\s\S]*?)\n<<<CONTACT_NOTES_END>>>/.exec(prompt);
  assert.ok(m, "the prompt carries a notes block");
  return m![1]!;
}

test("a 1000-character paste keeps its first MAX_NOTE_CHARS characters and an ellipsis, and loses the tail", async () => {
  assert.equal(MAX_NOTE_CHARS, 600, "the cap is deliberately pinned: change this test together with the cap");
  const block = await notesBlock(longPaste, 0);
  assert.equal(block, `- ${longPaste.slice(0, MAX_NOTE_CHARS)}…`);
  assert.ok(block.includes(HEAD));
  assert.ok(!block.includes(TAIL), "the last 400 characters of the paste never reach the model");
});

test("a paste under the cap is passed whole, and it stays the first note even when ads fill the rest of the budget", async () => {
  const short = "Wants to outsource QA after a funding round.";
  const block = await notesBlock(short, MAX_NOTES + 2);
  const lines = block.split("\n");
  assert.equal(lines.length, MAX_NOTES, "the prompt keeps MAX_NOTES notes in all");
  assert.equal(lines[0], `- ${short}`, "the paste is first, so the ads are what gets dropped");
});
