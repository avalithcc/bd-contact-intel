/**
 * WHICH SECOND PERSON a Spanish outreach body uses - tuteo ("tienes") or voseo ("tenés") - in ONE place: the sentence
 * that tells the model (messagePrompt.ts) and the check that reads what it returned (generateMessage.ts at generation,
 * approvalChecks.ts at approval). Same pairing, and same reason, as addressFormRule.ts and subjectRules.ts: a prompt
 * instruction is a request, not a constraint, so anything that must hold about the output is checked afterwards, from
 * the same constant the instruction was written from.
 *
 * This is a DIFFERENT AXIS from addressFormRule.ts and both apply at once. That module refuses `usted` and `suyo`,
 * which are wrong in either register; this one decides between the two registers that are left. Voseo uses `tu` and
 * `tuyo` exactly as tuteo does, so the usted guard needed no change for this feature.
 *
 * WHY IT EXISTS, BOTH DIRECTIONS.
 *
 *   NEUTRAL. The owner banned voseo in outgoing mail ("es muy muy informal eso. NO lo quiero en ningun correo
 *   saliente"), reversing an earlier decision that kept a Rioplatense voice for LinkedIn DMs. That ban was written
 *   into the prompt (messagePrompt.ts) and into the glossary, and was never CHECKED anywhere: nothing stopped a draft
 *   from going out saying "tenés". The Spanish exemplar could not teach either register, because every second-person
 *   form in it - `proponerte`, `al tuyo`, `tus ingenieros`, `¿Tendrías 15 minutos?` - is identical in tuteo and voseo,
 *   and it contains no second-person present indicative at all. The same shape as the subject rule, which 78.6% of live
 *   subjects broke while it was only ever stated.
 *
 *   VOSEO. The owner reversed the ban again on 2026-12-14, SCOPED: "para gente de ARG esta bien, para otros paises es
 *   mejor el neutral como tenemos hoy". What he had killed was one Rioplatense voice for every DM, which reached
 *   Colombians and Spaniards too; what is scoped here is the 3.004 contacts whose OWN country field says Argentina
 *   (10.7% of 28.062, measured 2026-12-14). To an Argentine reader "¿cómo andás?" is not informal, it is ordinary, and
 *   that scoping is what answers his original objection rather than overriding it.
 *
 * ACCENT-SENSITIVE ON PURPOSE, unlike every other check in this folder. `normalizeSubject` strips diacritics, which is
 * right for banned vocabulary and for `suyo`, and fatal here: for -ar verbs the written accent is the ONLY difference
 * between the two registers ("hablás"/"hablas", "andás"/"andas"), so stripping it collapses exactly the distinction
 * this module exists to make. The text is lowercased and nothing else; `containsWord` is reused as-is, because its
 * Unicode-aware boundaries already handle accented letters - it is `normalizeSubject` that destroys them, not it.
 */
import { containsWord } from "./subjectRules";

/** The two registers a Spanish body can be written in. `usted` is not one of them: addressFormRule.ts refuses it in both. */
export type SpanishRegister = "neutral" | "voseo";

/**
 * ENUMERATED, never matched by suffix. Voseo present indicative of an -ar verb ends in "-ás", and so do `además`,
 * `quizás`, `jamás`, `atrás`, `detrás` and `más`, every one of which belongs in a professional Spanish email. A suffix
 * rule would refuse drafts that read perfectly; a list cannot.
 *
 * Deliberately NARROW, the same discipline as USTED_MARKERS, and for the same reason: a false positive here rejects a
 * draft a native speaker would have sent as it is.
 *
 *   `estás`, `vas`, `das`, `ves`     EXCLUDED - IDENTICAL in both registers (tú estás / vos estás). Not a marker of
 *                                    anything, in either direction.
 *   `sos`                            EXCLUDED - collides with the distress signal and with organisation names that
 *                                    contain it (SOS Children's Villages). It is also far too familiar to appear in
 *                                    this prose, so including it buys nothing and risks a wrong refusal.
 *   `mira`                           EXCLUDED from the tuteo list - identical to the third person ("el equipo mira los
 *                                    datos"), which is ordinary in these bodies.
 *   `cuentas`, `sumas`, `armas`      EXCLUDED from the tuteo list - each is also a common NOUN ("las cuentas", "las
 *                                    armas"), and the noun is likelier than the verb in a sales email.
 *
 * KNOWN COLLISION, accepted: `decís`, `preferís`, `decidís` and `venís` are also the VOSOTROS present, so a body
 * written to a group in Spain would trip the neutral direction. These messages are written to ONE named reader -
 * rule 1 of the prompt - so vosotros has no reason to appear; and the 93 Spain contacts never resolve to voseo, so the
 * other direction cannot reach them. If a vosotros draft ever does trip it, the refusal sends it to a human, which is
 * the safe end of the mistake.
 */
