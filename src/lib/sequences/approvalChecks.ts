/** Content checks that run at approval time. Pure. */
import { bannedTermsInBody } from "@/lib/outreach/subjectRules";
import { ustedMarkersInBody } from "@/lib/outreach/addressFormRule";
import { timeframeClaimsInBody } from "@/lib/outreach/payrollConversionRule";
import { wrongRegisterMarkersInBody } from "@/lib/outreach/spanishRegisterRule";
import { parseRegisterChoice } from "./spanishRegister";
import { splitFooter } from "./complianceFooter";
import type { ComplianceConfig } from "./config";

export type SubjectCheck = { ok: true } | { ok: false; reason: "reply_prefix_subject"; explanation: string };

// A cold step 1 that opens with "Re:" or "Fwd:" fakes an existing conversation; it must never be approved.
const FAKE_THREAD_PREFIX = /^\s*(re|fwd?)\s*:/i;

export function checkStep1Subject(subject: string): SubjectCheck {
  if (!FAKE_THREAD_PREFIX.test(subject)) return { ok: true };
  return {
    ok: false,
    reason: "reply_prefix_subject",
    explanation: 'A first email cannot start with "Re:" or "Fwd:" because it pretends to continue a conversation that never happened. Rewrite the subject.',
  };
}

/**
 * The refusal for a body carrying banned vendor vocabulary. The reason carries the offending terms after the colon so the
 * one string that already travels to the screen (reasonText) can name them; the dictionary entry is keyed by the prefix.
 */
export const BANNED_VOCABULARY_KEY = "banned_vocabulary";
export type BannedVocabularyReason = `${typeof BANNED_VOCABULARY_KEY}:${string}`;
export const bannedVocabularyReason = (terms: readonly string[]): BannedVocabularyReason => `${BANNED_VOCABULARY_KEY}:${terms.join(", ")}`;
/** The terms named in a reason built by bannedVocabularyReason; null for any other reason. */
export const parseBannedVocabularyReason = (reason: string): string | null => (reason.startsWith(`${BANNED_VOCABULARY_KEY}:`) ? reason.slice(BANNED_VOCABULARY_KEY.length + 1) : null);

export type BodyCheck = { ok: true } | { ok: false; reason: BannedVocabularyReason; terms: string[] };

/**
 * Step 1 and step 2 alike: a reminder inherits its subject but has its own body. The compliance footer is cut off with the
 * one splitter the system already has (it legitimately holds an address and opt-out text); a body with no footer is checked
 * whole, and is refused for the missing footer anyway.
 */
export function checkBodyVocabulary(body: string, config: ComplianceConfig, companyNames: readonly (string | null | undefined)[] = []): BodyCheck {
  const message = splitFooter(body, config)?.message ?? body;
  const terms = bannedTermsInBody(message, companyNames);
  return terms.length ? { ok: false, reason: bannedVocabularyReason(terms), terms } : { ok: true };
}

export type AddressFormCheck = { ok: true } | { ok: false; reason: "usted_address_form"; markers: string[] };

/**
 * Spanish bodies address the reader as tú (see addressFormRule.ts for the measurement behind that and for why the
 * marker list is narrow). This is the net under the generation-time retry: a body that still carries an usted marker is
 * KEPT at generation rather than discarded, so that it costs no hiring signal, and is stopped here instead — the BD
 * rewrites the line through the ordinary draft edit and approves.
 *
 * The footer is cut with the same splitter checkBodyVocabulary uses: it is appended after generation and is not the
 * model's prose. A null `language` is NOT checked, matching the rule the wrong-language check already follows for the
 * rows stored before the column existed: unknown is not evidence of a defect.
 */
export function checkBodyAddressForm(body: string, language: string | null, config: ComplianceConfig): AddressFormCheck {
  if (language !== "es") return { ok: true };
  const message = splitFooter(body, config)?.message ?? body;
  const markers = ustedMarkersInBody(message);
  return markers.length ? { ok: false, reason: "usted_address_form", markers } : { ok: true };
}

/** The refusal for a stored draft written in the wrong register; the reason carries the forms after the colon, like timeframe_stated. */
export const WRONG_REGISTER_KEY = "wrong_register";
export type WrongRegisterReason = `${typeof WRONG_REGISTER_KEY}:${string}`;
export const wrongRegisterReason = (forms: readonly string[]): WrongRegisterReason => `${WRONG_REGISTER_KEY}:${forms.join(", ")}`;
/** The forms named in a reason built by wrongRegisterReason; null for any other reason. */
export const parseWrongRegisterReason = (reason: string): string | null => (reason.startsWith(`${WRONG_REGISTER_KEY}:`) ? reason.slice(WRONG_REGISTER_KEY.length + 1) : null);

