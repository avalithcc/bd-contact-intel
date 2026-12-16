/**
 * DB layer for Sequence drafting: the ONLY file under src/lib/sequences that calls the live generator, and only
 * through buildSequenceDraftInput (tests/unit/sequencesDraftLanguageGuard.test.ts). One compliance audience per member
 * (resolveComplianceAudience) carries both the footer address and the draft language; no audience is held, never drafted.
 * Edit protection is enforced twice: eligibility is re-checked under a row lock, and the missing-drafts insert is
 * ON CONFLICT DO NOTHING, so a draft that exists (edited or not) can only be replaced by an explicit regenerate.
 * Actions pass the signed-in BD's id; nothing here trusts the client.
 */
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { auditLog, personBdConnection, sequence, sequenceDraft, sequenceMember } from "@/db/schema";
import { getCompanyPostingsForKey } from "@/lib/hiring/queries";
import { readStoredPostingDescriptions } from "@/lib/hiring/postingDescriptionFill";
import type { PostingTextSource } from "@/lib/outreach/personNotes";
import { loadPersonNotesLive } from "@/lib/outreach/personNotesDb";
import { getSiteUrl } from "@/lib/config/siteUrl";
import { runGenerateOutreachMessage, runGenerateOutreachSubject } from "@/lib/outreach/generateMessage";
import type { RoleGroupKey } from "@/lib/roleGroups";
import { sequenceAuditRow } from "./approvalAudit";
import { parseDbTimestamp } from "@/lib/db/timestamp";
import { REGENERABLE_STATES } from "./detailFlow";
import { reminderSubject } from "@/lib/outreach/subjectRules";
import { blocksEditedOverwrite, composeDraft, footerRemovedOnSave, runDraftBatch, type BatchResult, type EditConfirmations, type SkippedEdit } from "./draftCompose";
import { draftSignals, resolveDraftCompliance, resolveDraftRegister, senderIdentity, type RegisterFacts } from "@/lib/sequences/draftInput";
import { payrollOfferFactsFromRow, payrollOfferRecord, resolvePayrollOffer, type PayrollOfferFacts } from "./payrollOffer";
import { buildSequenceDraftInputWithHistory } from "./draftHistory";
import { buildMemberAudience } from "./audienceView";
import { parseRegisterChoice } from "./spanishRegister";
import type { SpanishRegister } from "@/lib/outreach/spanishRegisterRule";
import { getRecentEmailHistory } from "@/lib/outreach/queries";
import { signatureWillFollow } from "@/lib/signature/compose";
import { parseLanguageChoice, resolveDraftLanguage, type DraftLanguageOverrides } from "./languageChoice";
import { clearDraftHold } from "./draftHold";
import { languageMismatch, pinToStep1 } from "./languageMismatch";
import type { AudienceLanguage } from "./complianceAudience";
import type { OutreachSignal } from "@/lib/outreach/messageSignals";
import { assertTransition, type MemberState } from "./memberState";
import { resolveComplianceAudience, type ComplianceAudience } from "./complianceAudience";
import { audienceFactsSql } from "./rosterQuery";
import { audienceInputsFromRow } from "./audienceInputs";
import { reviewAfterEdit } from "./editReview";
import { updateContactProperty } from "@/lib/contacts/propertyEditDb";
import { ContactNotFoundError } from "@/lib/contacts/errors";
import { ContactMergedError } from "@/lib/contacts/mergeGuard";
import { issueUnsubscribeToken } from "./unsubscribeQueries";
import { buildUnsubscribeUrl } from "./unsubscribeToken";


const STEP = 1;
const REMINDER_STEP = 2;
export const UNMAPPED_MARKET_HOLD = "unmapped_market";
const EDITABLE: readonly string[] = REGENERABLE_STATES[1];
// A reminder is drafted for a member whose step 1 went out and whose reminder has not: "sent". Releasing it moves the member on.
const REMINDER_ELIGIBLE: readonly string[] = REGENERABLE_STATES[2];

export interface DraftDeps {
  generate: typeof runGenerateOutreachMessage;
  /** Subject-only regeneration (regenerateDraftSubject); injected the same way `generate` is, so tests never call a model. */
  generateSubject: typeof runGenerateOutreachSubject;
  issueToken: typeof issueUnsubscribeToken;
  siteUrl: string;
  /**
   * Where the draft gets the company's job-ad text. The default is the stored-only read: zero network, so every looped caller (the
   * cron's reminders, the missing-drafts batch, a multi-member regenerate, the scripts) is safe by default. Only a server action
   * answering ONE click opts into the fetching fill (sequences/actions.ts), and it is never a parameter the client can send.
   */
  adSource: PostingTextSource;
}
const liveDeps = (): DraftDeps => ({ generate: runGenerateOutreachMessage, generateSubject: runGenerateOutreachSubject, issueToken: issueUnsubscribeToken, siteUrl: getSiteUrl(), adSource: readStoredPostingDescriptions });

