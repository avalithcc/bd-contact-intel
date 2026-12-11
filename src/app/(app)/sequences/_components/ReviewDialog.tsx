"use client";

import { useEffect, useId, useReducer, useState, type FormEvent } from "react";
import { Dialog } from "@/components/Dialog";
import { EyeIcon, GenerateIcon, InfoIcon, WarningIcon } from "@/components/icons";
import { SendSplitButton } from "@/components/send/SendSplitButton";
import { resolveRecipientZone } from "@/lib/sendSchedule/zones";
import { memberDraftMismatch } from "@/lib/sequences/audienceCard";
import { draftVersion } from "@/lib/sequences/draftVersion";
import { INITIAL_RELOAD, reloadKey, reloadReducer } from "@/lib/sequences/reviewReload";
import type { SendChoice } from "@/lib/sequences/sendMoment";
import type { DetailMember } from "@/lib/sequences/detailQueries";
import { reviewView, type ReviewFooterId } from "@/lib/sequences/reviewDialog";
import type { Schedule } from "@/lib/sequences/schedule";
import { agoText, fill, miamiWhen, type SequenceLabels } from "@/lib/sequences/viewText";
import type { OnReviewAction } from "./actions";
import { LanguageMismatchAlert, languageWord } from "./LanguageMismatch";
import { approvalSchedule, cadenceHint, type SequenceSendContext } from "./sendContext";
import { BusyButton } from "@/components/forms/BusyButton";

type Props = {
  open: boolean;
  onClose: () => void;
  member: DetailMember | null;
  step: 1 | 2;
  fromAddress: string;
  schedule: Schedule;
  /** The "Señales usadas" chips, already worded by the container from the generator input (never from model output). Null when they cannot be known (an admin reading another BD's Sequence): the block is then left out, because "none registered" would be false. */
  signals: string[] | null;
  now: Date;
  labels: SequenceLabels;
  /** The viewer owns the Sequence: only then may the notice say the email leaves under THEIR name. */
  ownView: boolean;
  /** Another BD's Sequence: the neutral read-only notice replaces the editing notice and the only footer action is "Cerrar". */
  readOnly?: boolean;
  ownerName?: string;
  onAction: OnReviewAction;
  busy?: boolean;
  /** A draft is being generated elsewhere on the screen: a second generation would collide with it (generationLock.ts). */
  regenerateLocked?: boolean;
  /** A generation is in flight for THIS member: the regenerate buttons show a spinner instead of only going disabled. */
  generating?: boolean;
  error?: string | null;
  /** The server refused the review mark: the text shown here is not the stored one. The draft stays unreviewed. */
  stale?: boolean;
  /** The shared send control: labels, the cadence and the state of the last server call. */
  send: SequenceSendContext;
};

/** A reload whose refetch never answers frees the button after this long. */
const RELOAD_TIMEOUT_MS = 10_000;

