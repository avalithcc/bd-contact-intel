/**
 * Wiring of the job-ad source on the Sequence draft path. The notes seam (loadPersonNotes) is covered in personNotes.test.ts;
 * what is pinned here is WHICH source each caller hands it. The DB-bound modules cannot run in a unit test, so this reads their
 * code (comments stripped, so prose cannot satisfy a match) the way the contacts-screen wiring tests do.
 *
 * The rule: one human on one click gets the fetching fill (about one 4s wait, stored for everyone after); anything looped (cron,
 * batch, multi-member regenerate, scripts) gets the stored-only read, which makes no network call however many members there are.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(__dirname, "..", "..");
const code = (p: string) =>
  readFileSync(join(root, p), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const queries = code("src/lib/sequences/draftQueries.ts");
const actions = code("src/app/(app)/sequences/actions.ts");

test("the draft's notes come through the shared notes binding with the ad source, and the query layer reads no signal table itself", () => {
  assert.match(queries, /signalBodies: await loadPersonNotesLive\(\{ personId: r\.person_id as string, companyKey \}, adSource\)/);
  assert.doesNotMatch(queries, /\bsignal\b/, "draftQueries must not touch the signal table");
});

test("the default source of every draft is the stored-only read, so a loop can never fetch", () => {
  assert.match(queries, /const liveDeps = \(\): DraftDeps => \(\{[^}]*adSource: readStoredPostingDescriptions \}\)/);
  assert.doesNotMatch(queries, /fillCompanyPostingDescriptions/, "the fetching fill must not appear in the query layer at all");
});

test("the read-only preview and the cron's reminder path never fetch", () => {
  assert.match(queries, /input = await memberDraftInput\(bdId, facts\.r, facts\.audience, overrides, [^;]*, readStoredPostingDescriptions, facts\.payrollOffer, facts\.register\);/);
  const release = code("src/lib/sequences/releaseQueries.ts");
  assert.match(release, /generateReminderDraft\(c\.ownerBdId, c\.sequenceId, c\.id\)/, "the release runner passes no deps, so no adSource override");
});

test("nothing under src/lib/sequences or the scripts can reach the fetching fill", () => {
  const files = [
    ...readdirSync(join(root, "src/lib/sequences")).filter((f) => f.endsWith(".ts")).map((f) => `src/lib/sequences/${f}`),
    "scripts/regenerate-stale-drafts.ts",
    "scripts/regenerate-pending-reminders.ts",
    "scripts/seed-outreach-sequence.ts",
  ];
  for (const f of files) assert.doesNotMatch(code(f), /fillCompanyPostingDescriptions/, `${f} must stay stored-only`);
});

test("the single-click actions opt into the fetching fill; the multi-member regenerate only when it is exactly one member", () => {
  assert.match(actions, /const fetchAdSource = \(companyKey: string\) => fillCompanyPostingDescriptions\(companyKey\);/);
  assert.match(actions, /generateMemberDraftRow\(me\.id, sequenceId, memberId, \{ adSource: fetchAdSource \}\)/);
  assert.match(actions, /regenerateDraftSubject\(me\.id, sequenceId, memberId, \{ adSource: fetchAdSource \}/);
  assert.match(actions, /regenerateReminderDraft\(me\.id, sequenceId, memberId, \{ adSource: fetchAdSource \}/);
  assert.match(actions, /regenerateDrafts\(me\.id, sequenceId, memberIds, memberIds\.length === 1 \? \{ adSource: fetchAdSource \} : \{\},/);
  assert.equal((actions.match(/fillCompanyPostingDescriptions/g) ?? []).length, 2, "one import and one binding, nowhere else");
});

test("adSource is never a parameter of a client-callable action", () => {
  assert.doesNotMatch(actions, /export async function \w+\([^)]*adSource/);
  assert.doesNotMatch(actions, /export (const|let) \w*[aA]dSource/);
});
