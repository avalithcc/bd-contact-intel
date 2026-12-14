/**
 * The "payroll conversion" offer, in ONE place: the facts and the instruction that tell the model (messagePrompt.ts)
 * and the check that reads what it returned (generateMessage.ts). Same pairing, and same reason, as addressFormRule.ts
 * and subjectRules.ts: a prompt instruction is a request, not a constraint, so anything that must hold about the output
 * is checked afterwards from the same constant the instruction was written from.
 *
 * THE OFFER. Avalith places specific individual profiles, and after some months those people can move onto the client's
 * own payroll with no fee. It is a per-draft BD decision (`mayOfferPayrollConversion` in messagePrompt.ts), OFF unless
 * a BD turns it on, and when it is off none of this text reaches the prompt.
 *
 * WHY THE TIMEFRAME IS DELIBERATELY UNSPECIFIED. Owner decision: he does not want anything fixed there, and the vagueness
 * is the hook - "es para que les pique la curiosidad y respondan". A reader who wants the number has to ask for it, and
 * asking is a reply. Do not "helpfully" pin a number, here or in the prompt. The prompt says the period is open AND
 * forbids the model from filling it, because a gap the model is not told to leave open is a gap it fills (see the
 * 15-vs-20-minute incident on closingAskRule in messagePrompt.ts: 11 of 11 drafts followed the rule's number).
 *
 * REFUSED, NOT REPAIRED. repairAddressForm repairs because swapping "suyo" for "tuyo" cannot change what the sentence
 * says. A stated period is the opposite: "a los seis meses pasan a tu nómina" cannot be fixed by deleting "seis meses" -
 * what is left is a broken clause - and cannot be fixed by substituting a vaguer phrase without choosing the wording,
 * which is rewriting, and rewriting is the model's job, not a regex's. So a violation costs a retry that NAMES the
 * fragment, and a draft that still carries one is discarded (generateMessage.ts), never silently edited and never
 * kept. Sequence approval reads this same rule on the STORED text (checkTimeframeStated in approvalChecks.ts, consumed through
 * draftRejectionReason in approvalDecision.ts), so a stated period a BD typed in later is refused too.
 *
 * WHAT IS ENFORCED AND WHAT IS ONLY ASKED. The instruction forbids stating or inventing a period. The check below can
 * only see an EXPLICIT quantity of time (a figure or numeral and a unit, an ordinal month, "a year", "half a year").
 * It cannot see an implication ("pronto", "soon after the pilot", "once they are settled"): that stays prompt-only, which
 * is why the instruction no longer says "imply" - it must not promise a guard that does not exist.
 *
 * WHERE THE GUARANTEE HOLDS. (1) Generation: every path that can build the offer runs timeframeClaimsInBody on what the model
 * returned, with retry and discard. (2) Sequence approval: approving a step 1 or step 2 draft re-checks the stored subject and
 * body whatever the offer flag says, because a BD can edit after generation; an edit clears the approval, so the edited text is
 * checked again. The member's decision and who/when are stored on the Sequence member, and the draft records whether it was
 * written with the offer (sequence_member / sequence_draft offer_payroll_conversion), which is what the reminder inherits.
 *
 * WHERE IT DOES NOT. (a) The three manual surfaces (contact dialog, ReplyDialog, /outreach) have no approval step: the BD reads
 * and sends from their own mailbox, so only the generation check stands there, and text edited in the composer afterwards is
 * not re-checked. Nothing is stored about who enabled the offer on those surfaces either (the "lo habilitaste vos" badge is local
 * UI state); the send itself identifies the BD. (b) Only an EXPLICIT quantity is detected, as described above; an implied
 * timeframe is prompt-only. (c) Nothing re-checks at release time: approval is the last text gate.
 */
import { normalizeSubject } from "./subjectRules";

/**
 * Appended to the company-facts list (AVALITH_PROFILE) when the offer is enabled. Written as a fact in the same register
 * as its neighbours, and with NO number, on purpose (see the docblock).
 */