type Mode = "missing" | "regenerate";
type Row = Record<string, unknown>;
const rowsOf = <T>(r: unknown) => r as T[];

/**
 * The company country comes from `companyCountrySql`, the one rule the picker and the add guard also use (own company row,
 * then the canonical one, blank counting as missing). The older `... or ... in (alias) limit 1` returned an arbitrary row of
 * the two, so this path, which writes the footer, could disagree with the picker and put the wrong region's address in the body.
 */
async function loadFacts(bdId: string, memberId: string, sequenceId?: string) {
  const [r] = rowsOf<Row>(
    await db.execute(sql`
      select sm.state, sm.hold_reason, sm.draft_language, sm.draft_register, sm.offer_payroll_conversion, sm.offer_payroll_conversion_by_bd_id, sm.offer_payroll_conversion_at,
             s1.offer_payroll_conversion as step1_offer_payroll_conversion, s1.offer_payroll_conversion_by_bd_id as step1_offer_payroll_conversion_by_bd_id, s1.offer_payroll_conversion_at as step1_offer_payroll_conversion_at,
             p.preferred_language, sm.sequence_id::text, p.id::text as person_id, p.email, p.first_name, p.last_name,
             p.job_title, p.role_group, p.industry, p.company_key, p.company, b.name as sender_name, b.signature_html,
             ${audienceFactsSql},
             exists (select 1 from sequence_draft d where d.sequence_member_id = sm.id and d.step = ${STEP}) as has_draft,
             exists (select 1 from sequence_draft d where d.sequence_member_id = sm.id and d.step = ${REMINDER_STEP}) as has_reminder_draft,
             (select d.language from sequence_draft d where d.sequence_member_id = sm.id and d.step = ${STEP}) as step1_language,
             (select d.register from sequence_draft d where d.sequence_member_id = sm.id and d.step = ${STEP}) as step1_register,
             (select d.subject from sequence_draft d where d.sequence_member_id = sm.id and d.step = ${STEP}) as step1_subject,
             (select d.edited_at from sequence_draft d where d.sequence_member_id = sm.id and d.step = ${STEP}) as draft_edited_at,
             (select d.edited_at from sequence_draft d where d.sequence_member_id = sm.id and d.step = ${REMINDER_STEP}) as reminder_edited_at
      from sequence_member sm
      join sequence s on s.id = sm.sequence_id and s.owner_bd_id = ${bdId}::uuid
      join bd b on b.id = s.owner_bd_id
      join person p on p.id = sm.person_id
      left join sequence_draft s1 on s1.sequence_member_id = sm.id and s1.step = ${STEP}
      where sm.id = ${memberId}::uuid ${sequenceId ? sql`and sm.sequence_id = ${sequenceId}::uuid` : sql``}`),
  );
  if (!r) return null;
  const audience: ComplianceAudience | null = resolveComplianceAudience(audienceInputsFromRow(r));
  // The recorded human statements about the language, if any: this member's one-off choice and the contact's preferred language.
  // A stored value that is not es/en reads as nothing, so it can never reach the generator (resolveDraftLanguage decides).
  const overrides: DraftLanguageOverrides = { chosen: parseLanguageChoice(r.draft_language), preferred: parseLanguageChoice(r.preferred_language) };
  // The register's facts: the audience chain's own answer (reason + country), the member's stored override, and what step 1 was written in.
  // The chain is read through buildMemberAudience, the same function the card renders, so the draft and the screen cannot disagree.
  const explained = buildMemberAudience(audienceInputsFromRow(r));
  const register: RegisterFacts = { reason: explained.reason, iso: explained.iso, choice: (r.draft_register as string | null) ?? null, step1Register: parseRegisterChoice(r.step1_register as string | null) };
  return { r, audience, overrides, payrollOffer: payrollOfferFactsFromRow(r), register, step1Language: parseLanguageChoice(r.step1_language), step1Subject: (r.step1_subject as string | null) ?? null, state: r.state as string, hasDraft: r.has_draft as boolean, hasReminderDraft: r.has_reminder_draft as boolean, draftEditedAt: r.draft_edited_at == null ? null : parseDbTimestamp(r.draft_edited_at as string | Date), reminderEditedAt: r.reminder_edited_at == null ? null : parseDbTimestamp(r.reminder_edited_at as string | Date) };
}

