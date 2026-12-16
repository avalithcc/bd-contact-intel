"use client";

import { useActionState, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { Dialog } from "@/components/Dialog";
import { AttachmentsField } from "@/components/email/AttachmentsField";
import { useEmailAttachments } from "@/components/email/useEmailAttachments";
import { BusyButton } from "@/components/forms/BusyButton";
import { PayrollConversionOffer } from "@/components/forms/PayrollConversionOffer";
import { RegisterChoice } from "@/components/forms/RegisterChoice";
import type { SpanishRegister } from "@/lib/outreach/spanishRegisterRule";
import type { AttachmentRef } from "@/lib/email/attachments/load";
import type { ContactRecordLabels } from "@/lib/contacts/labels";
import type { GenerateMessageLabels } from "@/lib/outreach/messageLabels";
import type { GenerateOutreachMessageResult } from "@/app/(app)/outreach/actions";
import { emailDraftBody } from "@/lib/outreach/emailDraftFormat";
import { nextUndoable } from "@/lib/outreach/generatedDraftUndo";
import { DEFAULT_MESSAGE_LANGUAGE, type MessageLanguage } from "@/lib/outreach/messageLanguage";
import { GenerateIcon } from "@/components/icons";
import { generateErrorText } from "@/lib/outreach/generateErrorText";

export interface ReplyDialogError {
  message: string;
  href?: string;
}

/**
 * "Responder"/"Insistir" on a synced thread. Same field/footer layout as the
 * "Correo" composer (QuickActions' EmailForm), with recipient and subject
 * read-only: Gmail threads by subject as well as by headers, so editing the
 * subject would silently split the conversation. The server re-derives both
 * (and the threading headers) from the stored thread; this dialog only
 * collects text.
 *
 * The AI draft is generated IN PLACE (approved mockup
 * openspec/changes/thread-reply-inline-generate/mockups/generar-sin-salir.html).
 * It used to swap in GenerateMessageDialog, which cost three presses instead of
 * one and showed a generated subject that is never sent. Two of that dialog's
 * controls cannot apply here and are deliberately absent:
 *
 * - Canal: a mail thread is mail. The action defaults to `email` when the
 *   field is missing, so omitting it is the same request, not a weaker one.
 * - The generated subject, and with it "Usar en correo": the reply's subject
 *   is server-derived, so showing another one would be a lie.
 *
 * GenerateMessageDialog stays as it is for the new-message case, where both
 * of those choices are real.
 */
export function ReplyDialog({
  labels: l,
  to,
  subject,
  busy,
  error,
  onCancel,
  onSubmit,
  generate,
}: {
  labels: ContactRecordLabels;
  to: string;
  subject: string;
  busy: boolean;
  error: ReplyDialogError | null;
  onCancel: () => void;
  onSubmit: (body: string, attachments: AttachmentRef[]) => void;
  /** The record page's generator, reused as this dialog's inline panel. */
  generate: {
    labels: GenerateMessageLabels;
    /** The register the contact's own country resolves to, and the name the help line quotes. */
    registerDefault: SpanishRegister;
    personName: string;
    boundAction: (
      prevState: GenerateOutreachMessageResult | null,
      formData: FormData,
    ) => Promise<GenerateOutreachMessageResult>;
  };
}) {
  const ids = useId();
  const [body, setBody] = useState("");
  const attachments = useEmailAttachments();
  const g = generate.labels;
  const [genState, genAction, generating] = useActionState<GenerateOutreachMessageResult | null, FormData>(
    generate.boundAction,
    null,
  );
  const [language, setLanguage] = useState<MessageLanguage>(DEFAULT_MESSAGE_LANGUAGE);

  // What the panel itself last wrote, and what it overwrote. Refs, not state:
  // the effect below must read the CURRENT body without taking `body` as a
  // dependency, which would re-run it on every keystroke and re-seed the
  // textarea while the BD types.
  const bodyRef = useRef("");
  const lastSeededRef = useRef<string | null>(null);
  const [undoable, setUndoable] = useState<string | null>(null);

  const editBody = (value: string) => {
    bodyRef.current = value;
    setBody(value);
    // Typing past a generation is the BD moving on deliberately; restoring the
    // older text after that would destroy the newer text instead of saving it.
    setUndoable(null);
  };

  // Write a fresh successful generation straight into the body the BD is
  // already looking at — this is what replaced "Usar en correo". Keyed on the
  // result object, which only changes when the action returns, so edits made
  // in between survive every other re-render.
  useEffect(() => {
    if (!genState?.ok) return;
    const next = emailDraftBody(genState);
    setUndoable((previous) => nextUndoable(previous, bodyRef.current, lastSeededRef.current));
    lastSeededRef.current = next;
    bodyRef.current = next;
    setBody(next);
  }, [genState]);

  const undo = () => {
    if (undoable === null) return;
    bodyRef.current = undoable;
    setBody(undoable);
    setUndoable(null);
  };

  // Closed without sending: whatever was uploaded for this reply is deleted from Storage.
  const cancel = () => {
    attachments.discardNew();
    onCancel();
  };

  const disabled = busy || generating;

  return (
    <Dialog
      open
      onClose={cancel}
      title={l.timelineReplyAction}
      wide
      // Escape, the backdrop and the "×" close by unmounting, which would throw
      // away a generation already paid for (and, while sending, leave the BD
      // unsure whether the mail went out). Cancel is disabled for the same
      // reason, so without this the lock had three ways around it.
      closeDisabled={disabled}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={cancel} disabled={disabled}>
            {l.cancel}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={disabled || attachments.totals.uploading || !body.trim()}
            onClick={() => body.trim() && onSubmit(body.trim(), attachments.refs)}
          >
            {l.emailSend}
          </button>
        </>
      }
    >
      {error && (
        <div className="error-text" role="alert">
          {error.message}
          {error.href && (
            <>
              {" "}
              <Link href={error.href}>{l.gmailReconnectLink}</Link>
            </>
          )}
        </div>
      )}
      <div className="field">
        <label className="label" htmlFor={`${ids}-to`}>
          {l.emailToLabel}
        </label>
        <input id={`${ids}-to`} className="input" value={to} disabled />
      </div>
      <div className="field">
        <label className="label" htmlFor={`${ids}-subject`}>
          {l.emailSubjectLabel}
        </label>
        <input id={`${ids}-subject`} className="input" value={subject} disabled />
        <span className="help">{l.replySubjectFixedHelp}</span>
      </div>
      {/* Its own form, not nested in another: the dialog's footer buttons are
          plain type="button" handlers, so this is the only form in the tree. */}
      <form action={genAction} aria-busy={generating}>
        <div className="row wrap reply-generate-row">
          <div className="field">
            <label className="label" htmlFor={`${ids}-language`}>
              {g.generateMessageLanguageLabel}
            </label>
            <select
              id={`${ids}-language`}
              className="select"
              name="messageLanguage"
              value={language}
              onChange={(e) => setLanguage(e.target.value as MessageLanguage)}
              disabled={disabled}
            >
              <option value="es">{g.messageLanguageEs}</option>
              <option value="en">{g.messageLanguageEn}</option>
              <option value="pt">{g.messageLanguagePt}</option>
            </select>
          </div>
          <BusyButton
            pending={generating}
            pendingLabel={g.generatingMessage}
            disabled={busy}
            className="btn btn-secondary btn-sm"
          >
            <GenerateIcon className="icon" />
            {genState?.ok ? g.regenerateMessage : g.generateMessageGenerateAction}
          </BusyButton>
          {/* Only after a generation replaced text the BD wrote — see generatedDraftUndo.ts. The alternative was a
              confirmation before overwriting, which would put back a modal on the very path this panel removed one from. */}
          {undoable !== null && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={undo}
              disabled={disabled}
              title={l.undoGeneratedBodyTitle}
            >
              {l.undoGeneratedBody}
            </button>
          )}
          {genState?.ok && genState.historyCount > 0 && (
            <p className="soft generate-message-history-hint">
              {(genState.historyCount === 1 ? g.generateMessageHistoryHintOne : g.generateMessageHistoryHintMany).replace(
                "{n}",
                String(genState.historyCount),
              )}
            </p>
          )}
        </div>
        <RegisterChoice labels={g} variant="full" defaultRegister={generate.registerDefault} personName={generate.personName} language={language} disabled={disabled} />
        <PayrollConversionOffer labels={g} variant="full" disabled={disabled} />
        {genState && !genState.ok && (
          <p className="text-danger generate-message-error">{generateErrorText(g.generateMessageErrors, genState)}</p>
        )}
      </form>
      <div className="field">
        <label className="label" htmlFor={`${ids}-body`}>
          {l.emailBodyLabel}
        </label>
        <textarea
          id={`${ids}-body`}
          className="textarea"
          value={body}
          onChange={(e) => editBody(e.target.value)}
          disabled={disabled}
        />
      </div>
      <AttachmentsField labels={l} attachments={attachments} disabled={disabled} />
    </Dialog>
  );
}
