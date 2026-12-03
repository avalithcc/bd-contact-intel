/**
 * The manual "Generar mensaje" action must feed the model the company's job-ad text, like the automatic producer does.
 * It used to read `signal.data.body`, a LinkedIn-era key that no production signal row carries (0 of 50), so its notes were
 * always empty and the draft was the generic email. The action imports the DB and cannot run in a unit test, so these are
 * source-level pins (the repo's convention for server actions, see tenderAdminGate.test.ts).
 *
 * Mutation caught: reverting `signalBodies` to the `signal` SELECT + `.data.body` map turns the first three tests red.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const SRC = readFileSync(join(__dirname, "..", "..", "src/app/(app)/contacts/messageActions.ts"), "utf8");
// Code only: the explanatory comments legitimately mention the old read.
const CODE = SRC.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

test("signalBodies is built from the company's postings through fillCompanyPostingDescriptions, guarded by companyKey", () => {
  assert.match(
    CODE,
    /const companyKey = row\.companyKey;\s*const signalBodies = companyKey\s*\?\s*await loadPostingNotes\(\(\) => fillCompanyPostingDescriptions\(companyKey\)\)\s*:\s*\[\];/,
  );
});

test("the signal table and its `.data.body` key are no longer read", () => {
  assert.doesNotMatch(CODE, /\bsignal\b/);
  assert.doesNotMatch(CODE, /body\?:\s*string/);
});

test("the stored-only read is not used: the manual path has no prefill step, so it would return empty notes", () => {
  assert.doesNotMatch(CODE, /readStoredPostingDescriptions/);
});