/** Everything the model may see, loaded as the signed-in owner (R6: counts and shared notes only, never messages). */
async function loadPromptArgs(bdId: string, r: Row, adSource: PostingTextSource) {
  const [connection] = await db
    .select({ connectedOn: personBdConnection.connectedOn, messageCount: personBdConnection.messageCount, reciprocal: personBdConnection.reciprocal, lastMessageAt: personBdConnection.lastMessageAt })
    .from(personBdConnection)
    .where(and(eq(personBdConnection.personId, r.person_id as string), eq(personBdConnection.bdId, bdId)));
  const companyKey = r.company_key as string | null;
  return {
    person: {
      firstName: r.first_name as string | null,
      lastName: r.last_name as string | null,
      jobTitle: r.job_title as string | null,
      roleGroup: (r.role_group ?? null) as RoleGroupKey | null,
      industry: r.industry as string | null,
      companyKey,
      company: r.company as string | null,
    },
    connection: connection ?? null,
    signalBodies: await loadPersonNotesLive({ personId: r.person_id as string, companyKey }, adSource),
    company: companyKey ? await getCompanyPostingsForKey(companyKey) : null,
  };
}

/**
 * The single place the prompt input is built for a member (generator, preview and subject regenerate all call it).
 * `bdId` is the Sequence owner: loadFacts joins the Sequence on owner_bd_id, so a non-owner never gets a row here and the
 * mailbox read below is always the owner's own (R6).
 */
async function memberDraftInput(bdId: string, r: Row, audience: ComplianceAudience, overrides: DraftLanguageOverrides, purpose: "first" | "reminder", adSource: PostingTextSource, payrollOffer: PayrollOfferFacts, register: RegisterFacts) {
  const compliance = resolveDraftCompliance(audience, overrides);
  if (!compliance) return null;
  return buildSequenceDraftInputWithHistory(
    [{ ...(await loadPromptArgs(bdId, r, adSource)), ...senderIdentity((r.sender_name as string) ?? "", compliance.language) }, audience, purpose, overrides, signatureWillFollow(r.signature_html as string | null), payrollOffer, register],
    () => getRecentEmailHistory(bdId, r.person_id as string),
  );
}

/**
 * Generates (or regenerates) one member's step 1 draft, or its step 2 reminder when `step` is REMINDER_STEP. Throws on a
 * generator failure so the batch records it. A reminder needs a step 1 draft and a "sent" member and never changes the
 * member's state: same language, footer, fresh unsubscribe token and edit protection as step 1.
 */
/** `skippedEdited` collects the members left alone because their draft is hand-edited and the caller did not confirm THAT text. */
type EditGuard = { confirmed: EditConfirmations; skippedEdited: SkippedEdit[] };

