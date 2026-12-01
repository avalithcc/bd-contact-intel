"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { Dialog } from "@/components/Dialog";
import { AttachmentsField } from "@/components/email/AttachmentsField";
import { useEmailAttachments } from "@/components/email/useEmailAttachments";
import type { AttachmentRef } from "@/lib/email/attachments/load";
import type { ContactRecordLabels } from "@/lib/contacts/labels";
import type { GenerateMessageLabels } from "@/lib/outreach/messageLabels";
import type { GenerateOutreachMessageResult } from "@/app/(app)/outreach/actions";
import { GenerateIcon } from "@/components/icons";
import { GenerateMessageDialog } from "./GenerateMessageDialog";

export interface ReplyDialogError {
  message: string;
  href?: string;
}

/**
 * "Responder" on a synced thread. Same field/footer layout as the "Correo"
 * composer (QuickActions' EmailForm), with recipient and subject read-only:
 * Gmail threads by subject as well as by headers, so editing the subject
 * would silently split the conversation. The server re-derives both (and the
 * threading headers) from the stored thread; this dialog only collects text.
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
  /** "Redactar con IA": same generator as the record page's email panel. */
  generate: {
    title: string;
    labels: GenerateMessageLabels;
    boundAction: (
      prevState: GenerateOutreachMessageResult | null,
      formData: FormData,
    ) => Promise<GenerateOutreachMessageResult>;
  };
}) {
  const ids = useId();
  const [body, setBody] = useState("");
  const attachments = useEmailAttachments();
  // While open, the generator replaces this dialog (as in QuickActions). This
  // component stays mounted, so the typed body and uploads survive the swap.
  const [generating, setGenerating] = useState(false);
  // Closed without sending: whatever was uploaded for this reply is deleted from Storage.
  const cancel = () => {
    attachments.discardNew();
    onCancel();
  };

  if (generating) {
    return (
      <GenerateMessageDialog
        title={generate.title}
        onClose={() => setGenerating(false)}
        boundAction={generate.boundAction}
        labels={generate.labels}
        useInEmailLabel={l.useInEmailAction}
        onUseInEmail={(_subject, generatedBody) => {
          // Body only: the subject of a thread reply is fixed. The server
          // re-derives it from the stored messages and ignores any client
          // value, so applying the generated subject would be a lie.
          setBody(generatedBody);
          setGenerating(false);
        }}
      />
    );
  }

  return (
    <Dialog
      open
      onClose={cancel}
      title={l.timelineReplyAction}
      wide
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={cancel} disabled={busy}>
            {l.cancel}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || attachments.totals.uploading || !body.trim()}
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
      </div>
      <div className="field">
        <label className="label" htmlFor={`${ids}-body`}>
          {l.emailBodyLabel}
        </label>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setGenerating(true)} disabled={busy}>
          <GenerateIcon className="icon" />
          {l.generateMessageCta}
        </button>
        <textarea
          id={`${ids}-body`}
          className="textarea"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          disabled={busy}
        />
      </div>
      <AttachmentsField labels={l} attachments={attachments} disabled={busy} />
    </Dialog>
  );
}
