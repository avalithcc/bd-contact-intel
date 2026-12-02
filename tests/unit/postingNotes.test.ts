import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_NOTE_CHARS, MAX_NOTES } from "../../src/lib/outreach/messagePrompt";
import { buildPostingNotes, loadPostingNotes, trimToWordBoundary, titleCutIndex, sharedWordPrefixLength, MIN_SHARED_PREFIX_CHARS } from "../../src/lib/outreach/postingNotes";

// Synthetic, shaped like the measured case: one long shared opening, then role content.
const BOILER =
  "Acme is the leading platform for companies to run every payment operation. More than 50,000 growing businesses trust us, " +
  "we are about 400 people, backed by top investors, and the Financial Times named Acme the fastest-growing company in 2025.";
// Role text long enough that the boilerplate is well under half of the ad, as in the measured case (590 chars of several thousand).
const LONG_ROLE = " You will own the ledger and design reliable services for our customers." + " We value clear writing and steady delivery across the team.".repeat(8);
const ads = [
  { title: "Staff Payments Engineer", description: `${BOILER}\n\nAcme's Payments Tribe builds the money movement engine: digital accounts, Pix, boletos, payouts and ledger.${LONG_ROLE}` },
  { title: "Risk Lead", description: `${BOILER}\n\nRisk is the team that builds the systems behind our credit decisions.${LONG_ROLE}` },
];

test("shared opening is emitted once as company context; each posting starts with its own role (catches slice(0,600))", () => {
  const notes = buildPostingNotes(ads);
  assert.equal(notes.length, 3);
  assert.match(notes[0]!, /^Company context: Acme is the leading platform/);
  assert.ok(notes[0]!.includes("Financial Times"));
  assert.ok(notes[1]!.startsWith("Staff Payments Engineer: Acme's Payments Tribe"));
  assert.ok(notes[1]!.includes("Pix, boletos"));
  assert.ok(notes[2]!.startsWith("Risk Lead: Risk is the team"));
  // Boilerplate appears exactly once across all notes. A per-description slice(0,600) repeats it in every note and fails here.
  assert.equal(notes.filter((n) => n.includes("leading platform")).length, 1);
  assert.ok(!notes[1]!.includes("Financial Times") && !notes[2]!.includes("Financial Times"));
});

test("single posting: nothing is stripped, no company context (catches stripping with <2 texts)", () => {
  const notes = buildPostingNotes([ads[0]!]);
  assert.equal(notes.length, 1);
  assert.ok(notes[0]!.includes("leading platform") && notes[0]!.includes("Pix, boletos"));
  assert.ok(!notes[0]!.startsWith("Company context"));
});

test("no meaningful common prefix: nothing stripped, no company context (catches a missing threshold)", () => {
  const notes = buildPostingNotes([
    { title: "A", description: "We are hiring a backend engineer to own billing." },
    { title: "B", description: "We are hiring a data engineer to own pipelines." },
  ]);
  assert.equal(notes.length, 2);
  assert.ok(!notes.some((n) => n.startsWith("Company context")));
  assert.ok(notes[0]!.includes("We are hiring a backend"));
});

test("a short shared prefix below the threshold is kept in each note", () => {
  const short = "x".repeat(MIN_SHARED_PREFIX_CHARS - 20);
  const notes = buildPostingNotes([
    { title: "A", description: `${short} alpha role.` },
    { title: "B", description: `${short} beta role.` },
  ]);
  assert.equal(notes.length, 2);
  assert.ok(notes.every((n) => n.includes(short)));
});

test("prefix cut lands on a word boundary, never mid-word (catches a raw character-level cut)", () => {
  // The texts agree for two more characters into a word ("Rea" vs "Rec") so the raw common prefix ends mid-word.
  const notes = buildPostingNotes([
    { title: "A", description: `${BOILER} Reaching customers is our job.${LONG_ROLE}` },
    { title: "B", description: `${BOILER} Reconciliation is our job.${LONG_ROLE}` },
  ]);
  assert.ok(notes[0]!.endsWith("2025."), notes[0]);
  assert.ok(notes[1]!.startsWith("A: Reaching customers"), notes[1]);
  assert.ok(notes[2]!.startsWith("B: Reconciliation"), notes[2]);
});

test("prefix that ends exactly on a word still keeps the last shared word with the company note, not the role", () => {
  const notes = buildPostingNotes(ads);
  assert.ok(notes[0]!.endsWith("2025."));
  assert.ok(!notes[1]!.startsWith("Staff Payments Engineer: 2025."));
});

test("more than MAX_NOTES postings: output is capped (catches a missing cap)", () => {
  const many = Array.from({ length: MAX_NOTES + 4 }, (_, i) => ({ title: `T${i}`, description: `unique role text number ${i}` }));
  assert.equal(buildPostingNotes(many).length, MAX_NOTES);
});

