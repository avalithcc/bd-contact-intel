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
 * kept. Kept-and-logged (the `usted` choice) is not available here: that choice leans on approval refusing the same
 * body, and no approval check reads this rule yet.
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
  'NEVER state, imply or invent a number of months or any concrete timeframe for the move to payroll. Keep it open ("after some months", "a few months in", and the equivalent in the message language) and leave the specifics for the call. Naming a period is wrong even if it would sound more helpful: the period is deliberately left open and is not yours to fill.',
].join(" ");

// A number directly before a month unit. All text is compared accent-stripped and lowercased (normalizeSubject), so
// "três", "mês" and "meses" are matched as "tres", "mes" and "meses".
const NUMBER_WORDS = [
  // Spanish and Portuguese ("tres", "dos", "dois", "duas" ...). "un"/"una"/"um"/"uma" are deliberately absent, see below.
  "dos", "dois", "duas", "tres", "cuatro", "quatro", "cinco", "seis", "siete", "sete", "ocho", "oito", "nueve", "nove",
  "diez", "dez", "once", "onze", "doce", "doze", "quince", "quinze", "dieciocho", "dezoito", "veinte", "vinte",
  "veinticuatro", "vinte e quatro",
  // English
  "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "fifteen", "eighteen", "twenty",
];

/**
 * `<number> <month unit>`, a one- or two-digit figure or a spelled-out numeral, then "mes/meses/mês" or "month(s)",
 * separated by whitespace or a hyphen ("6-month"). The look-behind refuses a figure glued to a letter or digit.
 * A range ("3 a 6 meses", "between three and six months") is caught through its last bound.
 */
const TIMEFRAME_CLAIM = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:\\d{1,2}|${NUMBER_WORDS.join("|")})(?:\\s+|-)(?:meses|mes|months?)(?![\\p{L}\\p{N}_])`,
  "gu",
);

/**
 * The stated periods present in a body, as written (accent-stripped and lowercased); empty when the body keeps the period
 * open. Language-independent on purpose: the offer can be made in any language, so unlike the usted check this one does
 * not wait for Spanish.
 *
 * Deliberately NARROW: only `<number> <months>`. Every form that collides with something a draft legitimately says is
 * left out, because a false positive rejects a draft that reads perfectly.
 *
 *   minutes   "15 minutos" / "15 minutes" - the closing ask (rule 9). Not a month unit, so it never matches.
 *   counts    "2.000+ desarrolladores", "equipos de 5 personas", a number of roles - no month unit follows.
 *   years     "desde 2011" and "founded in 2011" - a calendar year is not a period. Periods in YEARS ("after two years")
 *             are EXCLUDED too: "10 años de experiencia" is an ordinary claim about a profile and would be refused.
 *   days, weeks  EXCLUDED: "within days" is one of Avalith's own facts and "la semana próxima" is the closing ask. A
 *             conversion stated in weeks or days is a known blind spot.
 *   vague     "unos meses", "algunos meses", "after some months", "a few months", "a couple of months": the intended
 *             wording. No figure, no match.
 *   singular  "un mes", "one month", "um mês": EXCLUDED. "un/one/um" are also the article, and "el primer mes" and "a month
 *             of" appear in unrelated sentences; a spelled-out "one" is rare as a conversion period.
 *   ordinals  "sexto mes", "6th month": EXCLUDED, no figure directly before the unit.
 *   digits glued to a letter ("x12 meses") do not match.
 *
 * subjectRules.ts normalizeSubject is reused (lowercase and accent-stripped, the same normalisation every other body
 * check uses). containsWord is NOT: it matches ONE literal word, and this needs a figure-then-unit pattern, so bending it
 * would mean looping it over every number and unit combination.
 *
 * Fragments are returned accent-stripped, not as written: a stripped string can differ in length from the original, so
 * mapping back to offsets would be a guess. They are for the retry feedback and the log, not for editing.
 *
 * The caller strips the compliance footer first where one is present (the retry loop in generateMessage.ts sees only the
 * model's own prose, so there is none to strip there).
 */
export function timeframeClaimsInBody(text: string): string[] {
  return normalizeSubject(text).match(TIMEFRAME_CLAIM) ?? [];
}
