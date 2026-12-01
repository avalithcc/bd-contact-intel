import type { OutreachHistoryMessage } from "./messagePrompt";
import { stripQuotedReply } from "./quotedReply";

/** The `email_message` columns the history needs; the reader selects exactly these. */
export interface EmailHistoryRow {
  direction: string;
  subject: string | null;
  bodyText: string | null;
  bodyTruncated: boolean;
  sentAt: Date;
}

/**
 * Maps `email_message` rows (newest first, as the reader fetches them) to the prompt's history, oldest to newest.
 *
 * Direction: 'outbound' is "sent" (the BD wrote it). EVERYTHING else is "received", not only 'inbound': the column is a
 * free text field, and attributing an unknown row to the BD would make the model claim the BD said something the contact
 * wrote. The prompt labels "received" as THEM, the safe side to err on. Automatic mail (bounces, out-of-office) never
 * reaches here, the reader filters it in SQL.
 *
 * `bodyTruncated` rows are KEPT and used as they are. The cap (truncateBodyText.MAX_BODY_TEXT_BYTES, 256 KiB) cuts the
 * END of a very long body, while the prompt only reads the first MAX_HISTORY_MESSAGE_CHARS (600) of each message, so a
 * truncated body still holds every character the model will ever see. Dropping it would delete the very long thread the BD
 * most needs to follow up on.
 *
 * Content is "Subject: ...\n\nbody" so a follow-up can see what the first mail was about; a row with neither a subject
 * nor a body has nothing to react to and is dropped. Never mutates `rows`.
 */
export function emailRowsToHistory(rows: readonly EmailHistoryRow[]): OutreachHistoryMessage[] {
  const history: OutreachHistoryMessage[] = [];
  for (const r of [...rows].reverse()) {
    const subject = r.subject?.trim() ?? "";
    // The quoted tail is OUR OWN text coming back to us. The prompt keeps only the first 600 characters of each
    // message, so leaving it in spends that window re-reading the pitch we already sent instead of reaching what the
    // contact actually wrote. stripQuotedReply refuses to cut whenever it cannot tell, so a body it does not
    // recognise is passed through exactly as before.
    const body = stripQuotedReply(r.bodyText?.trim() ?? "").trim();
    if (!subject && !body) continue;
    history.push({
      sentAt: r.sentAt,
      direction: r.direction === "outbound" ? "sent" : "received",
      content: [subject ? `Subject: ${subject}` : "", body].filter(Boolean).join("\n\n"),
    });
  }
  return history;
}

/**
 * Lays the fetched history over the input `buildPersonMessageInput` produced.
 *
 * This exists as its own named function ONLY so the override can be tested. The
 * builder deliberately returns `history: []` and has no DB access (R6: it never
 * reads message content), so the history has to be applied afterwards — and the
 * spread order is the whole feature. Written the other way round,
 * `{ history, ...built }`, the builder's empty array wins, every draft silently
 * goes back to being a cold email, and NOTHING fails: no error, no type
 * complaint, just a worse message. Inline in the action that was one reorder
 * away from undoing the change with no test to catch it.
 */
export function withEmailHistory<T extends { history: OutreachHistoryMessage[] }>(
  built: T,
  history: OutreachHistoryMessage[],
): T & { historySource: "email" } {
  // `historySource` travels WITH the messages, never set separately by the caller: the prompt names the channel of
  // whatever is in this block, and the one thing that must never happen is the label drifting from the data. The other
  // reader (/outreach, getRecentOutreachHistory) passes real LinkedIn messages and labels itself.
  return { ...built, history, historySource: "email" };
}
