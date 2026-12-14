/**
 * The refusal names the period it refused (mockup state 5), on every surface that can show it. The fragments come from
 * timeframeClaimsInBody and are accent-stripped and lowercased: acceptable for naming a period back, so no attempt is made to map them
 * back to the original text.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { generateErrorText } from "@/lib/outreach/generateErrorText";
import { en } from "@/lib/i18n/dictionaries/en";
import { es } from "@/lib/i18n/dictionaries/es";

test("the refusal copy quotes the fragments in both languages, and the generic keys are untouched", () => {
  const r = { errorKey: "timeframeStated" as const, timeframes: ["seis meses", "6 months"] };
  for (const dict of [es, en]) {
    const text = generateErrorText(dict.outreach.generateMessageErrors, r);
    assert.ok(text.includes("seis meses, 6 months"), text);
    assert.ok(!text.includes("{period}"));
    assert.equal(generateErrorText(dict.outreach.generateMessageErrors, { errorKey: "generationFailed" }), dict.outreach.generateMessageErrors.generationFailed);
  }
});

test("a refusal with no fragments never prints the raw placeholder", () => {
  for (const dict of [es, en]) assert.ok(!generateErrorText(dict.outreach.generateMessageErrors, { errorKey: "timeframeStated" }).includes("{"));
});

test("the single-contact surfaces render the refusal through the helper, not by indexing the dictionary", () => {
  for (const f of ["src/app/(app)/outreach/GenerateMessageButton.tsx", "src/app/(app)/contacts/[id]/GenerateMessageDialog.tsx"]) {
    const text = readFileSync(f, "utf8");
    assert.match(text, /generateErrorText\(/, f);
    assert.doesNotMatch(text, /generateMessageErrors\[state\.errorKey\]/, f);
  }
});