async function draftMember(bdId: string, sequenceId: string, memberId: string, mode: Mode, deps: DraftDeps, held: string[], step = STEP, guard: EditGuard = { confirmed: {}, skippedEdited: [] }) {
  const reminder = step === REMINDER_STEP;
  const editable = reminder ? REMINDER_ELIGIBLE : EDITABLE;
  const facts = await loadFacts(bdId, memberId, sequenceId);
  if (!facts || !editable.includes(facts.state)) return "skipped";
  if (reminder ? !facts.hasDraft || (mode === "missing" && facts.hasReminderDraft) : mode === "missing" && (facts.state !== "drafted" || facts.hasDraft)) return "skipped";
  const { r, audience } = facts;
  // A reminder is pinned to the language step 1 was written in, so the thread never mixes languages (unknown: the resolver decides as before).
  const overrides = reminder ? pinToStep1(facts.overrides, facts.step1Language) : facts.overrides;
  // The address is the audience's; only the language can be a recorded human statement (draftInput.ts).
  const compliance = resolveDraftCompliance(audience, overrides);
  // Cheap early exit so a refused overwrite does not spend a model call. The authoritative check is inside the transaction below.
  const seenEditedAt = reminder ? facts.reminderEditedAt : facts.draftEditedAt;
  if (blocksEditedOverwrite(mode, guard.confirmed[memberId] ?? null, seenEditedAt)) {
    guard.skippedEdited.push({ memberId, editedAt: seenEditedAt!.getTime() });
    return "skipped";
  }

  const input = audience && compliance ? await memberDraftInput(bdId, r, audience, overrides, reminder ? "reminder" : "first", deps.adSource, facts.payrollOffer, facts.register) : null;
  if (!audience || !compliance || !input) {
    // No audience (no location signal, or an embargoed jurisdiction): hold, do not draft. The reason is a code; the UI words it.
    await db.update(sequenceMember).set({ holdReason: UNMAPPED_MARKET_HOLD, holdAt: new Date() }).where(and(eq(sequenceMember.id, memberId), sql`${sequenceMember.holdReason} is distinct from ${UNMAPPED_MARKET_HOLD}`));
    held.push(memberId);
    return "skipped";
  }

  const generated = await deps.generate(input, 0);
  if (!generated.ok || !generated.subject || !generated.body) throw new Error(`generation failed: ${generated.ok ? "empty output" : generated.errorKey + (generated.timeframes?.length ? ` (${generated.timeframes.join(", ")})` : "")}`);
  // A reminder is threaded onto step 1, so its subject is derived from step 1's and the generated one is never used.
  if (reminder && !facts.step1Subject?.trim()) throw new Error("reminder needs step 1's subject");
  const subject = reminder ? reminderSubject(facts.step1Subject!) : generated.subject;
  const token = await deps.issueToken({ sequenceMemberId: memberId, email: r.email as string });
  const draft = composeDraft({ subject, body: generated.body }, compliance.address, compliance.language, buildUnsubscribeUrl(deps.siteUrl, token));
  if (!draft) throw new Error("no footer for an address that has an audience");

  return db.transaction(async (tx) => {
    const [m] = await tx.select({ state: sequenceMember.state }).from(sequenceMember).where(eq(sequenceMember.id, memberId)).for("update");
    if (!m || !editable.includes(m.state) || (!reminder && mode === "missing" && m.state !== "drafted")) return "skipped";
    // saveDraftEdit locks this same member row, so an edit saved after the early check above is seen here.
    const [current] = await tx.select({ editedAt: sequenceDraft.editedAt }).from(sequenceDraft).where(and(eq(sequenceDraft.sequenceMemberId, memberId), eq(sequenceDraft.step, step)));
    if (blocksEditedOverwrite(mode, guard.confirmed[memberId] ?? null, current?.editedAt ?? null)) {
      guard.skippedEdited.push({ memberId, editedAt: current!.editedAt!.getTime() });
      return "skipped";
    }
    // What this draft was written with, from the same facts the prompt was built from: for a reminder that is step 1's record, never the member's.
    const offer = payrollOfferRecord(resolvePayrollOffer(reminder ? "reminder" : "first", facts.payrollOffer));
    // The register the prompt was built with, from the same facts through the same function: approval judges the body against THIS column.
    const register = resolveDraftRegister(reminder ? "reminder" : "first", facts.register);
    const values = { sequenceMemberId: memberId, step, ...draft, language: compliance.language, register, ...offer };
    if (mode === "missing") {
      if (!(await tx.insert(sequenceDraft).values(values).onConflictDoNothing().returning({ id: sequenceDraft.id })).length) return "skipped";
    } else {
      await tx.insert(sequenceDraft).values(values).onConflictDoUpdate({
        target: [sequenceDraft.sequenceMemberId, sequenceDraft.step],
        set: { ...draft, language: compliance.language, register, ...offer, generatedAt: new Date(), editedAt: null, editedByBdId: null, reviewedAt: null, reviewedByBdId: null, approvedAt: null, approvedByBdId: null, scheduledFor: null },
      });
      await tx.insert(auditLog).values(sequenceAuditRow("regenerate", { actorBdId: bdId, personId: r.person_id as string, memberId, sequenceId, step }));
    }
    // A regenerate withdraws the approval, so a hold about the draft (wrong_language, missing_footer, unmapped_market) is moot: clear it. A send-side hold stays.
    if (reminder) {
      if (mode === "regenerate") await tx.update(sequenceMember).set(clearDraftHold()).where(eq(sequenceMember.id, memberId));
      return "generated";
    }
    if (m.state === "approved") assertTransition("approved", "drafted", "regenerate");
    await tx.update(sequenceMember).set({ state: "drafted" as MemberState, ...clearDraftHold() }).where(eq(sequenceMember.id, memberId));
    return "generated";
  });
}

/**
 * The "Señales usadas" chips of the review dialog: derived from the SAME input the generator gets (buildSequenceDraftInput
 * over loadPromptArgs), never from model output and never from the card's own facts, so the chips describe what the
 * model was actually shown. Owner-only (loadFacts joins the Sequence on the owner): null for anyone else, [] when the
 * contact has no audience (a member that can have no draft). Read-only, no generator call: it reads the stored ad text and never
 * fetches, so opening a dialog costs no network and writes nothing (a draft generated by a click already stored what it saw).
 */
export async function memberDraftSignals(bdId: string, memberId: string, step: 1 | 2 = STEP): Promise<OutreachSignal[] | null> {
  const facts = await loadFacts(bdId, memberId);
  if (!facts) return null;
  if (!facts.audience) return [];
  const overrides = step === REMINDER_STEP ? pinToStep1(facts.overrides, facts.step1Language) : facts.overrides;
  const input = await memberDraftInput(bdId, facts.r, facts.audience, overrides, step === REMINDER_STEP ? "reminder" : "first", readStoredPostingDescriptions, facts.payrollOffer, facts.register);
  return input ? draftSignals(input) : [];
}