test("a long description is trimmed within MAX_NOTE_CHARS on a word boundary (catches a mid-word slice)", () => {
  const words = Array.from({ length: 400 }, (_, i) => `word${i}`).join(" ");
  const [note] = buildPostingNotes([{ title: "Role", description: words }]);
  assert.ok(note!.length <= MAX_NOTE_CHARS);
  assert.ok(note!.endsWith("…"));
  const lastWord = note!.slice(0, -1).split(" ").pop()!;
  assert.match(lastWord, /^word\d+$/);
  assert.ok(words.split(" ").includes(lastWord), `"${lastWord}" is a fragment`);
});

test("trimToWordBoundary leaves a within-budget text untouched", () => {
  assert.equal(trimToWordBoundary("short text", 50), "short text");
});

test("null and blank descriptions are skipped; empty input returns [] (catches a crash or empty note)", () => {
  assert.deepEqual(buildPostingNotes([]), []);
  assert.deepEqual(buildPostingNotes([{ title: "A", description: null }, { title: "B", description: "  \n " }]), []);
  const notes = buildPostingNotes([{ title: "A", description: null }, { title: "B", description: "Real text." }]);
  assert.deepEqual(notes, ["B: Real text."]);
});

test("the planner never mutates its input: a deep-frozen input does not throw and a second call agrees (catches any in-place write, idempotent or not)", () => {
  const input = ads.map((a) => Object.freeze({ ...a }));
  Object.freeze(input);
  const first = buildPostingNotes(input);
  assert.deepEqual(buildPostingNotes(input), first);
});

test("loadPostingNotes passes non-empty notes when descriptions exist (the seam draftOne uses)", async () => {
  const notes = await loadPostingNotes(async () => ads);
  assert.ok(notes.length > 0 && notes.some((n) => n.includes("Pix, boletos")));
});

test("loadPostingNotes returns [] and does not throw when the fill fails (catches a draft failing on enrichment)", async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await loadPostingNotes(async () => { throw new Error("db down"); }), []);
  } finally {
    console.error = quiet;
  }
});

const REMOTE_TITLE = "Staff Software Engineer  \u2013 Remote First";

test("single posting with its title after a boilerplate block: role content leads, company context is emitted (catches no fallback)", () => {
  const notes = buildPostingNotes([{ title: "Staff Data Engineer", description: `${BOILER}\n\nStaff Data Engineer\nWe need the technical backbone of our Data organization.${LONG_ROLE}` }]);
  assert.equal(notes.length, 2);
  assert.ok(notes[0]!.startsWith("Company context: Acme is the leading platform") && notes[0]!.includes("Financial Times"));
  assert.ok(notes[1]!.startsWith("Staff Data Engineer: We need the technical backbone of our Data organization."));
});

test("a title with a dash suffix absent from the body still matches on its leading words (catches whole-string indexOf)", () => {
  const text = `${BOILER} Staff Software Engineer. You will own the ledger.${LONG_ROLE}`;
  assert.ok(titleCutIndex(REMOTE_TITLE, text) > 0);
  const notes = buildPostingNotes([{ title: REMOTE_TITLE, description: text }]);
  assert.equal(notes.length, 2);
  assert.ok(notes[1]!.includes("You will own the ledger"));
  assert.ok(!notes[1]!.includes("leading platform"));
});

test("pipe and parenthesis suffixes are cut from the title lead", () => {
  const text = `${BOILER} Tech Lead is the role.${LONG_ROLE}`;
  assert.ok(titleCutIndex("Tech Lead | MarTech", text) > 0);
  assert.ok(titleCutIndex("Tech Lead (Lider Tecnico)", text) > 0);
});

test("a title that appears only near the end strips nothing (catches a missing position bound)", () => {
  const text = `${BOILER} ${"We build payment systems for businesses. ".repeat(20)}Staff Software Engineer`;
  assert.equal(titleCutIndex("Staff Software Engineer", text), -1);
  const [note] = buildPostingNotes([{ title: "Staff Software Engineer", description: text }]);
  assert.ok(note!.includes("leading platform"));
  assert.ok(!note!.startsWith("Company context"));
});

test("a title that does not appear strips nothing", () => {
  const notes = buildPostingNotes([{ title: "Staff Data Engineer", description: BOILER }]);
  assert.equal(notes.length, 1);
  assert.ok(notes[0]!.includes("leading platform"));
});

test("a description starting with the title has no company context and loses nothing (catches a cut at position 0)", () => {
  const notes = buildPostingNotes([{ title: "Staff Data Engineer", description: "Staff Data Engineer is wanted to build pipelines at scale." }]);
  assert.deepEqual(notes, ["Staff Data Engineer: is wanted to build pipelines at scale."]);
});

