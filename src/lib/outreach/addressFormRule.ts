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