/** `skippedEdited`: members left untouched because their draft is hand-edited and the caller did not opt in; also listed in `skipped`. */
export type DraftBatchResult = ({ ok: true; held: string[]; skippedEdited: SkippedEdit[] } & BatchResult) | { ok: false; error: "not_found" };

async function runForOwner(bdId: string, sequenceId: string, mode: Mode, memberIds: readonly string[] | null, overrides: Partial<DraftDeps>, step = STEP, confirmed: EditConfirmations = {}): Promise<DraftBatchResult> {
  const [owned] = await db.select({ id: sequence.id }).from(sequence).where(and(eq(sequence.id, sequenceId), eq(sequence.ownerBdId, bdId)));
  if (!owned) return { ok: false, error: "not_found" };
  const ids = memberIds ?? (await db
    .select({ id: sequenceMember.id })
    .from(sequenceMember)
    .where(and(eq(sequenceMember.sequenceId, sequenceId), eq(sequenceMember.state, "drafted"), sql`not exists (select 1 from sequence_draft d where d.sequence_member_id = ${sequenceMember.id} and d.step = ${STEP})`))
    .orderBy(sequenceMember.createdAt)).map((m) => m.id);
  const deps = { ...liveDeps(), ...overrides };
  const held: string[] = [];
  const skippedEdited: SkippedEdit[] = [];
  const result = await runDraftBatch([...new Set(ids)], (id) => draftMember(bdId, sequenceId, id, mode, deps, held, step, { confirmed, skippedEdited }) as Promise<"generated" | "skipped">);
  return { ok: true, held, skippedEdited, ...result };
}

/** "Generar borradores faltantes": only members with no draft at all; an existing draft, edited or not, is never touched. */
export const generateMissingDrafts = (bdId: string, sequenceId: string, deps: Partial<DraftDeps> = {}) =>
  runForOwner(bdId, sequenceId, "missing", null, deps);

/**
 * "Generar borrador" on ONE card: the same "missing" run restricted to that member, so it can only create a draft that does
 * not exist and never touches any other member or an existing (edited or not) draft.
 */
export const generateMemberDraft = (bdId: string, sequenceId: string, memberId: string, deps: Partial<DraftDeps> = {}) =>
  runForOwner(bdId, sequenceId, "missing", [memberId], deps);

/**
 * "Regenerar" (one or many): replaces the draft and clears review and approval. A hand-edited draft is replaced only for
 * the exact text listed in `confirmed`; otherwise (or when it was edited again after that) it is left alone and reported in
 * `skippedEdited` with the instant of the text found.
 */
export const regenerateDrafts = (bdId: string, sequenceId: string, memberIds: readonly string[], deps: Partial<DraftDeps> = {}, confirmed: EditConfirmations = {}) =>
  runForOwner(bdId, sequenceId, "regenerate", memberIds, deps, STEP, confirmed);

/** "Regenerar" in the reminder dialog: replaces the step 2 draft of ONE member, clears its review and approval. Owner-checked. */
export const regenerateReminderDraft = (bdId: string, sequenceId: string, memberId: string, deps: Partial<DraftDeps> = {}, confirmed: EditConfirmations = {}) =>
  runForOwner(bdId, sequenceId, "regenerate", [memberId], deps, REMINDER_STEP, confirmed);

/**
 * The step 2 reminder for one member, called by the release runner right after a step 1 send. "missing" never touches an
 * existing reminder (edited or not); "regenerate" replaces it and clears its review and approval. Ownership is checked
 * by loadFacts (the sequence must belong to bdId). Throws on a generator failure.
 */
export const generateReminderDraft = (bdId: string, sequenceId: string, memberId: string, deps: Partial<DraftDeps> = {}, mode: Mode = "missing", confirmed: EditConfirmations = {}) =>
  draftMember(bdId, sequenceId, memberId, mode, { ...liveDeps(), ...deps }, [], REMINDER_STEP, { confirmed, skippedEdited: [] }) as Promise<"generated" | "skipped">;

export type RegenerateSubjectResult =
  | { ok: true; subject: string }
  | { ok: false; error: "not_found" | "not_editable" | "no_draft" | "edited" | "generation_failed" | "subject_unchanged" };

/**
 * "Regenerar solo el asunto": rewrites one member's subject and leaves the body exactly as it stands.
 *
 * Asked for because subjects read abstract while the bodies were worth keeping, so rerolling the whole email to fix a
 * subject threw away work the BD had already reviewed. The body is handed to the generator (see `subjectOnly` in
 * messagePrompt.ts) so the new subject matches the email that will actually be sent.
 *
 * It clears review and approval exactly as a full regenerate does: whoever approved this draft approved a specific
 * subject with that body, and a bulk approval is only trustworthy if every draft in it was approved as it now reads.
 * A hand-edited draft is protected by the same confirmation as a full regenerate — the BD's own words are never
 * overwritten because they asked for a different subject.
 */