export type RegisterCheck = { ok: true } | { ok: false; reason: WrongRegisterReason; forms: string[] };

/**
 * A stored draft whose body contradicts the register it was WRITTEN for. This is the other half of the generation-time
 * check, and the half that makes it safe: generation retries and then LOGS AND KEEPS a wrong register rather than
 * refusing, because on the automatic path a refusal permanently spends the company's hiring signal for 30 days. That
 * trade is only defensible because this refuses the same body, so nothing ships while it is wrong. Delete this and the
 * generation-time log becomes the log-and-return that let 81.5% of live subjects break their rule unnoticed.
 *
 * JUDGED AGAINST THE DRAFT'S OWN STORED REGISTER, never against the contact's country today. A draft was asked to be
 * written one way; re-resolving at approval would let an edit to the person's country retroactively refuse a draft that
 * was correct when it was written. `sequence_draft.register` exists for exactly this, and defaults to 'neutral', which
 * is true of every row stored before it.
 *
 * It also catches what generation never saw: a BD can edit a stored draft, and an edit is otherwise unchecked.
 *
 * THE FOOTER MUST BE SPLIT OFF, and here that is load-bearing rather than tidy: a RETIRED opt-out sentence reads "Si
 * prefieres no recibir más correos nuestros", and `prefieres` is a tuteo marker. 17 of the 91 stored drafts still carry
 * it, so without the split a correct voseo body would be refused for its own boilerplate.
 */
export function checkRegister(body: string, language: string | null, register: string | null, config: ComplianceConfig): RegisterCheck {
  if (language !== "es") return { ok: true };
  const asked = parseRegisterChoice(register) ?? "neutral";
  const message = splitFooter(body, config)?.message ?? body;
  const forms = wrongRegisterMarkersInBody(message, asked);
  return forms.length ? { ok: false, reason: wrongRegisterReason(forms), forms } : { ok: true };
}

/** The refusal for a stored draft that states a period for the payroll offer; the reason carries the fragments after the colon, like banned_vocabulary. */
export const TIMEFRAME_STATED_KEY = "timeframe_stated";
export type TimeframeStatedReason = `${typeof TIMEFRAME_STATED_KEY}:${string}`;
export const timeframeStatedReason = (fragments: readonly string[]): TimeframeStatedReason => `${TIMEFRAME_STATED_KEY}:${fragments.join(", ")}`;
/** The fragments named in a reason built by timeframeStatedReason; null for any other reason. */
export const parseTimeframeStatedReason = (reason: string): string | null => (reason.startsWith(`${TIMEFRAME_STATED_KEY}:`) ? reason.slice(TIMEFRAME_STATED_KEY.length + 1) : null);

export type TimeframeCheck = { ok: true } | { ok: false; reason: TimeframeStatedReason; fragments: string[] };

/**
 * A stated period next to a payroll cue (payrollConversionRule.ts), judged on the STORED text. Generation already refuses what the model
 * writes; this is the net for what it never saw: a BD can edit a draft after generation and an edit is otherwise unchecked.
 *
 * Deliberately NOT gated on the offer having been enabled. If the offer was off, the body should not be talking about moving people onto
 * payroll at all, so a period near that cue is wrong either way, and reading the text alone keeps this independent of the stored flag.
 * It REFUSES, like banned_vocabulary and usted_address_form beside it: a content defect the BD fixes through the ordinary edit, and a
 * surfaced-only warning would let the commitment ship (the offer is a commercial promise, and nothing after approval reads the text).
 *
 * The subject is read as generation reads it; the footer is cut with the same splitter as the checks above. The fragments are accent-stripped
 * and lowercased (timeframeClaimsInBody), which is fine for naming the period back to the BD.
 */
export function checkTimeframeStated(subject: string, body: string, config: ComplianceConfig): TimeframeCheck {
  const message = splitFooter(body, config)?.message ?? body;
  const fragments = [...timeframeClaimsInBody(subject), ...timeframeClaimsInBody(message)];
  return fragments.length ? { ok: false, reason: timeframeStatedReason(fragments), fragments } : { ok: true };
}