export const PAYROLL_CONVERSION_FACT =
  "- Avalith places specific individual profiles, and after some months those people can move onto the client's own payroll, with no fee or conversion charge.";

/**
 * Added to rule 4 when the offer is enabled. It does three jobs: permits the offer, makes the rule 4 concession RESOLVE
 * into it (the person does not stay outsourced, they end up on the client's payroll, so the two do not contradict), and
 * forbids naming a period. The prohibition is spelled out with its reason because the model must not read "after some
 * months" as an invitation to be more specific.
 */
export const PAYROLL_CONVERSION_INSTRUCTION = [
  "PAYROLL OFFER (enabled by the sender for this message): you MAY offer that Avalith places specific profiles who, after some months, can move onto their own payroll with no fee. Make it at most once, in plain words, and never in the subject line.",
  "When the CONCESSION above is earned, let it resolve into this offer instead of stopping at a defined workstream: the profile is not something to outsource, and the way Avalith places it is that the person ends up on their payroll rather than staying outsourced. When the concession is NOT earned, skip the concession as rule 4 says and make the offer without that framing.",
  'NEVER state or invent a number of months or any concrete timeframe for the move to payroll. Keep it open ("after some months", "a few months in", and the equivalent in the message language) and leave the specifics for the call. Naming a period is wrong even if it would sound more helpful: the period is deliberately left open and is not yours to fill.',
].join(" ");

// All text is compared accent-stripped and lowercased (normalizeSubject), so "três", "mês", "año" and "meses" are matched
// as "tres", "mes", "ano" and "meses".
//
// SPELLED NUMERALS: 2-20, plus 24, 30, 60 and 90 in Spanish, Portuguese and English. Beyond that a model writes digits
// ("18 meses", "36 months"), and digits are matched up to three figures, so the list only needs the words a model
// actually spells out. "un/una/um/uma/one/a/an" are NOT numerals here; they are handled by SINGULAR below.
const NUMBER_WORDS = [
  "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez", "once", "doce", "trece", "catorce", "quince",
  "dieciseis", "diecisiete", "dieciocho", "diecinueve", "veinte", "veinticuatro", "treinta", "sesenta", "noventa",
  "dois", "duas", "quatro", "sete", "oito", "nove", "dez", "onze", "doze", "treze", "quinze", "dezesseis", "dezessete",
  "dezoito", "dezenove", "vinte e quatro", "vinte", "trinta", "sessenta",
  "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen",
  "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty", "thirty", "sixty", "ninety",
].sort((x, y) => y.length - x.length);

const L = "[\\p{L}\\p{N}_]";
// Hyphen, non-breaking hyphen, figure dash, en dash, em dash, horizontal bar and minus: models and word processors emit
// all of them for "6-month".
const HY = "[\\-\\u2010-\\u2015\\u2212]";
const SEP = `(?:\\s+|${HY}+)`;
// A figure up to three digits with an optional decimal ("6", "1,5"). The look-behind refuses a figure glued to a letter or
// digit ("x12 meses") and the tail of a thousands separator ("2.000 dias" would otherwise match "000 dias").
const FIGURE = "\\d{1,3}(?:[.,]\\d{1,2})?";
const NOT_GLUED = `(?<!${L}|\\d[.,])`;

// Units. Months, years, weeks, days, quarters and semesters in es/pt/en (accent-stripped), plus "mo"/"mos".
const UNITS = "mes(?:es)?|months?|anos?|years?|yrs?|semanas?|weeks?|dias?|days?|trimestres?|quarters?|semestres?|semesters?";
const ABBREVIATIONS = "mos?";
// An English adjective between the figure and the unit ("6 full months"). In es/pt the adjective FOLLOWS the unit
// ("seis meses completos") so the unit is matched without help.
const ADJECTIVE = "(?:full|whole|entire|calendar|working|business|consecutive|straight|solid)";
// Ordinal months, years and weeks: "al sexto mes", "6th month". Days and quarters are left out: "primer dia" and "second
// quarter" are calendar phrases far more often than periods.
const ORDINALS = "primer|primero|primera|segundo|tercer|tercero|cuarto|quinto|sexto|septimo|octavo|noveno|decimo|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|\\d{1,2}(?:st|nd|rd|th|o|a|\u00ba|\u00b0)";

