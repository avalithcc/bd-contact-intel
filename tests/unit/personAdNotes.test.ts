/**
 * loadPersonAdNotes is the seam that feeds job-ad text into a person's draft. The source is injected, so these run the real function.
 * Before the fix the manual action read `signal.data.body` (a key no production row carries) and the notes were always empty.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadPersonAdNotes } from "@/lib/outreach/personAdNotes";

const ad = { title: "Backend Engineer", description: "Build the payments ledger and own its reliability end to end." };

test("returns a note built from the source's posting text, and asks the source for that company key", async () => {
  const asked: string[] = [];
  const notes = await loadPersonAdNotes("acme", async (k) => {
    asked.push(k);
    return [ad];
  });
  assert.deepEqual(asked, ["acme"]);
  assert.equal(notes.length, 1);
  assert.ok(notes[0]!.includes("payments ledger"));
});

test("null company key yields [] and never calls the source (catches dropping the guard)", async () => {
  let called = false;
  const notes = await loadPersonAdNotes(null, async () => {
    called = true;
    return [ad];
  });
  assert.deepEqual(notes, []);
  assert.equal(called, false);
});

test("a throwing source yields [] and does not propagate (catches removing loadPostingNotes' try/catch)", async () => {
  const orig = console.error;
  console.error = () => {};
  try {
    const notes = await loadPersonAdNotes("acme", async () => {
      throw new Error("db down");
    });
    assert.deepEqual(notes, []);
  } finally {
    console.error = orig;
  }
});

test("postings without a description produce no notes", async () => {
  assert.deepEqual(await loadPersonAdNotes("acme", async () => [{ title: "X", description: null }]), []);
});

// The actions import the DB and cannot run here, so the wiring of the two modes is pinned at source level.
const read = (p: string) => readFileSync(join(__dirname, "..", "..", p), "utf8");

test("wiring: the single-click action passes the fetching fill as its ad source", () => {
  const src = read("src/app/(app)/contacts/messageActions.ts");
  assert.match(src, /generatePersonOutreachMessage\(personId, locale, formData, \(companyKey\) => fillCompanyPostingDescriptions\(companyKey\)\)/);
});

test("wiring: the bulk action prefills before its loop and passes the stored-only read per contact", () => {
  const src = read("src/app/(app)/contacts/bulkMessageActions.ts");
  const prefill = src.indexOf("await prefillCompanies(");
  const loop = src.indexOf("for (const personId of ids)");
  assert.ok(prefill > 0 && loop > prefill, "prefill must run once, before the per-contact loop");
  assert.match(src.slice(loop), /generatePersonOutreachMessage\(personId, locale, new FormData\(\), readStoredPostingDescriptions\)/);
  assert.doesNotMatch(src.slice(loop), /fillCompanyPostingDescriptions/);
});
