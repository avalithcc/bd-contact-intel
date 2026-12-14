/**
 * DB layer for Sequence approval. Nothing here trusts the client: ownership comes from the signed-in BD's id, the
 * review gate is re-run on rows read under a lock, and the whole request is all-or-nothing, so a forged bulk request
 * approves none. Approval binds to the draft content as it stands under the member row lock that every edit also takes;
 * an edit afterwards clears it (draftQueries).
 */
import { and, eq, exists, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { auditLog, sequence, sequenceDraft, sequenceMember } from "@/db/schema";
import { sequenceAuditRow } from "./approvalAudit";
import { checkBodyAddressForm, checkBodyVocabulary, checkStep1Subject, checkTimeframeStated, type BannedVocabularyReason, type TimeframeStatedReason } from "./approvalChecks";
import { bulkApprovalGate } from "./bulkApprovalGate";
import { parseDraftVersion } from "./draftVersion";
import { resolveComplianceAudience, type AudienceLanguage, type ComplianceAddress } from "./complianceAudience";
import { clearDraftHold } from "./draftHold";
import { languageNow } from "./languageMismatch";
import { complianceRefusal, type ComplianceRefusal } from "./complianceGate";
import { COMPLIANCE_CONFIG } from "./config";
import { SEQUENCE_DETAIL_MEMBER_LIMIT } from "./detailQueries";
import { canTransition, type MemberState } from "./memberState";
import { LOCK_MS } from "@/lib/scheduledEmail/plan";
import { audienceFactsSql, sameCompanyAs } from "./rosterQuery";
import { audienceInputsFromRow } from "./audienceInputs";
import { parseSchedule, reminderReleaseAt } from "./schedule";
import { resolveSequenceSend, type SendChoice, type SendMomentRefusal } from "./sendMoment";

// Step 1 is approved from `drafted` and moves the member. The step 2 reminder is approved on its own from `sent` and
// never moves the member: approving step 1 implies nothing about it.
const REMINDER_STEP = 2;
export type ApprovalStep = 1 | 2;
const REVIEWABLE: Record<ApprovalStep, readonly string[]> = { 1: ["drafted", "approved"], 2: ["sent"] };

export type ApprovalRejection = {
  memberId: string;
  reason: "not_found" | "not_approvable" | "no_draft" | "unreviewed" | "reply_prefix_subject" | "usted_address_form" | BannedVocabularyReason | TimeframeStatedReason | ComplianceRefusal | SendMomentRefusal;
};
/** `too_many`: the request named more members than the page can ever offer (SEQUENCE_DETAIL_MEMBER_LIMIT). Refused before any lock. */
export type ApproveResult = { ok: true; approved: string[]; scheduledFor?: Date } | { ok: false; error: "rejected"; rejected: ApprovalRejection[] } | { ok: false; error: "too_many"; limit: number };

/**
 * `stale`: the version the dialog rendered is not the stored one (regenerated or edited since), so the mark was refused and
 * the draft stays unreviewed. A draft that is already reviewed is `ok` whatever the version: nothing is written, so there is
 * no wrong reading to record (and a repeated report from the dialog's button stays idempotent).
 */
export type MarkReviewedResult = { ok: true } | { ok: false; error: "not_found" | "stale" };

/** Called by the review dialog's "Revisado" button, never by opening it and never by a passive listing. Keeps the first review time. `version` is draftVersion() of the text the dialog showed. */
export async function markDraftReviewed(bdId: string, memberId: string, version: string, step: ApprovalStep = 1): Promise<MarkReviewedResult> {
  const [row] = await db
    .select({ id: sequenceDraft.id, reviewedAt: sequenceDraft.reviewedAt })
    .from(sequenceDraft)
    .innerJoin(sequenceMember, eq(sequenceMember.id, sequenceDraft.sequenceMemberId))
    .innerJoin(sequence, eq(sequence.id, sequenceMember.sequenceId))
    .where(and(eq(sequenceMember.id, memberId), eq(sequence.ownerBdId, bdId), eq(sequenceDraft.step, step), inArray(sequenceMember.state, [...REVIEWABLE[step]])));
  if (!row) return { ok: false, error: "not_found" };
  if (row.reviewedAt) return { ok: true };
  const v = parseDraftVersion(version);
  if (!v) return { ok: false, error: "stale" };
  // The comparison is in whole milliseconds on both sides. It relies on extract(epoch ...) returning numeric (PG 14+; verified
  // 17.6 in production): on PG 13 it is a double and a ms-exact timestamp could floor one off, leaving the draft permanently stale.
  // One statement: the version is checked against the row as it is when the write lands, so an edit or a regenerate in
  // between (both rewrite these columns) makes it match nothing instead of marking text nobody read.
  const marked = await db
    .update(sequenceDraft)
    .set({ reviewedAt: new Date(), reviewedByBdId: bdId })
    .where(and(eq(sequenceDraft.id, row.id), isNull(sequenceDraft.reviewedAt), sql`floor(extract(epoch from ${sequenceDraft.generatedAt}) * 1000)::bigint = ${v.generatedMs}`, sql`coalesce(floor(extract(epoch from ${sequenceDraft.editedAt}) * 1000)::bigint, 0) = ${v.editedMs}`))
    .returning({ id: sequenceDraft.id });
  if (marked.length) return { ok: true };
  // Nothing matched: either someone reviewed it in between (an edit by the reviewer keeps its own review) or the text moved on.
  const [now] = await db.select({ reviewedAt: sequenceDraft.reviewedAt }).from(sequenceDraft).where(eq(sequenceDraft.id, row.id));
  return now?.reviewedAt ? { ok: true } : { ok: false, error: "stale" };
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * The footer address and the audience language each person resolves to NOW (null = no audience), with their preferred language, for
 * all of them in ONE read. Same inputs and same resolver as the draft step and the roster add, so approval, drafting and the release
 * re-check cannot disagree.
 */
async function audiencesNow(tx: Tx, personIds: readonly string[]): Promise<Map<string, { address: ComplianceAddress | null; language: AudienceLanguage | null; preferred: unknown; companyNames: (string | null)[] }>> {
  if (!personIds.length) return new Map();
  const ids = sql.join(personIds.map((id) => sql`${id}::uuid`), sql`, `);
  // `tc.display_name` joins the SAME two candidate names generation exempts from the vocabulary scan. subjectCompanyName
  // (messagePrompt.ts) prefers the posting company's display name over the person's own `company`, so a body can name
  // "ASSERT Solutions Inc." while the person row says "ASSERT Solutions". Reading only one of them refused a draft that
  // generation had just accepted - the dead end moved one step later instead of being removed. Found by review.
  // A LEFT JOIN: a person with no company_key, or a key with no target company, simply contributes no second name.
  //
  // The join goes through `sameCompanyAs`, the one alias-aware clause the whole system shares, NOT a hand-written
  // copy: generation resolves the posting company through the alias too (getCompanyPostingsForKey), so matching on the
  // raw `p.company_key` left an alias-keyed person with a null display name here while generation had the canonical
  // one - a body naming "ASSERT Solutions Inc." generated and was then refused at approval, which is the dead end this
  // change exists to remove, moved one step later. A unit test refuses any inline copy of the clause (#372-#374), and
  // it caught this one before it was committed.
  const rows = (await tx.execute(sql`
    select p.id::text as person_id, p.preferred_language, p.company, tc.display_name, ${audienceFactsSql}
    from person p left join target_company tc on ${sameCompanyAs("tc")}
    where p.id in (${ids})`)) as unknown as ({ person_id: string; preferred_language: unknown; company: string | null; display_name: string | null } & Record<string, unknown>)[];
  return new Map(rows.map((r) => {
    const audience = resolveComplianceAudience(audienceInputsFromRow(r));
    return [r.person_id, { address: audience?.address ?? null, language: audience?.language ?? null, preferred: r.preferred_language, companyNames: [r.display_name ?? null, r.company ?? null] }];
  }));
}

/**
 * `when` is the BD's choice in the split button (sendMoment.ts): the cadence (today's behavior, the default), "now" or a
 * chosen Argentina time. It only decides `scheduled_for` of a STEP 1 approval; a reminder keeps its own release rule.
 */
async function approve(bdId: string, memberIds: readonly string[], gated: boolean, step: ApprovalStep, when: SendChoice = { kind: "cadence" }): Promise<ApproveResult> {
  const ids = [...new Set(memberIds)];
  if (!ids.length) return { ok: true, approved: [] };
  if (ids.length > SEQUENCE_DETAIL_MEMBER_LIMIT) return { ok: false, error: "too_many", limit: SEQUENCE_DETAIL_MEMBER_LIMIT };
  return db.transaction(async (tx) => {
    const members = await tx
      .select({ id: sequenceMember.id, state: sequenceMember.state, personId: sequenceMember.personId, sequenceId: sequenceMember.sequenceId, draftLanguage: sequenceMember.draftLanguage, schedule: sequence.schedule, reminderDueAt: sequenceMember.reminderDueAt })
      .from(sequenceMember)
      .innerJoin(sequence, eq(sequence.id, sequenceMember.sequenceId))
      .where(and(inArray(sequenceMember.id, ids), eq(sequence.ownerBdId, bdId)))
      .for("update", { of: sequenceMember });
    const byId = new Map(members.map((m) => [m.id, m]));
    // A reminder is measured against step 1's language, so step 1's row is read too.
    const draftRows = await tx.select().from(sequenceDraft).where(and(inArray(sequenceDraft.sequenceMemberId, ids), inArray(sequenceDraft.step, step === 1 ? [1] : [1, step])));
    const drafts = new Map(draftRows.filter((d) => d.step === step).map((d) => [d.sequenceMemberId, d]));
    const step1Language = new Map(draftRows.filter((d) => d.step === 1).map((d) => [d.sequenceMemberId, d.language]));

    // The footer was written at draft time; the audience can have moved since (country edited, posting closed, policy change).
    // Refuse here, with the BD present, instead of at release hours later. Applies to the step 2 reminder too.
    const audiences = await audiencesNow(tx, members.map((m) => m.personId));
    const now = new Date();
    const moments = new Map<string, Date>();
    const rejected: ApprovalRejection[] = [];
    for (const id of ids) {
      const m = byId.get(id);
      const d = drafts.get(id);
      const a = m ? audiences.get(m.personId) : undefined;
      // The language of today is the resolver's (one-off > preferred > audience); a reminder is pinned to step 1's. A stored language that differs refuses the approval.
      const language = m && d ? { draft: d.language, today: languageNow(step, a?.language ?? null, { chosen: m.draftLanguage, preferred: a?.preferred }, step1Language.get(m.id)) } : undefined;
      const refusal = m && d ? complianceRefusal(a?.address ?? null, d.body, COMPLIANCE_CONFIG, language) : null;
      const bodyCheck = d ? checkBodyVocabulary(d.body, COMPLIANCE_CONFIG, a?.companyNames ?? []) : null;
      const bodyRefusal = bodyCheck && !bodyCheck.ok ? bodyCheck.reason : null;
      // Judged against the language the draft was WRITTEN in, not the language of today: the text being approved is the
      // stored Spanish one, and a draft whose audience language has since moved is already refused as wrong_language.
      const addressCheck = d ? checkBodyAddressForm(d.body, d.language, COMPLIANCE_CONFIG) : null;
      // Read from the stored text alone, never from the offer flag: a BD edit after generation is what this catches (approvalChecks.checkTimeframeStated).
      const timeframeCheck = d ? checkTimeframeStated(d.subject, d.body, COMPLIANCE_CONFIG) : null;
      if (!m) rejected.push({ memberId: id, reason: "not_found" });
      // Step 1 cannot be re-approved because the member leaves "drafted"; a step 2 member STAYS "sent", so nothing
      // stopped a second approval from rewriting approvedAt and recomputing scheduledFor against a later `now` —
      // moving a send the BD had already settled. The unapprove path below has always guarded on approvedAt; this
      // one never did. Reachable from a stale tab, and bulk approval widens it from one member to the selection.
      // `d` undefined falls through to the no_draft branch, which keeps that reason distinct.
      else if (!(step === 1 ? canTransition(m.state as MemberState, "approved", "approve") : m.state === "sent" && m.reminderDueAt !== null && (d?.approvedAt ?? null) === null)) rejected.push({ memberId: id, reason: "not_approvable" });
      else if (!d) rejected.push({ memberId: id, reason: "no_draft" });
      else if (step === 1 && !checkStep1Subject(d.subject).ok) rejected.push({ memberId: id, reason: "reply_prefix_subject" });
      else if (bodyRefusal) rejected.push({ memberId: id, reason: bodyRefusal });
      else if (addressCheck && !addressCheck.ok) rejected.push({ memberId: id, reason: addressCheck.reason });
      else if (timeframeCheck && !timeframeCheck.ok) rejected.push({ memberId: id, reason: timeframeCheck.reason });
      else if (refusal) rejected.push({ memberId: id, reason: refusal });
      else if (step === 1) {
        const moment = resolveSequenceSend(when, { now, schedule: parseSchedule(m.schedule) });
        if (moment.ok) moments.set(id, moment.scheduledFor);
        else rejected.push({ memberId: id, reason: moment.reason });
      }
    }
    if (gated) {
      const gate = bulkApprovalGate(ids.filter((id) => drafts.has(id)).map((id) => ({ id, reviewed: drafts.get(id)!.reviewedAt !== null })));
      for (const id of gate.unreviewedIds) if (!rejected.some((r) => r.memberId === id)) rejected.push({ memberId: id, reason: "unreviewed" });
    }
    if (rejected.length) return { ok: false, error: "rejected", rejected } as const;

    let single: Date | undefined;
    for (const m of members) {
      const scheduledFor = step === 1 ? moments.get(m.id)! : reminderReleaseAt(m.reminderDueAt!, now, parseSchedule(m.schedule));
      if (step === 2) single = scheduledFor ?? undefined;
      await tx.update(sequenceDraft).set({ approvedAt: now, approvedByBdId: bdId, scheduledFor }).where(eq(sequenceDraft.id, drafts.get(m.id)!.id));
      if (step === 1) await tx.update(sequenceMember).set({ state: "approved" }).where(eq(sequenceMember.id, m.id));
      await tx.insert(auditLog).values(sequenceAuditRow("approve", { actorBdId: bdId, personId: m.personId, memberId: m.id, sequenceId: m.sequenceId, step, at: now }));
    }
    return { ok: true, approved: ids, ...(ids.length === 1 && single ? { scheduledFor: single } : {}) } as const;
  });
}

/** "Aprobar" on one card. Not gated by the review counter: approving one visible message is deliberate. */
export const approveMember = (bdId: string, memberId: string, step: ApprovalStep = 1, when?: SendChoice) => approve(bdId, [memberId], false, step, when);

/** "Aprobar y programar los M". The server re-asserts the review gate; one unreviewed member rejects the whole request. */
export const approveBulk = (bdId: string, memberIds: readonly string[], step: ApprovalStep = 1, when?: SendChoice) => approve(bdId, memberIds, true, step, when);

/** "Cancelar envio": approved -> drafted, approval cleared, actor recorded. A reminder (step 2) only loses its approval. */
export async function cancelApproval(bdId: string, memberId: string, step: ApprovalStep = 1): Promise<{ ok: true } | { ok: false; error: "not_found" | "not_approved" }> {
  return db.transaction(async (tx) => {
    const [m] = await tx
      .select({ state: sequenceMember.state, personId: sequenceMember.personId, sequenceId: sequenceMember.sequenceId })
      .from(sequenceMember)
      .innerJoin(sequence, eq(sequence.id, sequenceMember.sequenceId))
      .where(and(eq(sequenceMember.id, memberId), eq(sequence.ownerBdId, bdId)))
      .for("update", { of: sequenceMember });
    if (!m) return { ok: false, error: "not_found" } as const;
    if (step === 1 ? !canTransition(m.state as MemberState, "drafted", "cancel") : m.state !== "sent") return { ok: false, error: "not_approved" } as const;
    const cleared = await tx
      .update(sequenceDraft)
      .set({ approvedAt: null, approvedByBdId: null, scheduledFor: null })
      .where(and(eq(sequenceDraft.sequenceMemberId, memberId), eq(sequenceDraft.step, step), step === 2 ? isNotNull(sequenceDraft.approvedAt) : undefined))
      .returning({ id: sequenceDraft.id });
    if (step === REMINDER_STEP && !cleared.length) return { ok: false, error: "not_approved" } as const;
    // Back to drafted (or a reminder without approval): a hold about the DRAFT (wrong language, footer, address) goes with the approval just withdrawn; a send-side hold stays.
    await tx.update(sequenceMember).set({ ...(step === 1 ? { state: "drafted" } : {}), ...clearDraftHold() }).where(eq(sequenceMember.id, memberId));
    await tx.insert(auditLog).values(sequenceAuditRow("cancel", { actorBdId: bdId, personId: m.personId, memberId, sequenceId: m.sequenceId, step }));
    return { ok: true } as const;
  });
}

/**
 * "Adelantar recordatorio": the reminder becomes due now. It moves only the due date; approval, the reply check and the
 * daily cap still apply at release, and an unapproved reminder has no release instant (reminderReleaseAt).
 */
export async function advanceReminder(bdId: string, memberId: string): Promise<{ ok: true } | { ok: false; error: "not_found" }> {
  const owned = db.select({ id: sequence.id }).from(sequence).where(and(eq(sequence.id, sequenceMember.sequenceId), eq(sequence.ownerBdId, bdId)));
  const moved = await db
    .update(sequenceMember)
    .set({ reminderDueAt: new Date() })
    .where(and(eq(sequenceMember.id, memberId), eq(sequenceMember.state, "sent"), isNotNull(sequenceMember.reminderDueAt), exists(owned)))
    .returning({ id: sequenceMember.id });
  return moved.length ? { ok: true } : { ok: false, error: "not_found" };
}

export type RescheduleResult = { ok: true; scheduledFor: Date } | { ok: false; error: "not_found" | "not_approved" | "locked" | SendMomentRefusal };

/**
 * "Cambiar" and "Enviar ahora" on an approved card: moves the step 1 moment of a member that is still `approved`. Refused
 * ("locked") when it is due in under two minutes (the runner is about to take it); an overdue one (waiting for cap) can still
 * be moved. The runner's claim re-checks that the stored moment was not moved later since it read the candidate.
 */
export async function rescheduleApproved(bdId: string, memberId: string, when: SendChoice): Promise<RescheduleResult> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ state: sequenceMember.state, schedule: sequence.schedule, draftId: sequenceDraft.id, scheduledFor: sequenceDraft.scheduledFor })
      .from(sequenceMember)
      .innerJoin(sequence, eq(sequence.id, sequenceMember.sequenceId))
      .leftJoin(sequenceDraft, and(eq(sequenceDraft.sequenceMemberId, sequenceMember.id), eq(sequenceDraft.step, 1)))
      .where(and(eq(sequenceMember.id, memberId), eq(sequence.ownerBdId, bdId)))
      .for("update", { of: sequenceMember });
    if (!row) return { ok: false, error: "not_found" } as const;
    if (row.state !== "approved" || !row.draftId) return { ok: false, error: "not_approved" } as const;
    const now = new Date();
    const lead = row.scheduledFor ? row.scheduledFor.getTime() - now.getTime() : Infinity;
    if (lead >= 0 && lead < LOCK_MS) return { ok: false, error: "locked" } as const;
    const moment = resolveSequenceSend(when, { now, schedule: parseSchedule(row.schedule) });
    if (!moment.ok) return { ok: false, error: moment.reason } as const;
    await tx.update(sequenceDraft).set({ scheduledFor: moment.scheduledFor }).where(eq(sequenceDraft.id, row.draftId));
    return { ok: true, scheduledFor: moment.scheduledFor } as const;
  });
}
