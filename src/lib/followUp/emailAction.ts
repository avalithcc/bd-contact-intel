/**
 * The follow-up row's email button reads the situation (approved mockup
 * openspec/changes/follow-up-thread-reply/mockups/responder-en-el-hilo.html).
 * Pure: it only reads the two flags the queue row already carries and the
 * timeline entries the record page already loads, so it costs no query.
 */
export type EmailActionKind = "compose" | "insist" | "reply";

/**
 * `hasOwnThread`, NOT `emailedByMe`. The two differ on one row kind — a
 * sequence send — and for THIS decision the sequence send belongs on the
 * "there is a thread" side: it left through the BD's own mailbox and carries a
 * real `gmailThreadId`, so "Insistir" lands in the conversation that is
 * already open. `emailedByMe` means "you wrote this personally", which is the
 * right question for the "Le escribiste" badge and the wrong one here: it was
 * offering a cold "Correo", on a brand-new thread with a duplicate subject, to
 * contacts the BD had demonstrably already mailed.
 */
export function emailActionKind(row: { hasOwnThread: boolean; repliedToUs: boolean }): EmailActionKind {
  if (!row.hasOwnThread) return "compose";
  return row.repliedToUs ? "reply" : "insist";
}

/**
 * `?thread=latest` is its own vehicle on purpose: `?openAction=` feeds
 * QuickActions, which knows nothing about threads, and its whitelist stays as is.
 */
export const THREAD_PARAM_LATEST = "latest";

export function emailActionHref(personId: string, kind: EmailActionKind): string {
  if (kind === "compose") return `/contacts/${personId}?openAction=email`;
  return `/contacts/${personId}?thread=${THREAD_PARAM_LATEST}`;
}

const THREADABLE_TYPES = new Set(["email_sent", "reply_received", "auto_reply_received"]);

export interface ThreadCandidateEntry {
  id: string;
  type: string;
  /** Effective time (TimelineEntry.at), never the sync's created_at. */
  at: Date;
  actorBdId: string | null;
  visible: boolean;
  metadata: Record<string, unknown> | null;
}

/** The Gmail thread of the viewer's own newest synced mail with this person, or null. */
export function latestOwnThreadId(entries: readonly ThreadCandidateEntry[], meId: string): string | null {
  let best: { at: number; threadId: string } | null = null;
  for (const e of entries) {
    if (!e.visible || e.actorBdId !== meId || !THREADABLE_TYPES.has(e.type)) continue;
    const threadId = e.metadata?.gmailThreadId;
    if (typeof threadId !== "string" || !threadId) continue;
    if (!best || e.at.getTime() > best.at) best = { at: e.at.getTime(), threadId };
  }
  return best?.threadId ?? null;
}

export interface ThreadReplyResolution {
  openThreadId: string | null;
  /** Set when the thread is not synced: the record opens the normal composer instead. */
  fallbackAction: "email" | null;
}

export function resolveThreadReply(input: {
  requested: string | undefined;
  entries: readonly ThreadCandidateEntry[];
  meId: string;
}): ThreadReplyResolution {
  if (input.requested !== THREAD_PARAM_LATEST) return { openThreadId: null, fallbackAction: null };
  const openThreadId = latestOwnThreadId(input.entries, input.meId);
  return openThreadId ? { openThreadId, fallbackAction: null } : { openThreadId: null, fallbackAction: "email" };
}