export const VOSEO_MARKERS = [
  // The PRONOUN, which is the clearest marker of all and the reason this check cannot repair. Spanish is pro-drop, so
  // the verbs carry the register most of the time and an explicit pronoun is the loud case: "¿vos tenés tiempo?".
  // `vos` does not match inside `vosotros` - containsWord uses Unicode word boundaries - and `tú` does not match the
  // possessive `tu`, which is correct in BOTH registers, because this check keeps accents where the others strip them.
  "vos",
  "tenés", "podés", "querés", "sabés", "hacés", "volvés", "ponés", "creés", "leés",
  "necesitás", "buscás", "trabajás", "pensás", "manejás", "considerás", "andás", "contás",
  "decís", "preferís", "decidís", "venís",
  "mirá", "fijate", "contame", "decime", "avisame", "escribime",
] as const;

/** The tuteo twins of the list above, in the same order where a twin exists. Refused when voseo is the asked register. */
export const TUTEO_MARKERS = [
  "tú",
  "tienes", "puedes", "quieres", "sabes", "haces", "vuelves", "pones", "crees", "lees",
  "necesitas", "buscas", "trabajas", "piensas", "manejas", "consideras", "andas",
  "dices", "prefieres", "decides", "vienes",
  "fíjate", "cuéntame", "dime", "avísame", "escríbeme",
] as const;

/**
 * The markers in `text` that CONTRADICT the register the draft was asked for, in list order; empty when the body is
 * consistent (or carries no distinguishing form at all, which is the common case and is fine - the exemplar itself has
 * none).
 *
 * STRIP THE FOOTER FIRST, with `splitFooter(body, config)?.message ?? body` - the same line checkTimeframeStated uses.
 * The CURRENT opt-out sentence ("Para no recibir más correos: responde \"baja\" o Preferencias de correo") carries no
 * marker from either list, so a new draft is unaffected; the RETIRED one does - "Si prefieres no recibir más correos
 * nuestros" - and stored drafts written before the rewording still hold it, so at APPROVAL time a correct voseo body
 * would be refused for its own footer. That is not hypothetical in this repo: a measure script quietly stopped
 * recognising 44 stored drafts the last time this sentence changed. Pinned against the retired string in
 * tests/unit/spanishRegisterRule.test.ts.
 *
 * THE FOOTER ITSELF IS TUTEO and is left alone on purpose. "responde \"baja\"" is the tú imperative; voseo would be
 * "respondé". It is excluded from TUTEO_MARKERS anyway, because `responde` is equally the third person ("el equipo
 * responde"). Matching the footer to the register would mean editing a legally required sentence that the opt-out
 * detector matches by EXACT string (optOutPhrases.ts, ALL_OPT_OUT_TEXTS), which is a different change with a different
 * blast radius; one line of boilerplate at the bottom reads as boilerplate.
 */
export function wrongRegisterMarkersInBody(text: string, register: SpanishRegister): string[] {
  const lowered = text.toLowerCase();
  const wrong: readonly string[] = register === "voseo" ? TUTEO_MARKERS : VOSEO_MARKERS;
  return wrong.filter((marker) => containsWord(lowered, marker));
}

/**
 * The sentence appended to the Spanish language instruction (languageInstruction in messagePrompt.ts), naming the same
 * forms the check above refuses so the model is told exactly what will be rejected.
 *
 * The `usted` half lives in ADDRESS_FORM_INSTRUCTION and is appended beside this one in both registers: `tu` and `tuyo`
 * are correct in voseo too, so that sentence did not need a second version.
 *
 * The voseo wording asks for the CONJUGATION and warns off the slang, because the conjugation is what the owner
 * reversed and the slang is what he objected to in the first place ("es muy muy informal eso").
 *
 * IT NAMES THE VERB FORMS AND NOT THE SLANG, on purpose and in that asymmetry. The verb forms must be named: they are
 * what the model has to produce, and they are checked here, so stating them is stating the contract. The slang must
 * NOT be: this folder's documented failure mode is the model copying what the prompt shows over what it says, so a
 * prohibition that spells out "che", "boludo", "laburo" puts those words in the context window of a model being asked
 * to sound Argentine. The neutral instruction has always said "no casual regionalisms or slang" without examples, and
 * REJECTED in tests/unit/messagePromptRegister.test.ts refuses even the literal word "voseo" in a prompt for the same
 * reason. The first draft of this sentence did name them, and that test caught it.
 *
 * NEUTRAL RETURNS THE EMPTY STRING, and that is the whole reason this is a function rather than two constants. The
 * neutral prompt is left BYTE-IDENTICAL: it already says "no casual regionalisms or slang", its exemplar is neutral
 * between the registers, and 25.058 of the 28.062 contacts resolve to it. Adding a sentence there would rewrite the
 * prompt for every one of them to close a gap the owner did not ask about, and would move the golden fixtures with it.
 * The CHECK still covers both directions, because checking costs nothing: `wrongRegisterMarkersInBody` refuses a voseo
 * form in a neutral draft, which is the ban the prompt has stated since 2026-11 and nothing has ever enforced.
 */
export function registerInstruction(register: SpanishRegister): string {
  return register === "voseo"
    ? ' Address the reader with Argentine "vos", consistently: "tenés", "podés", "querés", "andás", and the matching imperatives ("mirá", "contame"). Never mix in the "tú" forms ("tienes", "puedes", "quieres"). The CONJUGATION only: this is still a professional message to someone you have never met, so no Rioplatense slang, no colloquialisms and no diminutives.'
    : "";
}