export async function regenerateDraftSubject(
  bdId: string,
  sequenceId: string,
  memberId: string,
  overrides: Partial<DraftDeps> = {},
  confirmed: EditConfirmations = {},
): Promise<RegenerateSubjectResult> {
  const facts = await loadFacts(bdId, memberId, sequenceId);
  if (!facts) return { ok: false, error: "not_found" };
  if (!EDITABLE.includes(facts.state)) return { ok: false, error: "not_editable" };
  if (!facts.hasDraft) return { ok: false, error: "no_draft" };
  if (blocksEditedOverwrite("regenerate", confirmed[memberId] ?? null, facts.draftEditedAt)) {
    return { ok: false, error: "edited" };
  }

  const [existing] = await db
    .select({ body: sequenceDraft.body, subject: sequenceDraft.subject })
    .from(sequenceDraft)
    .where(and(eq(sequenceDraft.sequenceMemberId, memberId), eq(sequenceDraft.step, STEP)));
  if (!existing) return { ok: false, error: "no_draft" };

  const { r, audience, overrides: languageOverrides } = facts;
  const compliance = audience && resolveDraftCompliance(audience, languageOverrides);
  const base = audience && compliance ? await memberDraftInput(bdId, r, audience, languageOverrides, "first", overrides.adSource ?? readStoredPostingDescriptions, facts.payrollOffer, facts.register) : null;
  if (!base) return { ok: false, error: "not_editable" };

  const generate = overrides.generateSubject ?? runGenerateOutreachSubject;
  const generated = await generate({ ...base, subjectOnly: { existingBody: existing.body, rejectedSubjects: existing.subject ? [existing.subject] : [] } });
  if (!generated.ok) return { ok: false, error: generated.errorKey === "unchanged" ? "subject_unchanged" : "generation_failed" };

  return db.transaction(async (tx) => {
    const [m] = await tx.select({ state: sequenceMember.state }).from(sequenceMember).where(eq(sequenceMember.id, memberId)).for("update");
    if (!m || !EDITABLE.includes(m.state)) return { ok: false, error: "not_editable" } as const;
    // saveDraftEdit locks the same member row, so an edit saved between the check above and here is seen.
    const [current] = await tx
      .select({ editedAt: sequenceDraft.editedAt })
      .from(sequenceDraft)
      .where(and(eq(sequenceDraft.sequenceMemberId, memberId), eq(sequenceDraft.step, STEP)));
    if (blocksEditedOverwrite("regenerate", confirmed[memberId] ?? null, current?.editedAt ?? null)) {
      return { ok: false, error: "edited" } as const;
    }
    await tx
      .update(sequenceDraft)
      // The body is deliberately absent from this SET: it is the one thing this action promises not to touch.
      .set({ subject: generated.subject, generatedAt: new Date(), editedAt: null, editedByBdId: null, reviewedAt: null, reviewedByBdId: null, approvedAt: null, approvedByBdId: null, scheduledFor: null })
      .where(and(eq(sequenceDraft.sequenceMemberId, memberId), eq(sequenceDraft.step, STEP)));
    await tx.insert(auditLog).values(sequenceAuditRow("regenerate_subject", { actorBdId: bdId, personId: r.person_id as string, memberId, sequenceId, step: STEP }));
    // Everything below mirrors a full regenerate, and must. Clearing the draft's approval while leaving the MEMBER in
    // "approved" would mark a member approved against a draft nobody approved — and the bulk-approval gate is only
    // worth anything if that can never happen. The draft holds (wrong_language, missing_footer, unmapped_market) are
    // moot once the approval is withdrawn; a send-side hold is left alone.
    if (m.state === "approved") assertTransition("approved", "drafted", "regenerate");
    await tx.update(sequenceMember).set({ state: "drafted" as MemberState, ...clearDraftHold() }).where(eq(sequenceMember.id, memberId));
    return { ok: true, subject: generated.subject } as const;
  });
}

export type SetLanguageResult = { ok: true } | { ok: false; error: "not_found" | "not_editable" | "held" };
type LanguageRefusal = Extract<SetLanguageResult, { ok: false }>;

/** The checks every write of a draft language shares: owner (loadFacts), never a HOLD (a language cannot create an address), only an editable member. */
function languageWriteRefusal(facts: NonNullable<Awaited<ReturnType<typeof loadFacts>>>): LanguageRefusal | null {
  if (!facts.audience) return { ok: false, error: "held" };
  if (!EDITABLE.includes(facts.state)) return { ok: false, error: "not_editable" };
  return null;
}