test("a one-word title lead is too generic to cut on", () => {
  assert.equal(titleCutIndex("Engineer", `${BOILER} Engineer wanted.`), -1);
});

test("title boundary and common-prefix boundary agree on the same texts (catches either heuristic drifting)", () => {
  const texts = ads.map((a) => `${BOILER}\n\n${a.title}\n${a.description!.slice(BOILER.length)}`.replace(/\s+/g, " ").trim());
  const prefixCut = sharedWordPrefixLength(texts);
  assert.ok(prefixCut >= MIN_SHARED_PREFIX_CHARS);
  texts.forEach((t, i) => assert.equal(titleCutIndex(ads[i]!.title, t), prefixCut));
});

test("a company with no descriptions degrades to no notes (today's behaviour)", async () => {
  assert.deepEqual(await loadPostingNotes(async () => [{ title: "A", description: null }, { title: "B", description: null }]), []);
});

const TECH_TITLE = "Tech Lead \u2014 MarTech (L\u00edder T\u00e9cnico \u2014 MarTech) - Remote First";

test("a body that starts with a title carrying a suffix is not printed twice (catches the dedupe on the first dash only)", () => {
  const t1 = `${BOILER} Staff Software Engineer \u2013 Clara's Payments Tribe builds the engine.${LONG_ROLE}`;
  const t2 = `${BOILER} Tech Lead \u2014 MarTech MarTech is the team that owns acquisition.${LONG_ROLE}`;
  const notes = buildPostingNotes([
    { title: REMOTE_TITLE, description: t1 },
    { title: TECH_TITLE, description: t2 },
  ]);
  assert.equal(notes.length, 3);
  assert.ok(notes[1]!.startsWith("Staff Software Engineer  \u2013 Remote First: Clara's Payments Tribe".replace("  ", " ")), notes[1]);
  assert.ok(!notes[1]!.includes("\u2013 Clara's"), notes[1]);
  assert.ok(notes[2]!.includes(": MarTech is the team"), notes[2]);
  assert.ok(!notes[2]!.includes("MarTech MarTech"), notes[2]);
});

test("a one-word coincidence with the title is not stripped (catches dropping the 2-token floor)", () => {
  const notes = buildPostingNotes([
    { title: "Senior Engineer", description: `${BOILER} Senior leaders here are hands-on.${LONG_ROLE}` },
    { title: "Other Role", description: `${BOILER} Different work.${LONG_ROLE}` },
  ]);
  assert.ok(notes[1]!.startsWith("Senior Engineer: Senior leaders here"), notes[1]);
});

test("one outlier ad does not cancel the strip for the others (catches an all-must-agree prefix)", () => {
  const outlier = { title: "Outlier", description: `Totally different template. ${"We build other things entirely. ".repeat(30)}` };
  const notes = buildPostingNotes([ads[0]!, outlier, ads[1]!, { title: "Third", description: `${BOILER} Third role is about growth.${LONG_ROLE}` }]);
  assert.equal(notes.filter((n) => n.includes("leading platform")).length, 1);
  assert.ok(notes[0]!.startsWith("Company context:"));
  assert.ok(notes.some((n) => n.startsWith("Third: role is about growth")));
  const o = notes.find((n) => n.startsWith("Outlier:"))!;
  assert.ok(o.includes("Totally different template"), o);
});

test("no group of 2+ reaches the threshold: nothing stripped, no context note (catches a group formed below 200)", () => {
  // Each pair shares a 100-char opening (under the 200 threshold) and then diverges.
  const open = "We are a payments company with a small team that values clear writing and steady delivery of work ";
  const mk = (t: string, i: number) => ({ title: `T${i}`, description: `${open}${t} ${"unique text ".repeat(40)} ${i}` });
  const notes = buildPostingNotes([mk("Alpha", 1), mk("Beta", 2), mk("Gamma", 3)]);
  assert.equal(notes.length, 3);
  assert.ok(!notes.some((n) => n.startsWith("Company context")));
});

test("identical ads (same role in two cities) land in role notes, not company context, and no empty note (catches an unbounded prefix)", () => {
  const same = "We are hiring a Staff Engineer to own the ledger and reconciliation engine. ".repeat(6);
  const notes = buildPostingNotes([
    { title: "Staff Engineer", description: same },
    { title: "Staff Engineer", description: same },
  ]);
  assert.equal(notes.length, 2);
  assert.ok(!notes.some((n) => n.startsWith("Company context")));
  assert.ok(notes.every((n) => n.includes("reconciliation engine") && n.length > 0));
});

test("a posting with no title and no usable remainder never yields an empty note (catches a bare '- ')", () => {
  const same = "We are hiring a Staff Engineer to own the ledger. ".repeat(8);
  const notes = buildPostingNotes([{ title: "", description: same }, { title: "", description: same }]);
  assert.ok(notes.every((n) => n.trim() !== ""));
});
