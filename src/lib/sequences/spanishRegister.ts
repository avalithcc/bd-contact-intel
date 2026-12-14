/**
 * WHICH REGISTER a draft gets, resolved: the contact's own country decides, a BD can override it on one member, and the
 * answer is stamped on the draft so approval judges it against what was asked for.
 *
 * THE RULE, in the owner's words (2026-12-14): "prendemos si el pais es ARG". Three things that rule deliberately is
 * NOT, each measured on 2026-12-14 over the 28.062 live persons:
 *
 *   NOT the company's country. 523 contacts say Argentina while their employer says something else, and a
 *   company-country rule would write to all 523 in neutral - or in English. That mistake has already been made here:
 *   one country field on a multinational decided the language of 357 contacts wrongly.
 *
 *   NOT the audience chain's answer. `explainComplianceAudience` falls through person -> colleagues -> company ->
 *   postings -> phone, and every link after the first is about somewhere ELSE: a roster consensus, an employer's filing,
 *   a hiring market. Only `person_country` is evidence about the person being written to. So the 2.168 contacts with no
 *   own country at an Argentine company stay neutral, on purpose, and the BD can override any one of them.
 *
 *   NOT a guess from the phone. A +54 number is the person's own, and tempting, but the owner's rule says country, the
 *   phone link exists to pick a legal footer when nothing else is known, and a register is not worth inferring from a
 *   number that may be a company switchboard.
 *
 * ONE HOUSE ONLY: Argentina. Uruguay and Paraguay vose too, and are left out because the owner scoped the reversal to
 * Argentina and because voseo is not uniform across them. A BD puts a Uruguayan in voseo with one click, which is state
 * 4 of the approved mockup and is why the override exists.
 */
import type { AudienceReason } from "@/lib/sequences/complianceAudience";
import type { SpanishRegister } from "@/lib/outreach/spanishRegisterRule";

/** The one country whose own contacts are written to in voseo, as an ISO-3166 alpha-2 code. */
export const VOSEO_ISO = "AR";

/**
 * The register the SYSTEM resolves for a contact, before any BD override: voseo only when the audience chain decided on
 * the PERSON's own country and that country is Argentina.
 *
 * Takes the chain's own answer rather than a raw country string, so this cannot disagree with the reason the card
 * prints: the screen says "por el país de Mariano (Argentina)" because the chain said `person_country`, and this reads
 * the same two values. Passing the country alone would let the two drift the moment the chain changes.
 */
export function resolvedRegister(reason: AudienceReason | null, iso: string | null): SpanishRegister {
  return reason === "person_country" && iso === VOSEO_ISO ? "voseo" : "neutral";
}

/** A BD's stored choice, as it comes off the member row: free text in the DB, so anything else is treated as unset. */
export function parseRegisterChoice(stored: string | null | undefined): SpanishRegister | null {
  return stored === "voseo" || stored === "neutral" ? stored : null;
}

export interface RegisterDecision {
  readonly register: SpanishRegister;
  /** `chosen` when a BD overrode it, `resolved` when the contact's own country decided. Drives the "elegido" badge. */
  readonly source: "chosen" | "resolved";
  /** What the system would say without the override, so the card can offer "volver a {baseline}". */
  readonly baseline: SpanishRegister;
}

/**
 * The register a draft will be written in. A BD's choice wins; otherwise the contact's own country decides.
 *
 * ENGLISH AND PORTUGUESE ARE NOT HANDLED HERE, on purpose. Voseo is a Spanish question, and the prompt builder already
 * resolves any non-Spanish language back to neutral (messagePrompt.ts), so a second language gate here would be a
 * second place to keep in step. The card hides the control instead of disabling it: a register toggle on an English
 * draft means nothing, and an inert control only invites a click.
 */
export function registerFor(input: {
  readonly reason: AudienceReason | null;
  readonly iso: string | null;
  readonly choice: string | null | undefined;
}): RegisterDecision {
  const baseline = resolvedRegister(input.reason, input.iso);
  const chosen = parseRegisterChoice(input.choice);
  // A stored choice reports `chosen` EVEN WHEN IT EQUALS the baseline, which is what resolveDraftLanguage does and the
  // reason this is not written the other way. Keeping a redundant choice from being stored at all is the CLICK's job
  // (registerPick, the mirror of languagePick): clicking the register the system already resolves CLEARS the override
  // instead of writing it. Deciding it here as well would be the same rule in two places, and a rule in two places is a
  // rule no single mutation can fail - the shape that made the timeframe guard untestable.
  return chosen ? { register: chosen, source: "chosen", baseline } : { register: baseline, source: "resolved", baseline };
}

/**
 * What a click on the register control should DO: set the override, or clear it because the clicked value is what the
 * system resolves anyway. The mirror of languagePick, and the only place that decides a choice is redundant.
 */
export function registerPick(decision: RegisterDecision, clicked: SpanishRegister): { kind: "set"; register: SpanishRegister } | { kind: "reset" } | { kind: "noop" } {
  if (clicked === decision.register && decision.source === "resolved") return { kind: "noop" };
  return clicked === decision.baseline ? { kind: "reset" } : { kind: "set", register: clicked };
}