/**
 * Records (or, with null, clears) the BD's choice of the draft language for ONE member, together with who and when. Owner-checked
 * (loadFacts joins the Sequence on the owner). Refuses a member with no audience: a HOLD has no address, so no draft, and a language
 * must never be a way around that. The caller validates `language` (parseLanguageChoice); this never touches the address.
 */
export async function setMemberDraftLanguage(bdId: string, memberId: string, language: AudienceLanguage | null): Promise<SetLanguageResult> {
  const facts = await loadFacts(bdId, memberId);
  if (!facts) return { ok: false, error: "not_found" };
  const refusal = languageWriteRefusal(facts);
  if (refusal) return refusal;
  const record = language === null ? { draftLanguage: null, draftLanguageByBdId: null, draftLanguageAt: null } : { draftLanguage: language, draftLanguageByBdId: bdId, draftLanguageAt: new Date() };
  await db.update(sequenceMember).set(record).where(eq(sequenceMember.id, memberId));
  return { ok: true };
}

/**
 * Records (or, with null, clears) the BD's choice of the Spanish register for ONE member, with who and when: the three draft_register
 * columns are written and cleared together, exactly as the language choice. Same guards as the language (owner via loadFacts, never a
 * HOLD, only an editable member). It generates nothing: the choice applies to the next generate or regenerate, and the stored draft keeps
 * the register it was stamped with, which is what approval judges it against.
 */
export async function setMemberDraftRegister(bdId: string, memberId: string, register: SpanishRegister | null): Promise<SetLanguageResult> {
  const facts = await loadFacts(bdId, memberId);
  if (!facts) return { ok: false, error: "not_found" };
  const refusal = languageWriteRefusal(facts);
  if (refusal) return refusal;
  const record = register === null ? { draftRegister: null, draftRegisterByBdId: null, draftRegisterAt: null } : { draftRegister: register, draftRegisterByBdId: bdId, draftRegisterAt: new Date() };
  await db.update(sequenceMember).set(record).where(eq(sequenceMember.id, memberId));
  return { ok: true };
}

export type SetPayrollOfferResult = { ok: true } | { ok: false; error: "not_found" | "not_editable" };

/**
 * Records (or, with null, clears back to "never decided") a person's choice to let ONE member's step 1 draft offer the move to the client's
 * payroll, with who and when. Owner-checked (loadFacts joins the Sequence on the owner) and one member at a time: there is deliberately no
 * bulk form. Only a member whose step 1 is still editable: after that the reminder inherits from the step 1 DRAFT (payrollOffer.ts), so a
 * later change here could not reach it anyway. It generates nothing: the choice applies to the next generate or regenerate of step 1.
 * The who/when pair is the record; like the language choice it writes no audit_log row.
 */
export async function setMemberOfferPayrollConversion(bdId: string, memberId: string, enabled: boolean | null): Promise<SetPayrollOfferResult> {
  const facts = await loadFacts(bdId, memberId);
  if (!facts) return { ok: false, error: "not_found" };
  if (!EDITABLE.includes(facts.state)) return { ok: false, error: "not_editable" };
  const record = enabled === null ? { offerPayrollConversion: null, offerPayrollConversionByBdId: null, offerPayrollConversionAt: null } : { offerPayrollConversion: enabled, offerPayrollConversionByBdId: bdId, offerPayrollConversionAt: new Date() };
  await db.update(sequenceMember).set(record).where(eq(sequenceMember.id, memberId));
  return { ok: true };
}

export type KeepLanguageResult = { ok: true; language: AudienceLanguage } | Exclude<SetLanguageResult, { ok: true }> | { ok: false; error: "no_mismatch" };

/**
 * "Mantener en {idioma}": records the language the STORED step 1 draft is written in as this member's one-off choice, with who and when, so the
 * draft matches and approves normally. The client sends only the member: the language is read here, inside the member row lock that every
 * regenerate also takes, and refused (`no_mismatch`) when it is unknown or already the language of today, so a stale tab (the draft was
 * regenerated elsewhere) writes nothing and a redundant one-off is never stored. Owner-checked, never for a HOLD. Generates nothing.
 */
