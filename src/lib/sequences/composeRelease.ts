/**
 * The body of a released Sequence email: the BD's message, then the BD's signature, then the compliance footer last.
 * Pure. Separate from composeEmailBody (scheduled and one-off email, which have no footer) so those callers cannot change.
 *
 * - No usable signature (NULL, blank, or one that sanitizes to nothing): the stored plain body is returned untouched,
 *   byte for byte, so a BD without a signature sends exactly what was sent before this existed.
 * - Signature: HTML. Message and footer are escaped like composeEmailBody escapes, EXCEPT the per-recipient unsubscribe
 *   URL, which stays a real `<a href>` (it is the legal opt-out; escaping it into dead text would defeat it).
 * - Footer not recognised (the BD edited it beyond a few dashes or blank lines; splitFooter): the signature goes at the very
 *   end and the text is not rewritten. A footer is never synthesised here. In that case the signature can follow the link,
 *   and the text keeps the message's own size, because nothing here can tell which part of it is the footer.
 *
 * ONE link, ONE variable. The unsubscribe link is extracted here, from the footer splitFooter identified (the whole body
 * when there is none), and returned alongside the content. The caller builds the List-Unsubscribe header from that same
 * `link` and the anchor below is built from it too, so the header and the visible link cannot name different tokens. This
 * also fixes a pre-existing header bug: extraction used to take the FIRST match in the body, so a body holding two links
 * (an older footer pasted mid-message) named the wrong token in the header even before signatures existed.
 */
import type { MessageContent } from "@/lib/gmail/rawMessage";
import { escapeHtml } from "@/lib/signature/compose";
import { sanitizeSignatureHtml } from "@/lib/signature/sanitize";
import { splitFooter } from "./complianceFooter";
import { extractUnsubscribeUrl } from "./complianceGate";
import { OPT_OUT_LINK_LABEL, type ComplianceConfig } from "./config";

/**
 * The compliance block is set smaller and greyer than the message, so it stops competing with what the BD wrote
 * (owner request, 2026-10-22). INLINE styles only: mail clients strip `<style>` blocks, so a stylesheet would leave the
 * footer unstyled in most inboxes.
 *
 * MIN_FOOTER_PX is a floor, not a preference. CAN-SPAM requires the opt-out to be "clear and conspicuous", so this text
 * may be quieter than the message but never hidden. Do not take it below the floor to win vertical space; a footer
 * nobody can read is the same legal exposure as no footer.
 *
 * Moved from 12 to 11 on 2026-12-11. OWNER DECISION, asked twice: he was told the floor existed, what it is for, and
 * that lowering it trades legal exposure for vertical space, and he chose it anyway ("tiene que ser pequeña la font de
 * ahí"). Recorded here rather than argued again, the same way SANCTIONED_COUNTRIES records that Venezuela stays
 * mailable. 11px still renders legibly at default zoom in Gmail, Outlook and Apple Mail.
 *
 * 10 is the hard floor and needs his explicit word for the same reason this one did: below it, mail clients start
 * clamping on mobile and "clear and conspicuous" stops being arguable. Never set this from a styling request alone.
 */
const MIN_FOOTER_PX = 11;
const FOOTER_STYLE = `font-size:${MIN_FOOTER_PX}px;line-height:1.5;color:#6b7280`;
/**
 * The unsubscribe anchor keeps a link colour of its own, in EVERY position. Without it the anchor inherits the footer's
 * grey and stops reading as something you can click — which is precisely the conspicuousness the footer exists to provide.
 */
const LINK_STYLE = "color:#2563eb;text-decoration:underline";

const escape = (s: string) => escapeHtml(s).replace(/\r\n|\r|\n/g, "<br>");
const anchor = (href: string, label: string) => `<a href="${escapeHtml(href)}" style="${LINK_STYLE}">${escapeHtml(label)}</a>`;

function lines(text: string, link: string | null): string {
  if (!link) return escape(text);
  return text.split(link).map(escape).join(anchor(link, link));
}

/**
 * The FOOTER's own rendering: the link goes on OPT_OUT_LINK_LABEL and the raw URL is NOT printed. The printed URL was
 * ~85 of the footer's ~220 characters and was what made it read as a mailing (owner request, 2026-12-11). A labelled
 * anchor is also MORE conspicuous than a bare URL, not less, which is the direction CAN-SPAM cares about.
 *
 * Nothing is lost for a client without HTML: the text/plain alternative is derived from this HTML, and
 * htmlToOutboundText renders a labelled anchor as `label <href>`, so the URL is still there. That derivation is also
 * why the label has to be the LAST token of the sentence — see OPT_OUT_LINK_LABEL in config.ts.
 *
 * Only the exact shape buildFooter produces is rewritten: sentence ending in the label, one space, the URL. Anything
 * else — a retired sentence with no label, or a footer a BD edited by hand — falls back to printing the URL, because a
 * footer this function does not recognise must still carry a working mechanism.
 */
function footerLines(text: string, link: string | null): string {
  if (!link) return escape(text);
  // Trailing whitespace is TRIMMED before the shape is matched. A BD who saves the draft with a stray newline or space
  // after the URL - an ordinary textarea edit - otherwise fell straight through to the fallback, and that draft alone
  // went out with the raw URL printed while every other one did not. Found by review before this shipped.
  const tail = text.trimEnd();
  const label = Object.values(OPT_OUT_LINK_LABEL).find((l) => tail.endsWith(`${l} ${link}`));
  if (!label) return lines(text, link);
  const head = tail.slice(0, tail.length - `${label} ${link}`.length);
  return escape(head) + anchor(link, label);
}

/*
 * Why the dashes line survives in the HTML part too, even though the footer already sits in its own quieter div:
 * the text/plain ALTERNATIVE is derived from this HTML (see gmail/send.ts), and that is the version a client without
 * HTML shows. There the dashes are the only thing marking where the message ends. Stripping them to win one line of
 * vertical space silently removed the separator from the fallback — caught by the plain-text ordering test.
 */
export function composeReleaseBody(
  body: string,
  signatureHtml: string | null | undefined,
  config: ComplianceConfig,
): { link: string | null; content: MessageContent } {
  const parts = splitFooter(body, config);
  const link = (parts && extractUnsubscribeUrl(parts.footer)) || extractUnsubscribeUrl(body);
  const signature = signatureHtml ? sanitizeSignatureHtml(signatureHtml) : "";
  if (signature === "") return { link, content: { body } };
  if (!parts) return { link, content: { bodyHtml: `<div>${lines(body, link)}</div><br><div>${signature}</div>` } };
  return {
    link,
    content: { bodyHtml: `<div>${lines(parts.message.trimEnd(), link)}</div><br><div>${signature}</div><br><div style="${FOOTER_STYLE}">${footerLines(parts.footer, link)}</div>` },
  };
}
