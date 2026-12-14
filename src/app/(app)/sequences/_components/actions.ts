import type { AudienceLanguage } from "@/lib/sequences/complianceAudience";
import type { SpanishRegister } from "@/lib/outreach/spanishRegisterRule";
import type { CardActionId } from "@/lib/sequences/memberCard";
import type { SendChoice } from "@/lib/sequences/sendMoment";

/**
 * What a control on the detail screen asks for. The components only report intent: the container that mounts them
 * (SequenceDetailScreen, NewSequenceScreen, ContactSequenceBlock) decides whether it opens a dialog (PR 12) or calls an existing server action in actions.ts.
 */
export type DetailAction =
  | { type: "editSequence" | "approveReady" | "changeCadence" | "createNext" }
  | { type: CardActionId; memberId: string }
  /** The split button on a draft card: approve with the BD's choice (now, a chosen time, or the cadence). */
  | { type: "approveWith"; memberId: string; when: SendChoice }
  /** "Cambiar" (a chosen time) or "Enviar ahora" on an approved card. */
  | { type: "reschedule"; memberId: string; when: SendChoice }
  /** The card's language control: "chooseLanguage" opens the language dialog for this member, "resetLanguage" clears the stored choice. */
  | { type: "chooseLanguage" | "resetLanguage"; memberId: string }
  /** The card's country line: save the PERSON's own country through the contact property edit. Answers `true` once saved. Never touches a draft. */
  | { type: "setPersonCountry"; memberId: string; personId: string; country: string }
  /** The segmented language control: record this language as the member's choice (no dialog, nothing is regenerated). */
  | { type: "setLanguage"; memberId: string; language: AudienceLanguage }
  /** The segmented register control: record this register as the member's choice, or clear it ("resetRegister"). Nothing is regenerated. */
  | { type: "setRegister"; memberId: string; register: SpanishRegister }
  | { type: "resetRegister"; memberId: string }
  /** "Mantener en {idioma}" on a draft in another language: record the draft's own language as this member's one-off choice. Generates nothing. */
  | { type: "keepLanguage"; memberId: string }
  /** Only asks to start: the confirmation is `OptOutDialog`, which states the scope before anything is recorded. */
  | { type: "optOut"; memberId: string };
/** May answer with a promise of `true` once the server accepted it: a popover that asked for it then closes. */
export type OnAction = (action: DetailAction) => void | Promise<boolean | void>;

/**
 * What the review dialog asks for. `save` and `approve` carry the text as it stands in the form: the container saves
 * it (saveSequenceDraft) and, for `approve`, approves only after that save succeeded, because an approval binds to the
 * exact content. `markReviewed` is the BD's explicit "Revisado" click (markDraftReviewed); opening or closing the dialog never sends it.
 */
export type ReviewAction =
  /** `version` is draftVersion() of the text the dialog showed: the server refuses the mark when the stored text moved on. */
  | { type: "markReviewed"; memberId: string; step: 1 | 2; version: string }
  /** "Ver la versión actual" after a refused mark: refetch, then the dialog shows (and reports) the stored text. */
  | { type: "reloadCurrent"; memberId: string; step: 1 | 2 }
  /** "Mantener en {idioma}" in the review dialog (see DetailAction). */
  | { type: "keepLanguage"; memberId: string; step: 1 | 2 }
  /** `confirmedEdits` (member id -> the `editedAt` the BD was shown) is set only after the BD confirmed losing exactly that text; the server refuses to overwrite an edit otherwise. */
  | { type: "regenerate"; memberId: string; step: 1 | 2; confirmedEdits?: Record<string, number> }
  /** "Regenerar solo el asunto": step 1 only, so no `step` to pass — a reminder continues an existing thread, whose
   * subject is the thread's rather than ours to rewrite. */
  | { type: "regenerateSubject"; memberId: string }
  | { type: "save"; memberId: string; step: 1 | 2; subject: string; body: string }
  /** `when` is the split-button choice; absent for the reminder (step 2), which has no choice. */
  | { type: "approve"; memberId: string; step: 1 | 2; subject: string; body: string; when?: SendChoice };
export type OnReviewAction = (action: ReviewAction) => void | Promise<unknown>;

/** What the bulk bar asks for. `remove` only asks to start: the reason is collected by `RemoveReasonDialog`. `approveReminders` approves step-2 reminders: no send choice, they follow the cadence. */
export type BulkAction = { type: "remove"; memberIds: string[] } | { type: "approve"; memberIds: string[]; when: SendChoice } | { type: "approveReminders"; memberIds: string[] };
export type OnBulkAction = (action: BulkAction) => void | Promise<boolean | void>;

/** What the Contact-record block asks for. Same rule as `optOut` above: the container opens `OptOutDialog`, then calls recordOptOutForMember. */
export type ContactContextAction = { type: "optOut"; memberId: string };
export type OnContactContextAction = (action: ContactContextAction) => void;

/**
 * What the create form asks for. The values are the validated ones, in selection order; the container creates the
 * Sequence (createSequenceRow) and then adds the members (addMembersToSequence), which re-run every rule server-side and
 * report each refused Contact, so nothing the form shows is trusted.
 */
export type CreateSequenceIntent = { name: string; dailySendCap: number; personIds: string[] };
export type OnCreateSequence = (intent: CreateSequenceIntent) => void;
