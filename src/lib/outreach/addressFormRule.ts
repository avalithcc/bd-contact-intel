/**
 * The address form every Spanish outreach BODY uses, in ONE place: the sentence that tells the model
 * (messagePrompt.ts) and the check that reads what it returned (generateMessage.ts at generation, approvalChecks.ts at
 * approval). That pairing is the whole point of this module, and it is the same reason subjectRules.ts exists: a prompt
 * instruction is a request, not a constraint, so anything that must hold about the output is checked afterwards, from
 * the same constant the instruction was written from.
 *
 * WHY IT EXISTS. The Spanish instruction said "neutral, professional Spanish: standard verb forms, no casual
 * regionalisms or slang" and never said WHICH second person to use. The draft the automatic path wrote for a Chilean
 * CEO on 2026-12-11 used both inside four lines - "integramos ingenieros senior a equipos como el suyo" (usted) and
 * "¿Tendrías 15 minutos la semana próxima?" (tú) - and was already waiting in the approval queue when it was found.
 * Mixing the two is the most visible mistake a native reader can be handed in a cold email.
 *
 * WHY "TÚ" AND NOT "USTED". Measured, not chosen: of the 44 Spanish drafts stored on 2026-12-11, 30 addressed the
 * reader as tú, 0 as usted, and 1 mixed them. The house register already WAS tú; it had simply never been written
 * down, which is why one draft could drift without anything noticing. Reversing it is this constant and its sentence -
 * the check reads the same list whichever way it points.
 *
 * Tuteo is not voseo. The standing rule against voseo in outgoing mail ("es muy muy informal eso. NO lo quiero en
 * ningun correo saliente") is about "tenés"/"podés"; "tienes"/"podrías" is neutral Latin American Spanish and is what
 * these drafts already use.
 */
import { normalizeSubject, containsWord } from "./subjectRules";

/**
 * The sentence appended to the Spanish language instruction (languageInstruction in messagePrompt.ts). It names the
 * same two markers the check below refuses, so the model is told exactly what will be rejected.
 */
export const ADDRESS_FORM_INSTRUCTION =
  'Address the reader as "tú" all the way through, and never switch: not "usted", and not the possessive "suyo"/"suya" for something that belongs to them - write "tu equipo", "el tuyo". Using both forms in one message is the most visible mistake a native reader can be handed.';

/**
 * The usted address markers refused in a Spanish body. Deliberately NARROW: every form that collides with another
 * person is left out, because a false positive here rejects a draft that reads perfectly.
 *
 *   `ustedes`                      EXCLUDED - it is the ordinary plural of "tú" everywhere in Latin America, not an
 *                                  usted marker at all. The first pass at this check flagged a November draft for it;
 *                                  that draft was correct, and the count it produced was wrong.
 *   `su` / `sus`                   EXCLUDED - third-person possessive far more often than an address form here
 *                                  ("Fintual y su CEO", "la empresa y sus dos búsquedas abiertas").
 *   `le` / `les`                   EXCLUDED - third-person indirect object ("le escribí a Pedro").
 *   `tiene`, `puede`, `quiere`     EXCLUDED - identical to the third person ("la empresa tiene dos búsquedas").
 *   `tendría`, `podría`, `gustaría` EXCLUDED - identical to the FIRST-person conditional ("yo podría mostrarte").
 *
 * What is left is unambiguous in a message written to one reader. The excluded verb forms are the known blind spot: a
 * "¿Tendría quince minutos?" carrying no pronoun and no possessive passes this check. That is accepted on purpose -
 * this is a floor that cannot be argued with, and ADDRESS_FORM_INSTRUCTION is what reaches for the rest. Widening it to
 * those forms needs a parser, not a longer list, because the same strings are the first person.
 */
export const USTED_MARKERS = ["usted", "suyo", "suya", "suyos", "suyas"] as const;

/**
 * The usted markers present in a Spanish body, in list order; empty when the body is consistently tú (or carries no
 * second-person marker at all, which is also fine - several drafts address no one directly).
 *
 * The caller strips the compliance footer first, exactly as checkBodyVocabulary does: the footer is appended after
 * generation and is not the model's prose. Matched as whole words on the accent-stripped text, so "suyas" is found and
 * "suyo" is not found inside another word.
 */
export function ustedMarkersInBody(text: string): string[] {
  const normalized = normalizeSubject(text);
  return USTED_MARKERS.filter((marker) => containsWord(normalized, marker));
}

/**
 * suyo | suya | suyos | suyas, as whole words. ASCII throughout, so JS word boundaries are safe here.
 *
 * The lookbehind skips the two Spanish IDIOMS where the word is not an address form at all: "lo suyo" (their own
 * thing) and "de suyo" (by its nature). Repairing those changes what the sentence says instead of who it addresses,
 * and the base check still REFUSES them, so they reach a human rather than being guessed at.
 */
const USTED_POSSESSIVE = /(?<!\b(?:lo|de)\s)\bsuy([oa]s?)\b/gi;

/**
 * Swaps the usted POSSESSIVES for their tú forms, and nothing else. Applied to every Spanish draft on both exits of the
 * generation retry (withSpanishMarks in generateMessage.ts), so the model's own slip never reaches a person.
 *
 * REPAIRED RATHER THAN REFUSED, which is the same call addSpanishOpeningMarks already makes for the missing "¿": the
 * substitution cannot change what the sentence says. "equipos como el suyo" and "equipos como el tuyo" are the same
 * claim about the same team. The owner asked for exactly this on 2026-12-11 - "si ya me decís lo que tengo que
 * cambiar... hacelo directo" - and he is right: a refusal that names the fix should have applied it.
 *
 * `usted` ITSELF IS DELIBERATELY NOT REPAIRED, and that is why the refusal still exists. Dropping the pronoun leaves
 * the verb behind in the wrong person - "¿Tendría usted quince minutos?" becomes "¿Tendría quince minutos?", which
 * reads as the first person - and conjugating it is not a substitution, it is rewriting. A draft carrying `usted`
 * keeps going to a human, who sees the message naming it.
 *
 * Case is preserved so a sentence-initial "Suyo" does not come back lowercase. ALL CAPS is its own branch: the first
 * version wrote "SUYO" as "TuyO", because it copied only the first letter's case and left the captured tail as it was.
 * The check did not catch it either - `normalizeSubject` lowercases, so the mojibake passed every guard, including the
 * equal-length one. Found by review before it shipped.
 */
export function repairAddressForm(text: string): string {
  return text.replace(USTED_POSSESSIVE, (match: string, tail: string) =>
    match === match.toUpperCase() ? `TUY${tail.toUpperCase()}` : `${match[0] === "S" ? "T" : "t"}uy${tail}`,
  );
}
