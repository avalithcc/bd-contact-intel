/**
 * The ONE place the language of a Sequence draft is decided, and the only function the drafting code may use to build
 * generator input. The live generator (runGenerateOutreachMessage) writes Spanish unless told "en"
 * (DEFAULT_MESSAGE_LANGUAGE is "es"), so the language may never be an incidental caller argument: it is the `language`
 * field of the recipient's compliance audience (complianceAudience.ts), UNLESS a person said otherwise: a one-off choice for
 * this member (sequence_member.draft_language, with who and when) or the contact's preferred language (person.preferred_language).
 * Both are recorded facts, read by the drafting code and handed in through the distinct, typed `overrides` parameter; never smuggled inside
 * `args` (SequenceDraftInputArgs still omits `language`), so a forgotten or forged value cannot draft a US contact in Spanish.
 * Address and language are two fields of ONE resolution, not one value read twice, so neither can be inferred from the
 * other: a Mexican contact is Spanish AND under the Miami address. A choice changes the language and NOTHING ELSE: the
 * address always comes from the audience, because it is the CAN-SPAM address of the entity nearest the recipient and is
 * not editorial (resolveDraftCompliance). An audience of null (no location signal, or an embargoed jurisdiction) yields no
 * input at all whatever was chosen: the member is held, and a language cannot unblock a missing address.
 *
 * tests/unit/sequencesDraftLanguageGuard.test.ts fails the build if any other file under src/lib/sequences or the
 * sequence actions reaches the generator or the prompt builders. Pure: no DB. The prompt (buildOutreachMessagePrompt)
 * is reused untouched, so its anti-hallucination and prompt-injection rules apply to Sequence drafts as everywhere.
 */
import type { AudienceLanguage, ComplianceAddress, ComplianceAudience } from "@/lib/sequences/complianceAudience";
import { resolveDraftLanguage, type DraftLanguageOverrides } from "@/lib/sequences/languageChoice";
import type { MessageLanguage } from "@/lib/outreach/messageLanguage";
import type { BuildOutreachMessagePromptInput, OutreachPurpose } from "@/lib/outreach/messagePrompt";
import { extractOutreachSignals, type OutreachSignal } from "@/lib/outreach/messageSignals";
import { buildPersonMessageInput, type BuildPersonMessageInputArgs } from "@/lib/outreach/personMessageInput";
import { NO_PAYROLL_OFFER, resolvePayrollOffer, type PayrollOfferFacts } from "@/lib/sequences/payrollOffer";
import type { AudienceReason } from "@/lib/sequences/complianceAudience";
import type { SpanishRegister } from "@/lib/outreach/spanishRegisterRule";
import { registerFor } from "@/lib/sequences/spanishRegister";

// `mayOfferPayrollConversion` is omitted for the same reason as `language`: it is resolved here from recorded facts (payrollOffer.ts), never passed in.
export type SequenceDraftInputArgs = Omit<BuildPersonMessageInputArgs, "language" | "channel" | "mayOfferPayrollConversion" | "register">;

/**
 * The recorded facts the register is resolved from, the register's counterpart of `PayrollOfferFacts`: the audience chain's own answer
 * (`reason`, `iso`), the member's stored override (`choice`, free text in the DB) and, for a reminder, the register step 1 was written in.
 * Never a resolved register: a caller cannot hand the builder "voseo".
 */
export interface RegisterFacts {
  readonly reason: AudienceReason | null;
  readonly iso: string | null;
  readonly choice: string | null;
  readonly step1Register?: SpanishRegister | null;
}
/** Nothing recorded: the register is neutral. */
export const NO_REGISTER_FACTS: RegisterFacts = { reason: null, iso: null, choice: null };

/**
 * The register a draft is written in, for the prompt AND for the value stamped on the draft row, so the two cannot differ. A step 2
 * reminder keeps the register of the step 1 draft it threads onto (the same rule the language follows, pinToStep1): a thread must not
 * switch from "vos" to "tú" because the BD changed an override in between. With no step 1 record the resolver decides as for step 1.
 */
export function resolveDraftRegister(purpose: OutreachPurpose, facts: RegisterFacts): SpanishRegister {
  if (purpose === "reminder" && facts.step1Register) return facts.step1Register;
  return registerFor(facts).register;
}

/**
 * The address and language a draft is composed with. The address is ALWAYS the audience's; the language comes from
 * resolveDraftLanguage (languageChoice.ts): the member's one-off choice, else the contact's preferred language, else the
 * audience's. Null when the contact has no audience (a HOLD): no language, one-off or preferred, can unblock it.
 */
export function resolveDraftCompliance(
  audience: ComplianceAudience | null,
  overrides: DraftLanguageOverrides,
): { address: ComplianceAddress; language: AudienceLanguage } | null {
  if (!audience) return null;
  return { address: audience.address, language: resolveDraftLanguage(audience.language, overrides)!.language };
}

/**
 * Null when the contact has no audience: the caller must hold the member instead of generating. `purpose` picks
 * the first email or the step 2 reminder; it never touches the language. `overrides` are the recorded human statements about
 * the language (the member's one-off choice and the contact's preferred language), never a per-call preference.
 * `payrollOffer` is the stored record of the payroll-conversion decision (member and step 1 draft); the builder resolves it for `purpose`,
 * so a reminder inherits step 1's and nothing can switch the offer on by passing a boolean. Default: never decided, which is OFF.
 * `registerFacts` is the same idea for the Spanish register (tuteo / voseo); default: nothing recorded, which is neutral.
 */
export function buildSequenceDraftInput(
  args: SequenceDraftInputArgs,
  audience: ComplianceAudience | null,
  purpose: OutreachPurpose = "first",
  overrides: DraftLanguageOverrides = {},
  signatureFollows = false,
  payrollOffer: PayrollOfferFacts = NO_PAYROLL_OFFER,
  registerFacts: RegisterFacts = NO_REGISTER_FACTS,
): BuildOutreachMessagePromptInput | null {
  const compliance = resolveDraftCompliance(audience, overrides);
  if (!compliance) return null;
  const { language } = compliance;
  // Spread first so a stray `language`/`channel` on the args can never win; `signatureFollows` is set after the spread for the same reason.
  const mayOfferPayrollConversion = resolvePayrollOffer(purpose, payrollOffer).enabled;
  const register = resolveDraftRegister(purpose, registerFacts);
  return { ...buildPersonMessageInput({ ...args, language, channel: "email", mayOfferPayrollConversion, register }), purpose, signatureFollows };
}

/** The "Señales usadas" chips, derived from the SAME input the generator gets and never from model output. */
export function draftSignals(input: BuildOutreachMessagePromptInput): OutreachSignal[] {
  return extractOutreachSignals(input);
}

/** Sign-off identity, in the draft's own language. Only the owner has a title on file. */
export function senderIdentity(
  name: string,
  language: MessageLanguage,
): { senderName: string; senderTitle: string | undefined } {
  const senderName = name.trim() || "Cristian Civita";
  if (senderName !== "Cristian Civita") return { senderName, senderTitle: undefined };
  return { senderName, senderTitle: language === "es" ? "COO de Avalith" : "COO at Avalith" };
}
