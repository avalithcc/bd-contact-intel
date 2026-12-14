/**
 * The opening "¿"/"¡" on the LinkedIn DM exit of generateMessage.ts.
 *
 * WHY THIS FILE EXISTS. The prompt asks for the marks for Spanish on BOTH channels (languageInstruction in
 * messagePrompt.ts has no channel condition), the email path repairs a missing one with addSpanishOpeningMarks, and the
 * DM path DELETED every mark it was given - `text.replace(/[¿¡]/g, "")` - behind a comment claiming the prompt asked for
 * that. It had, until the owner reversed it on 2026-11-19. Nothing failed, because no test ever read the DM's text: the
 * nearest tests assert only `r.ok === true`, and one of them even feeds a DM containing "¿Hablamos?" without looking at
 * what comes back.
 *
 * So these tests read the RETURNED MESSAGE, which is the thing a prospect sees.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { runGenerateOutreachMessage } from "@/lib/outreach/generateMessage";
import { CASES } from "./fixtures/messagePromptCases";

type Args = Parameters<typeof runGenerateOutreachMessage>[0];
type Gen = Parameters<typeof runGenerateOutreachMessage>[2];

const dm = CASES["linkedin-es-cold"] as Args;
const dmEn = { ...CASES["linkedin-es-cold"], language: "en" } as Args;

const fake = (text: string) => (async () => ({ text, finishReason: "stop" })) as unknown as Gen;

/** The returned DM text, or the error key when it was refused. Narrowed so a refusal cannot silently pass as "". */
async function dmText(input: Args, modelOutput: string): Promise<string> {
  const r = await runGenerateOutreachMessage(input, 0, fake(modelOutput));
  assert.equal(r.ok, true, `expected the DM to be returned, got ${JSON.stringify(r)}`);
  assert.ok("message" in r, "a returned DM carries its text in `message`");
  return r.message;
}

test("a Spanish DM KEEPS the opening ¿ the model wrote: the mark the prompt asked for is not deleted on the way out", async () => {
  const text = await dmText(dm, "Hola Ana, un gusto saludarte. ¿Tendrías 15 minutos la semana próxima?");
  assert.match(text, /¿Tendrías 15 minutos la semana próxima\?/);
  assert.ok(!text.includes("saludarte. Tendrías"), "the question must not come back stripped of its opening mark");
});

test("a Spanish DM KEEPS the opening ¡ the model wrote", async () => {
  const text = await dmText(dm, "Hola Ana, ¡qué bueno encontrarte! Te escribo por una búsqueda.");
  assert.match(text, /¡qué bueno encontrarte!/);
});

test("a Spanish DM gets a MISSING ¿ repaired, the same net the email body already had", async () => {
  const text = await dmText(dm, "Hola Ana, un gusto saludarte. Tendrías 15 minutos la semana próxima?");
  assert.match(text, /¿Tendrías 15 minutos la semana próxima\?/);
});

test("a Spanish DM with several questions gets every missing mark, and an already-correct one is not doubled", async () => {
  const text = await dmText(dm, "Hola Ana. Te interesa? ¿Lo vemos el martes?");
  assert.match(text, /¿Te interesa\?/);
  assert.match(text, /¿Lo vemos el martes\?/);
  assert.equal((text.match(/¿/g) ?? []).length, 2, "exactly one opening mark per question, never two on the same one");
});

test("an English DM is returned untouched: no mark is added and nothing is stripped", async () => {
  const text = await dmText(dmEn, "Hi Ana, good to meet you. Would 15 minutes next week work?");
  assert.equal(text, "Hi Ana, good to meet you. Would 15 minutes next week work?");
});