/**
 * Every explicit way of naming a stretch of time, as one pattern with a handful of alternatives. Global but always used
 * through matchAll (which clones it), so there is no lastIndex state to leak between calls.
 *
 *   figure     "6 meses", "after 90 days", "6+ months", "6 mo", "(6) meses", "6 full months", "6-month" (any hyphen)
 *   numeral    "tres meses", "trece meses", "sixty months"
 *   SINGULAR   "un mes", "um mes", "una semana", "one month", "a year", "an year": a stated period like any other. The
 *              earlier version excluded these as article collisions while still flagging the digit "1 mes", which was
 *              inconsistent. They are included now because the check only runs NEAR a payroll cue, where an article
 *              before a time unit is a period far more often than a coincidence. Excluded on purpose: "day" ("one day
 *              they join your payroll" is the vague idiom the prompt wants), quarters (fraction: "a quarter of"), and the
 *              Spanish/Portuguese article form of "a" ("a semana" is "the week" in Portuguese).
 *   half       "medio año", "meio ano", "half a year"
 *   ordinal    "al sexto mes", "6th month", "primer mes"
 *   month N    "mes 6", "month 6". Digits only: "month four developers" would collide with a count.
 */
const TIMEFRAME_CLAIM = new RegExp(
  [
    // figure or numeral + (adjective) + unit
    `${NOT_GLUED}\\(?(?:${FIGURE}|${NUMBER_WORDS.join("|")})\\)?\\+?${SEP}(?:${ADJECTIVE}${SEP})?(?:${UNITS}|${ABBREVIATIONS})(?!${L})`,
    // es/pt singular
    `(?<!${L})(?:un|una|um|uma)${SEP}(?:mes|ano|semana|semestre)(?!${L})`,
    // en singular
    `(?<!${L})(?:one|a|an)${SEP}(?:${ADJECTIVE}${SEP})?(?:month|year|week|semester)(?!${L})`,
    // half a year
    `(?<!${L})(?:medio|meio|half(?:\\s+an?)?)${SEP}(?:ano|year)(?!${L})`,
    // ordinal + month/year/week
    `(?<!${L})(?:${ORDINALS})${SEP}(?:mes|month|ano|year|semana|week)(?!${L})`,
    // "mes 6" / "month 6"
    `(?<!${L})(?:mes|month)\\s+\\d{1,2}(?![\\p{L}\\p{N}_.,])`,
  ].join("|"),
  "gu",
);

/**
 * The words that make a sentence be about the move to payroll, accent-stripped. Built from what the prompt itself can
 * produce ("move onto their own payroll", "ends up on their payroll", "conversion charge") and the common renderings in
 * the message languages: nomina, planilla and plantilla (staff list), planta (Argentine "pasar a planta"), folha (de
 * pagamento), "relacion de dependencia", conversion/convert/convierte.
 */
const PAYROLL_CUE = new RegExp(
  `(?<!${L})(?:nominas?|planillas?|plantillas?|planta|payroll|folha|relacion de dependencia|conversion(?:es)?|convert\\w*|conviert\\w*)(?!${L})`,
  "gu",
);

// Sentence ends: terminal punctuation followed by whitespace or the end ("2.000" and "6.5" are not ends), or a newline.
const SENTENCE_END = /[.!?;]+(?=\s|$)|\n+/g;

