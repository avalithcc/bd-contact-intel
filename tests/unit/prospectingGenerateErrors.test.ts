import assert from "node:assert/strict";
import { test } from "node:test";
import { refusalForGenerateError } from "@/lib/prospecting/plan";
import { en } from "@/lib/i18n/dictionaries/en";
import { es } from "@/lib/i18n/dictionaries/es";

test("timeframeStated is a recorded refusal, not a transient failure left unconsumed and retried every run", () => {
  assert.equal(refusalForGenerateError("timeframeStated"), "timeframe_stated");
});

test("the refusals that existed before keep their reason", () => {
  assert.equal(refusalForGenerateError("invalidModelOutput"), "invalid_model_output");
  assert.equal(refusalForGenerateError("bannedVocabulary"), "banned_vocabulary");
});

test("gateway and generation failures stay transient: null means leave the signal for the next run", () => {
  for (const key of ["gatewayNotConfigured", "generationFailed", "runOutOfTime", "notFound"] as const) {
    assert.equal(refusalForGenerateError(key), null, key);
  }
});

test("the timeframe_stated refusal has a label in both dictionaries", () => {
  const label = (d: unknown) => JSON.stringify(d).includes('"timeframe_stated"');
  assert.ok(label(en) && label(es));
});