export function ReviewDialog({ open, onClose, member: m, step, fromAddress, schedule, signals, now, labels: l, ownView, readOnly = false, ownerName = "", onAction, busy = false, regenerateLocked = false, generating = false, error = null, stale = false, send }: Props) {
  const formId = useId();
  const view = m ? reviewView(m, step, schedule, now, readOnly) : null;
  const memberId = m?.memberId;
  const [reload, dispatch] = useReducer(reloadReducer, INITIAL_RELOAD);
  const { reads, pending } = reload;
  const version = view ? draftVersion(view.draft.generatedAt, view.draft.editedAt) : null;
  const reloadAt = memberId ? reloadKey(memberId, step) : null;
  useEffect(() => { dispatch({ type: "props", open, key: reloadAt, marker: m }); }, [open, reloadAt, m]);
  // The clock does NOT run while a generation is in flight for this member. The timeout exists to free the button when a
  // refetch never answers, and ten seconds is the right patience for a refetch - but a subject regeneration is a model
  // call that routinely outlasts it, and a timeout that fired mid-generation cleared `pending`, so the refreshed text
  // arrived to a reducer that ignores everything while idle and the form never re-seeded. That is the original bug
  // back again, only intermittently, which is strictly worse than always. The clock starts when the generation ends.
  useEffect(() => {
    if (!pending || generating) return;
    const t = setTimeout(() => dispatch({ type: "timeout" }), RELOAD_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [pending, generating]);
  // "Revisado" is an explicit act: opening, closing, Esc and the backdrop mark nothing. The version it sends is the one of
  // the render the form was MOUNTED with (re-taken per open, per member/step and per reload), which is the text the person
  // read: a background refresh that moves the stored text on must make the server refuse with "stale", not be sent along.
  const mountKey = `${memberId}-${step}-${reads}`;
  const [mounted, setMounted] = useState<{ key: string; version: string } | null>(null);
  if (!open && mounted) setMounted(null);
  else if (open && version && mounted?.key !== mountKey) setMounted({ key: mountKey, version });
  // Unsaved edits block the mark. The form is UNCONTROLLED, so marking reports the STORED text: clicking "Revisado"
  // with typed text in the box marked the stored version and closed, throwing the edits away in silence AND leaving
  // the draft marked - so a bulk approval would then send the text the BD thought they had replaced. Keyed to
  // mountKey, so a reload, a member switch or a reopen starts clean without a reset effect.
  const [dirtyKey, setDirtyKey] = useState<string | null>(null);
  const dirty = dirtyKey === mountKey;
  // `busy` is ONE prop shared by save, approve and the mark, so it cannot say which of them is running: spinning all
  // three would be a lie and spinning none left the dialog's most-clicked button with no feedback at all. Remember the
  // control that was pressed and give the spinner only to that one. Cleared when the action settles (same
  // derive-during-render shape as `mounted` above), so a refusal does not leave a button spinning forever.
  const [pressed, setPressed] = useState<ReviewFooterId | null>(null);
  if (!busy && pressed) setPressed(null);
  if (!m || !view) return null;

  /**
   * Arm the reload machinery BEFORE an action that rewrites the stored draft.
   *
   * The form is UNCONTROLLED (`defaultValue`), so React writes the text into the inputs once, at mount. Fresh data from
   * router.refresh() changes the props and nothing else: only a remount re-seeds the DOM, and the only thing that
   * remounts is `reads` advancing in reloadReducer. That reducer ignores every event while `pending` is null
   * (reviewReload.ts line 22), so an action that did not arm it left the new text sitting in the props, invisible,
   * until the dialog was closed and reopened. The owner hit exactly that regenerating a subject: "si bien indica que se
   * hace, no lo muestra en el modal, debo salir del modal y volver a abrir el borrador."
   *
   * Both callers go through here so they cannot drift: the next action that rewrites the draft from inside this dialog
   * must call it too, or it will have the same silent staleness.
   */
  function armReload() {
    if (!m) return;
    dispatch({ type: "click", key: reloadKey(m.memberId, step), marker: m });
  }

  const name = [m.firstName, m.lastName].filter(Boolean).join(" ") || l.unnamed;
  // An unapproved step 1 draft in another language than today's: the exits are in the alert, Aprobar waits (the server refuses it too).
  const mismatch = !view.readOnly && step === 1 && view.kind === "draft" ? memberDraftMismatch(m) : null;
  const helpId = `${formId}-language-help`;
  const blockedTitle = mismatch ? fill(l.languageMismatch.approveTitle, { draft: languageWord(mismatch.draft, l), now: languageWord(mismatch.now, l) }) : undefined;
  const title = [name, [m.jobTitle?.trim() || l.noTitle, m.company && `${l.headlineAt} ${m.company}`].filter(Boolean).join(" ")].join(" · ");
  const when = (d: Date) => { const w = miamiWhen(d, now); return `${w.ddmm} ${w.hhmm}`; };
  // Null for a member stopped before anything was sent: there is no cadence to show (reviewDialog.ts kindOf).
  const { cadence } = view;
  const editedAgo = view.editedAt ? agoText(view.editedAt, now, l) : "";
  const step1Lead = !cadence ? null : cadence.step1.kind === "sent" ? fill(l.emailSent, { ago: agoText(cadence.step1.at, now, l) }) : cadence.step1.kind === "scheduled" ? l.reviewReleases : l.reviewReleasesIfApproved;

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (view?.readOnly || !memberId) return;
    const intent = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value");
    const data = new FormData(e.currentTarget);
    if (intent === "save") onAction({ type: "save", memberId, step, subject: String(data.get("subject") ?? ""), body: String(data.get("body") ?? "") });
    // The reminder (step 2) is approved with a plain button: it has no choice of moment.
    if (intent === "approve") onAction({ type: "approve", memberId, step, subject: String(data.get("subject") ?? ""), body: String(data.get("body") ?? "") });
  }
  /** The split button is outside the form's submit flow, so it reads the text as it stands in the form. */
  const approveWith = (when: SendChoice) => {
    const form = document.getElementById(formId);
    if (!(form instanceof HTMLFormElement) || !memberId) return;
    const data = new FormData(form);
    return onAction({ type: "approve", memberId, step, subject: String(data.get("subject") ?? ""), body: String(data.get("body") ?? ""), when });
  };
  // Always asks the server without a confirmation: it refuses to overwrite an edit and the container then confirms with the BD.
  const footerButton = (id: ReviewFooterId) =>
    id === "regenerate" ? (
      // The spinner is the point: this used to only go disabled, and the dialog read as frozen while the model ran.
      <BusyButton key={id} type="button" pending={generating} pendingLabel={l.generating} className="btn btn-ghost" disabled={busy || regenerateLocked} onClick={() => onAction({ type: "regenerate", memberId: m.memberId, step })}>
        <GenerateIcon className="icon" />
        {l.reviewRegenerate}
      </BusyButton>
    ) : id === "regenerateSubject" ? (
      // Offered HERE because this is where a BD reads the subject and decides it is weak. It was first shipped only in
      // the card's "⋯" menu, and the owner looked for it in this dialog, which is the obvious place to want it.
      <BusyButton key={id} type="button" pending={generating} pendingLabel={l.generating} className="btn btn-ghost" disabled={busy || regenerateLocked} onClick={() => { armReload(); onAction({ type: "regenerateSubject", memberId: m.memberId }); }}>
        <GenerateIcon className="icon" />
        {l.reviewRegenerateSubject}
      </BusyButton>
    ) : id === "reviewed" ? (
      // The container closes the dialog when the server accepts the mark; a refusal ("stale") keeps it open with the notice.
      <BusyButton key={id} type="button" pending={busy && pressed === id} pendingLabel={l.reviewMarkReviewed} className="btn btn-secondary" disabled={busy || !mounted || dirty} title={dirty ? l.reviewMarkReviewedDirty : l.reviewMarkReviewedHelp} onClick={() => { if (mounted && !dirty) { setPressed(id); onAction({ type: "markReviewed", memberId: m.memberId, step, version: mounted.version }); } }}>{l.reviewMarkReviewed}</BusyButton>
    ) : id === "approve" && step === 1 ? (
      <SendSplitButton
        key={id}
        labels={send.labels}
        primaryLabel={l.reviewApproveNow}
        busy={busy}
        disabled={mismatch !== null}
        title={blockedTitle}
        describedBy={mismatch ? helpId : undefined}
        error={send.error}
        schedule={approvalSchedule(send, [{ name, zone: resolveRecipientZone(m.place ?? {}) }], "one")}
        cadence={{ hint: cadenceHint(now, send.schedule, l), onPick: () => approveWith({ kind: "cadence" }) }}
        onSendNow={() => approveWith({ kind: "now" })}
        onSchedule={async (slot) => { await approveWith({ kind: "at", ...slot }); }}
      />
    ) : (
      <BusyButton key={id} type="submit" form={formId} value={id} pending={busy && pressed === id} pendingLabel={id === "approve" ? l.reviewApprove : l.reviewSave} className={`btn ${id === "approve" ? "btn-primary" : "btn-secondary"}`} disabled={busy || (id === "approve" && mismatch !== null)} title={id === "approve" ? blockedTitle : undefined} ariaDescribedBy={id === "approve" && mismatch ? helpId : undefined} onClick={() => setPressed(id)}>{id === "approve" ? l.reviewApprove : l.reviewSave}</BusyButton>
    );

  /**
   * `.dialog-footer .left` is `margin-right: auto`, which only works for ONE left-aligned item: with two, the first
   * gets its own auto margin and is pushed past the modal's edge, and the footer does not wrap. That is exactly what
   * happened when "Regenerar solo el asunto" made this footer go from three buttons to four.
   *
   * "Revisado" goes in the right group, between save and approve: a second `.left` is the trap above. The footer wraps
   * (`.dialog-footer` is `flex-wrap: wrap`), so five controls in a 720px dialog drop to a second line instead of overflowing.
   *
   * So the two regenerates share a single `.left` group, which is what that class was drawn for.
   */
  const footerRow = () => {
    const left = view.footer.filter((id) => id === "regenerate" || id === "regenerateSubject");
    const right = view.footer.filter((id) => id !== "regenerate" && id !== "regenerateSubject");
    return (
      <>
        {left.length > 0 && <div className="row left" style={{ gap: "var(--space-sm)" }}>{left.map(footerButton)}</div>}
        {right.map(footerButton)}
      </>
    );
  };

  return (
    <Dialog open={open} onClose={onClose} title={title} wide closeDisabled={busy}
      footer={view.readOnly ? <button type="button" className="btn btn-secondary" onClick={onClose}>{l.reviewClose}</button> : mismatch || error ? (
        // The help line lives IN the footer so it cannot scroll away from the disabled button it explains — and the
        // REFUSAL belongs here for the same reason. It used to render on the last line of the form below, which on a
        // long draft puts it below the fold while the buttons stay pinned here: the BD pressed "Aprobar y enviar ahora"
        // and the dialog looked frozen, saying nothing. Reported that way on 2026-12-11 against usted_address_form.
        <div className="stack-sm" style={{ width: "100%" }}>
          {mismatch && <p className="help" id={helpId}>{l.languageMismatch.dialogApproveHelp}</p>}
          {error && <span className="error-text" role="alert">{error}</span>}
          <div className="row wrap" style={{ justifyContent: "flex-end", gap: "var(--space-sm)" }}>{footerRow()}</div>
        </div>
      ) : footerRow()}>
      <form id={formId} className="stack" onSubmit={submit} onInput={() => setDirtyKey(mountKey)} key={`${m.memberId}-${step}-${reads}`}>
        {(stale || pending !== null) && (
          <div className="alert alert-warn" role="alert">
            <WarningIcon className="icon" />
            <div className="grow">{l.reviewStaleNotice}</div>
            <button type="button" className="btn btn-secondary btn-sm" disabled={pending !== null} onClick={() => { armReload(); onAction({ type: "reloadCurrent", memberId: m.memberId, step }); }}>{l.reviewStaleReload}</button>
          </div>
        )}
        {mismatch && <LanguageMismatchAlert m={m} mismatch={mismatch} name={name} l={l} ownView={ownView} explain busy={busy} locked={regenerateLocked} onRegenerate={() => onAction({ type: "regenerate", memberId: m.memberId, step })} onKeep={() => onAction({ type: "keepLanguage", memberId: m.memberId, step })} />}
        {readOnly ? (
          <div className="alert alert-neutral"><EyeIcon className="icon" /><div>{fill(l.readOnlyDialogNotice, { owner: ownerName })}</div></div>
        ) : (
        <div className="alert alert-info">
          <InfoIcon className="icon" />
          <div>
            {view.kind === "sent" && l.reviewSentNotice}
            {view.kind === "stopped" && l.reviewStoppedNotice}
            {view.kind === "reminder" && fill(l.reviewReminderNotice, { date: miamiWhen(m.sentAt ?? now, now).ddmm })}
            {view.kind === "approved" && fill(l.reviewApprovedNotice, { ago: view.draft.approvedAt ? agoText(view.draft.approvedAt, now, l) : "" })}
            {(view.kind === "draft" || view.kind === "reminder") && view.edited && <> {l.reviewEditedLead} <strong>{ownView ? l.reviewEditedStrong : l.reviewEditedStrongOther}</strong>{fill(ownView ? l.reviewEditedRest : l.reviewEditedRestOther, { ago: editedAgo })} {ownView ? l.reviewEditedTail : l.reviewEditedTailOther}</>}
            {(view.kind === "draft" || view.kind === "reminder") && !view.edited && <> {l.reviewNotice} <strong>{l.reviewNoticeStrong}</strong> {ownView ? l.reviewNoticeTail : l.reviewNoticeTailOther}</>}
          </div>
        </div>
        )}
        {!view.readOnly && signals && (
          <div className="field"><span className="label">{l.reviewSignals}</span>
            {signals.length > 0 ? <div className="row wrap row-xs">{signals.map((s) => <span key={s} className="chip">{s}</span>)}</div> : <p className="help">{l.reviewSignalsNone}</p>}
            <p className="help">{view.edited ? <>{l.reviewSignalsEditedLead} <strong>{l.reviewSignalsEditedStrong}</strong> {ownView ? l.reviewSignalsEditedTail : l.reviewSignalsEditedTailOther}</> : l.reviewSignalsHelp}</p>
          </div>
        )}
        <div className="field"><label className="label" htmlFor={`${formId}-to`}>{l.reviewTo}</label>
          <input className="input" id={`${formId}-to`} type="text" value={m.email ?? l.reviewNoEmail} readOnly />
          <p className="help">{l.reviewFrom} <strong>{fromAddress}</strong> · {fill(l.reviewLogged, { name })}</p>
        </div>
        <div className="field"><label className="label" htmlFor={`${formId}-subject`}>{l.reviewSubject}</label>
          {/* `required` catches the empty case in the browser; saveDraftEdit still refuses a whitespace-only value,
              and the container surfaces that through `error`. A readOnly field is barred from validation, so the
              read-only variant is unaffected. */}
          <input className="input" id={`${formId}-subject`} name="subject" type="text" defaultValue={view.draft.subject} readOnly={view.readOnly} required />
        </div>
        <div className="field"><label className="label" htmlFor={`${formId}-body`}>{l.reviewBody}{mismatch && <> <span className="badge badge-warn">{fill(l.languageMismatch.dialogBodyBadge, { draft: languageWord(mismatch.draft, l) })}</span></>}</label>
          <textarea className="textarea" id={`${formId}-body`} name="body" rows={11} defaultValue={view.draft.body} readOnly={view.readOnly} required />
          {!view.readOnly && <p className="help">{l.reviewBodyHelp}</p>}
          {/* Plain `help`: the mockup never drew this warning, so it has no approved emphasis style. Styling it is a
              PR 13 visual-review question; saying it at all is not optional. */}
          {view.kind === "approved" && !view.readOnly && <p className="help">{l.reviewApprovedEditWarning}</p>}
        </div>
        {cadence && (
          <div className="field"><span className="label">{l.reviewCadence}</span>
            <div className="assoc">
              <div className="assoc-row"><span className="badge badge-mono">{l.cadenceStep1}</span><span className="grow">
                {step === 1 && cadence.step1.kind === "ifApprovedNow" ? (
                  <>{l.reviewChoiceLead} <strong>{l.reviewChoiceStrong}</strong>{l.reviewChoiceTail}</>
                ) : (
                  <>{step1Lead}{cadence.step1.kind !== "sent" && <> <strong>{when(cadence.step1.at)}</strong> {l.reviewMiami}</>}</>
                )}
              </span></div>
              <div className="assoc-row"><span className="badge badge-mono">{l.cadenceStep2}</span><span className="grow">{l.reviewReminderOn} <strong>{miamiWhen(cadence.reminderAt, now).ddmm}</strong>{l.cadenceStep2Tail}</span></div>
            </div>
          </div>
        )}
      </form>
    </Dialog>
  );
}