export async function keepDraftLanguage(bdId: string, memberId: string): Promise<KeepLanguageResult> {
  const facts = await loadFacts(bdId, memberId);
  if (!facts) return { ok: false, error: "not_found" };
  const refusal = languageWriteRefusal(facts);
  if (refusal) return refusal;
  const today = resolveDraftLanguage(facts.audience!.language, facts.overrides)?.language ?? null;
  return db.transaction(async (tx) => {
    await tx.select({ id: sequenceMember.id }).from(sequenceMember).where(eq(sequenceMember.id, memberId)).for("update");
    const [d] = await tx.select({ language: sequenceDraft.language }).from(sequenceDraft).where(and(eq(sequenceDraft.sequenceMemberId, memberId), eq(sequenceDraft.step, STEP)));
    const stored = parseLanguageChoice(d?.language);
    if (!stored || !languageMismatch(stored, today)) return { ok: false, error: "no_mismatch" } as const;
    await tx.update(sequenceMember).set({ draftLanguage: stored, draftLanguageByBdId: bdId, draftLanguageAt: new Date() }).where(eq(sequenceMember.id, memberId));
    return { ok: true, language: stored } as const;
  });
}

/**
 * "Guardar como idioma preferido" in the language dialog: sets person.preferred_language through the contact property editor (so
 * person_property_history records the actor and any BD may do it) and clears this member's one-off choice, in ONE transaction. The
 * one-off has to go: it beats the preference, so keeping it would leave the draft in the language the BD just replaced. Same guards
 * as setMemberDraftLanguage. Writes no draft and regenerates nothing.
 */
export async function setMemberPreferredLanguage(bdId: string, memberId: string, language: AudienceLanguage): Promise<SetLanguageResult | { ok: true; personId: string }> {
  const facts = await loadFacts(bdId, memberId);
  if (!facts) return { ok: false, error: "not_found" };
  const refusal = languageWriteRefusal(facts);
  if (refusal) return refusal;
  const personId = facts.r.person_id as string;
  try {
    await db.transaction(async (tx) => {
      await updateContactProperty(personId, "preferredLanguage", language, bdId, { database: tx });
      await tx.update(sequenceMember).set({ draftLanguage: null, draftLanguageByBdId: null, draftLanguageAt: null }).where(eq(sequenceMember.id, memberId));
    });
  } catch (err) {
    if (err instanceof ContactNotFoundError || err instanceof ContactMergedError) return { ok: false, error: "not_found" };
    throw err;
  }
  return { ok: true, personId };
}

export type SaveEditResult = { ok: true; footerWarning: boolean } | { ok: false; error: "empty" | "not_found" | "not_editable" };

/**
 * "Guardar sin aprobar": persists the BD's text, marks it BD-owned, withdraws approval and any review by someone else (see reviewAfterEdit). Never approves.
 * `step` 2 edits the reminder of a `sent` member: it never moves the member (an approval of step 1 implies nothing about
 * it), and only a member whose reminder has not been released can be edited.
 */
export async function saveDraftEdit(bdId: string, memberId: string, input: { subject: string; body: string }, step: 1 | 2 = STEP): Promise<SaveEditResult> {
  const subject = input.subject?.trim();
  if (!subject || !input.body?.trim()) return { ok: false, error: "empty" };
  const facts = await loadFacts(bdId, memberId);
  if (!facts || !(step === REMINDER_STEP ? facts.hasReminderDraft : facts.hasDraft)) return { ok: false, error: "not_found" };
  const editable = step === REMINDER_STEP ? REMINDER_ELIGIBLE : EDITABLE;
  if (!editable.includes(facts.state)) return { ok: false, error: "not_editable" };
  const saved = await db.transaction(async (tx) => {
    const [m] = await tx.select({ state: sequenceMember.state }).from(sequenceMember).where(eq(sequenceMember.id, memberId)).for("update");
    if (!m || !editable.includes(m.state)) return false;
    const draftKey = and(eq(sequenceDraft.sequenceMemberId, memberId), eq(sequenceDraft.step, step));
    // Read the reviewer inside the transaction and lock the draft row: markDraftReviewed does not take the member lock, so
    // without this a review landing between the read and the write would be decided on stale data.
    const [current] = await tx.select({ reviewedAt: sequenceDraft.reviewedAt, reviewedByBdId: sequenceDraft.reviewedByBdId }).from(sequenceDraft).where(draftKey).for("update");
    if (!current) return false;
    const now = new Date();
    await tx.update(sequenceDraft).set({ subject, body: input.body, editedAt: now, editedByBdId: bdId, ...reviewAfterEdit(current, bdId, now) }).where(draftKey);
    // The edit withdraws the approval (reviewAfterEdit), and with it a hold about the draft; a send-side hold (manual_check ...) stays.
    if (step === STEP && m.state === "approved") assertTransition("approved", "drafted", "edit");
    await tx.update(sequenceMember).set({ ...(step === STEP && m.state === "approved" ? { state: "drafted" } : {}), ...clearDraftHold() }).where(eq(sequenceMember.id, memberId));
    return true;
  });
  return saved ? { ok: true, footerWarning: facts.audience ? footerRemovedOnSave(input.body, facts.audience.address) : false } : { ok: false, error: "not_editable" };
}
