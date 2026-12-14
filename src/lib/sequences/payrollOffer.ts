/**
 * Whether a Sequence draft may offer the move to the client's payroll (payrollConversionRule.ts), decided from RECORDED facts only.
 * Same shape as the language decision (languageChoice.ts / languageMismatch.ts pinToStep1): a person's choice is stored with who and
 * when, a pure resolver reads it, and nothing downstream accepts a raw boolean from a caller.
 *
 *   step 1    follows the MEMBER's recorded choice (sequence_member.offer_payroll_conversion).
 *   reminder  follows the STEP 1 DRAFT's record (sequence_draft.offer_payroll_conversion), never the member's current choice. The release
 *             cron writes the reminder with nobody present, so it may only carry forward what a person chose for the first email: a
 *             member switched on after step 1 went out must not make the cron start an offer mid-thread, and one switched off after
 *             must not make it drop one.
 *
 * NULL ("never decided"), false, and a draft stored before the column existed all resolve to OFF, with no attribution.
 * Pure: no DB, never mutates its input, returns new objects.
 */
import type { OutreachPurpose } from "@/lib/outreach/messagePrompt";
import { parseDbTimestamp } from "@/lib/db/timestamp";

/** One recorded decision: what was chosen, by which BD, and when. `enabled` is null only on the member, for "never decided". */
export type PayrollOfferRecord = { enabled: boolean | null; byBdId: string | null; at: Date | null };
export type PayrollOfferFacts = { member: PayrollOfferRecord; step1Draft: PayrollOfferRecord };
export type PayrollOfferDecision = { enabled: boolean; byBdId: string | null; at: Date | null };

const NEVER: PayrollOfferRecord = { enabled: null, byBdId: null, at: null };
export const NO_PAYROLL_OFFER: PayrollOfferFacts = { member: NEVER, step1Draft: NEVER };

export function resolvePayrollOffer(purpose: OutreachPurpose, facts: PayrollOfferFacts): PayrollOfferDecision {
  const source = purpose === "reminder" ? facts.step1Draft : facts.member;
  if (source.enabled !== true) return { enabled: false, byBdId: null, at: null };
  return { enabled: true, byBdId: source.byBdId, at: source.at ? new Date(source.at) : null };
}

/** The sequence_draft columns for a decision: spread on the insert and on the regenerate update so a regenerate never leaves a stale record. */
export const payrollOfferRecord = (d: PayrollOfferDecision) => ({ offerPayrollConversion: d.enabled, offerPayrollConversionByBdId: d.byBdId, offerPayrollConversionAt: d.at });

const flag = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);
const when = (v: unknown): Date | null => (v == null ? null : parseDbTimestamp(v as string | Date));
const who = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** The ONE reader of loadFacts' raw row (timestamps arrive as strings from raw sql). A column that is absent reads as "never decided". */
export function payrollOfferFactsFromRow(r: Record<string, unknown>): PayrollOfferFacts {
  return {
    member: { enabled: flag(r.offer_payroll_conversion), byBdId: who(r.offer_payroll_conversion_by_bd_id), at: when(r.offer_payroll_conversion_at) },
    step1Draft: { enabled: flag(r.step1_offer_payroll_conversion), byBdId: who(r.step1_offer_payroll_conversion_by_bd_id), at: when(r.step1_offer_payroll_conversion_at) },
  };
}