/**
 * How far, in characters of the normalised text, a stated period may sit from a payroll cue and still count. A period
 * only counts when it is in the SAME SENTENCE as a cue and no more than this far from it (edge to edge).
 *
 * WHY SCOPED AT ALL. The first version scanned the whole subject and body. A hook that cites an ad ("el contrato es de
 * 12 meses", "6-month contract", "2 meses de prueba") was refused as a payroll period, the retry feedback blamed the
 * payroll offer, and after two retries the BD got `timeframeStated` for a draft that read perfectly. A period unrelated
 * to the payroll move is none of this rule's business.
 *
 * WHY THIS WINDOW. Same sentence, because a period in another sentence is not "the period for the move to payroll"
 * however close it is; and at most 40 characters, because the claims worth catching are tight ("a los 6 meses pasan a tu
 * nómina" is 3 characters apart, "después de 6 meses de trabajo conjunto, pasan a tu nómina" is about 35) while Avalith's
 * placement-speed fact ("en 5 días tenés el equipo") and an ad detail tend to share a long sentence with the offer.
 *   LETS THROUGH: a period 41+ characters from the cue in one sentence, e.g. "el contrato es de 12 meses, y como parte
 *     de lo que hacemos con perfiles senior de backend y datos, a veces pasan a tu nómina". If the model really means
 *     that period for the move, that padded sentence leaks it. The leak is accepted: a refused draft costs a retry and
 *     then a discarded draft, and the owner prefers a rare leak to refusing drafts that read perfectly.
 *   WOULD OTHERWISE REFUSE (whole-text scan or a much wider window): every ad-derived duration in a hook that merely
 *     shares the message with the offer.
 */
export const PAYROLL_CUE_WINDOW = 40;

/**
 * The stated periods in a body that sit near a payroll cue, as written (accent-stripped and lowercased); empty when the
 * body keeps the period open. Language-independent on purpose: the offer can be made in any language, so unlike the
 * usted check this one does not wait for Spanish.
 *
 * Deliberately NARROW. Each of these is left alone, and the test file pins every one:
 *
 *   minutes   "15 minutos" / "15 minutes" - the closing ask (rule 9). Minutes are not a unit here.
 *   counts    "2.000+ desarrolladores", "equipos de 5 personas": no time unit follows.
 *   calendar years  "desde 2011", "founded in 2011": a year is not a period, and a four-digit figure is never one (the
 *             figure is at most three digits).
 *   years, weeks, days  ARE units ("after a year", "after 90 days"), and "10 años de experiencia" would match
 *             `\d{1,2} años`. That is exactly why the check is scoped to a payroll cue rather than dropping years.
 *   placement speed  Avalith's own fact can surface as "en 5 días tenés el equipo": a figure and a day unit, so it MATCHES
 *             the unit pattern. It passes only because it sits in another sentence, or beyond the window, from any
 *             payroll cue. "within days" / "en pocos días" have no figure and never match.
 *   closing ask  "la semana próxima", "next week": no figure or article before the unit.
 *   vague     "unos meses", "algunos meses", "after some months", "a few months", "a couple of months", "algún día": the
 *             intended wording.
 *
 * subjectRules.ts normalizeSubject is reused (lowercase and accent-stripped, the same normalisation every other body
 * check uses). containsWord is NOT: it matches ONE literal word, and this needs a figure-then-unit pattern.
 *
 * Fragments are returned accent-stripped, not as written: a stripped string can differ in length from the original, so
 * mapping back to offsets would be a guess. They are for the retry feedback and the log, not for editing.
 *
 * The caller strips the compliance footer first where one is present (the retry loops in generateMessage.ts see only the
 * model's own prose, so there is none to strip there).
 */
export function timeframeClaimsInBody(text: string): string[] {
  const normalized = normalizeSubject(text);
  const found: string[] = [];
  let start = 0;
  const segments: Array<[number, number]> = [];
  for (const end of normalized.matchAll(SENTENCE_END)) {
    segments.push([start, end.index]);
    start = end.index + end[0].length;
  }
  segments.push([start, normalized.length]);

  for (const [from, to] of segments) {
    const sentence = normalized.slice(from, to);
    const cues = [...sentence.matchAll(PAYROLL_CUE)].map((m) => [m.index, m.index + m[0].length] as const);
    if (cues.length === 0) continue;
    for (const claim of sentence.matchAll(TIMEFRAME_CLAIM)) {
      const cs = claim.index;
      const ce = cs + claim[0].length;
      if (cues.some(([us, ue]) => Math.max(0, us - ce, cs - ue) <= PAYROLL_CUE_WINDOW)) found.push(claim[0]);
    }
  }
  return found;
}
