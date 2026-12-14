/**
 * The per-draft approval decision, extracted from the approve() transaction so it can be tested with real inputs. The
 * transaction computes each check from the stored text and hands the results here; this returns the FIRST refusal, or null.
 * The order is part of the behaviour (a BD sees one reason per member): not found, not approvable, no draft, reply prefix,
 * banned vocabulary, usted address form, stated timeframe, then the compliance refusal. Pure: it reads its input only.
 */
import type { AddressFormCheck, BannedVocabularyReason, BodyCheck, TimeframeCheck, TimeframeStatedReason } from "./approvalChecks";
import { checkStep1Subject } from "./approvalChecks";
import type { ComplianceRefusal } from "./complianceGate";

export type DraftRejectionReason = "not_found" | "not_approvable" | "no_draft" | "reply_prefix_subject" | "usted_address_form" | BannedVocabularyReason | TimeframeStatedReason | ComplianceRefusal;

export type DraftRejectionInput = {
  step: 1 | 2;
  /** The member row exists and belongs to the signed-in BD. */
  found: boolean;
  /** The member is in a state this step may be approved from. */
  approvable: boolean;
  /** Only the subject is read, for the step 1 reply-prefix rule. Null: no stored draft for this step. */
  draft: { subject: string } | null;
  bodyCheck: BodyCheck | null;
  addressCheck: AddressFormCheck | null;
  timeframeCheck: TimeframeCheck | null;
  refusal: ComplianceRefusal | null;
};

export function draftRejectionReason(i: DraftRejectionInput): DraftRejectionReason | null {
  if (!i.found) return "not_found";
  if (!i.approvable) return "not_approvable";
  if (!i.draft) return "no_draft";
  if (i.step === 1 && !checkStep1Subject(i.draft.subject).ok) return "reply_prefix_subject";
  if (i.bodyCheck && !i.bodyCheck.ok) return i.bodyCheck.reason;
  if (i.addressCheck && !i.addressCheck.ok) return i.addressCheck.reason;
  if (i.timeframeCheck && !i.timeframeCheck.ok) return i.timeframeCheck.reason;
  if (i.refusal) return i.refusal;
  return null;
}
