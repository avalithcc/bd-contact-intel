/**
 * loadPersonNotes is the seam that feeds a person's draft everything beyond the profile: the human's pasted research first, then the
 * company's job-ad text. Both sources are injected, so these run the real function. (A previous version read `signal.data.body` for
 * every signal, found no production row carrying it, and was removed; the paste channel behind it is live, so it is restored here with
 * an explicit source filter.)
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadPersonNotes, MANUAL_PASTE_SOURCE, MAX_PASTED_NOTES, pastedNotesFromRows, type PastedSignalRow } from "@/lib/outreach/personNotes";

const ad = { title: "Backend Engineer", description: "Build the payments ledger and own its reliability end to end." };
const paste = (body: unknown, source = MANUAL_PASTE_SOURCE): PastedSignalRow => ({ source, data: { body, pastedAt: "2026-01-01T00:00:00.000Z" } });
const none = async () => [] as PastedSignalRow[];
const who = { personId: "p1", companyKey: "acme" };

async function quietly<T>(run: () => Promise<T>): Promise<T> {
  const orig = console.error;
  console.error = () => {};
  try {
    return await run();
  } finally {
    console.error = orig;
  }
}

test("a pasted note and an ad both reach the notes, the pasted one FIRST", async () => {
  const notes = await loadPersonNotes(who, async () => [ad], async () => [paste("They just raised a round and want to outsource QA.")]);
  assert.equal(notes.length, 2);
  assert.ok(notes[0]!.includes("outsource QA"), "the pasted note is first so it wins the prompt's character budget");
  assert.ok(notes[1]!.includes("payments ledger"));
});

test("a pasted note alone, with no postings, still reaches the notes", async () => {
  const notes = await loadPersonNotes(who, async () => [], async () => [paste("Met at a conference, interested in nearshore.")]);
  assert.deepEqual(notes, ["Met at a conference, interested in nearshore."]);
});

test("a person with no company key still gets the pasted note, and the ad source is never called", async () => {
  let called = false;
  const notes = await loadPersonNotes({ personId: "p1", companyKey: null }, async () => {
    called = true;
    return [ad];
  }, async () => [paste("note")]);
  assert.deepEqual(notes, ["note"]);
  assert.equal(called, false);
});

test("no pasted note: the result is exactly the ad notes, and the sources are asked for this person and company", async () => {
  const askedAd: string[] = [];
  const askedPaste: string[] = [];
  const notes = await loadPersonNotes(who, async (k) => {
    askedAd.push(k);
    return [ad];
  }, async (id) => {
    askedPaste.push(id);
    return [];
  });
  assert.deepEqual(askedAd, ["acme"]);
  assert.deepEqual(askedPaste, ["p1"]);
  assert.equal(notes.length, 1);
  assert.ok(notes[0]!.includes("payments ledger"));
});

test("no company key and nothing pasted yields []", async () => {
  assert.deepEqual(await loadPersonNotes({ personId: "p1", companyKey: null }, async () => [ad], none), []);
});

test("a throwing pasted-notes read degrades to the ad notes and does not propagate", async () => {
  const notes = await quietly(() =>
    loadPersonNotes(who, async () => [ad], async () => {
      throw new Error("db down");
    }),
  );
  assert.equal(notes.length, 1);
  assert.ok(notes[0]!.includes("payments ledger"));
});

test("a throwing ad source degrades to the pasted notes and does not propagate", async () => {
  const notes = await quietly(() =>
    loadPersonNotes(who, async () => {
      throw new Error("db down");
    }, async () => [paste("kept")]),
  );
  assert.deepEqual(notes, ["kept"]);
});

test("the source filter: a row that is not a manual paste never becomes a note, even with a body", () => {
  const notes = pastedNotesFromRows([paste("from a producer", "hiring"), paste("from a scrape", "linkedin_apify"), paste("typed by a human")]);
  assert.deepEqual(notes, ["typed by a human"]);
});

test("pasted rows are trimmed, empties and non-text bodies dropped, order kept, capped", () => {
  const rows = [paste("  newest  "), paste("   "), paste(undefined), paste(42), paste("second"), paste("third"), paste("fourth")];
  const notes = pastedNotesFromRows(rows);
  assert.deepEqual(notes, ["newest", "second", "third"]);
  assert.equal(notes.length, MAX_PASTED_NOTES);
  assert.deepEqual(pastedNotesFromRows([{ source: MANUAL_PASTE_SOURCE, data: null }]), []);
});

// The actions import the DB and cannot run here, so the wiring of the two modes is pinned at source level.
const read = (p: string) => readFileSync(join(__dirname, "..", "..", p), "utf8");

test("wiring: the single-click action passes the fetching fill as its ad source", () => {
  const src = read("src/app/(app)/contacts/messageActions.ts");
  assert.match(src, /generatePersonOutreachMessage\(personId, locale, formData, \(companyKey\) => fillCompanyPostingDescriptions\(companyKey\)\)/);
});

test("wiring: the bulk action passes the stored-only read per contact and makes no fetch or prefill", () => {
  const src = read("src/app/(app)/contacts/bulkMessageActions.ts");
  assert.match(src, /generatePersonOutreachMessage\(personId, locale, new FormData\(\), readStoredPostingDescriptions\)/);
  assert.doesNotMatch(src, /fillCompanyPostingDescriptions|prefillCompanies/);
});

test("wiring: both draft paths take their notes from the one shared binding, with the person id and company key", () => {
  const generator = read("src/lib/outreach/generatePersonMessage.ts");
  assert.match(generator, /const signalBodies = await loadPersonNotesLive\(\{ personId, companyKey: row\.companyKey \}, adSource\);/);
  assert.doesNotMatch(generator, /data as \{ body/);
  const sequences = read("src/lib/sequences/draftQueries.ts");
  assert.match(sequences, /signalBodies: await loadPersonNotesLive\(\{ personId: r\.person_id as string, companyKey \}, adSource\)/);
  const binding = read("src/lib/outreach/personNotesDb.ts");
  assert.match(binding, /loadPersonNotes\(who, adSource, readPastedSignals\)/);
});

test("wiring: the pasted-notes SQL carries the explicit source filter and the cap (the scratch-DB test does not run in CI)", () => {
  const binding = read("src/lib/outreach/personNotesDb.ts").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(binding, /\.where\(and\(eq\(signal\.personId, personId\), eq\(signal\.source, MANUAL_PASTE_SOURCE\)\)\)/);
  assert.match(binding, /\.orderBy\(desc\(signal\.createdAt\)\)\s*\.limit\(MAX_PASTED_NOTES\)/);
});

test("the manual_paste literal has one spelling: both writers use MANUAL_PASTE_SOURCE", () => {
  for (const f of ["src/lib/contacts/manualSignalDb.ts", "src/app/api/signals/manual/route.ts"]) {
    const src = read(f).replace(/\/\*[\s\S]*?\*\//g, "");
    assert.match(src, /source: MANUAL_PASTE_SOURCE,/, f);
    assert.doesNotMatch(src, /"manual_paste"/, f);
  }
});
