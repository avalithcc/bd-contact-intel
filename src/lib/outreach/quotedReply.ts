/**
 * Cuts the quoted tail off a reply body, so the prompt's history shows what the person WROTE rather than our own mail
 * coming back to us.
 *
 * WHAT THE WIN ACTUALLY IS, because it decides how careful this has to be. `buildOutreachMessagePrompt` keeps the first
 * MAX_HISTORY_MESSAGE_CHARS (600) of each history message, and a quote normally sits at the END, so for a top-posted
 * reply the contact's own words are ALREADY inside the window. The gain is not "we finally see the reply" — it is that
 * the model stops reading our own pitch echoed back inside the contact's message, where it can be mistaken for
 * something the contact said. Worth having, and nowhere near worth a wrong cut.
 *
 * THE FAILURE DIRECTIONS ARE NOT SYMMETRIC. Cutting too little costs nothing: the prompt behaves exactly as it did.
 * Cutting too much deletes what the contact wrote, silently, inside a prompt that is then paraphrased into an email and
 * SENT. Refusing is always the safe answer.
 *
 * THE RULE: cut at the earliest marker ONLY when every non-blank line after it is quote-prefixed (">"). That is
 * provable rather than heuristic — if every remaining line is quoted, no sentence of the contact's can be below the
 * cut. Everything else comes back untouched, including:
 *
 *  - Interleaved answers ("> question" / answer / "> question" / answer), where the replies live BETWEEN quoted lines.
 *  - Bottom-posting, where a greeting sits on top and the real answer is under the quote.
 *  - A forwarded block pasted as plain text (an Outlook separator, a "De:/Enviado:" header), which may well carry the
 *    substance — a referral's phone number, a job description the contact wants us to read.
 *  - Prose that merely begins a line with ">", such as a margin or a bullet list.
 *
 * An earlier version refused ONLY when nothing sat above the marker. Review found five real shapes it mangled, among
 * them "Hola Ana,\n> ¿Cuántos devs?\n3 seniors.\n> ¿Desde cuándo?\nDesde marzo." reduced to "Hola Ana," — every
 * answer deleted. Do not relax this back into "cut whenever a marker appears".
 */

/**
 * Markers that only an email client writes. Each is anchored to a line start so prose cannot trip it, and the dated
 * headers require a digit or "@" in the middle: a real Gmail header always carries a date or an address, while
 * "El gerente escribió:" is someone talking about their boss — which the loose version cut at, deleting the rest.
 */
const QUOTE_MARKERS: readonly RegExp[] = [
  // A quoted block: one or more lines starting with ">".
  /^[ \t]*>/m,
  // Gmail, Spanish and English. The middle is bounded so it cannot swallow paragraphs.
  /^[ \t]*El .*[\d@].{0,120}escribi[óo]:[ \t]*$/m,
  /^[ \t]*On .*[\d@].{0,120}wrote:[ \t]*$/m,
  // Outlook's separator, both locales.
  /^[ \t]*-{2,}[ \t]*Mensaje original[ \t]*-{2,}/im,
  /^[ \t]*-{2,}[ \t]*Original Message[ \t]*-{2,}/im,
  // Outlook's header block: "De:"/"From:" immediately followed by the sent line.
  /^[ \t]*De:[ \t]*.+\n[ \t]*Enviado:/m,
  /^[ \t]*From:[ \t]*.+\n[ \t]*Sent:/m,
  // Apple Mail / several clients.
  /^[ \t]*Begin forwarded message:[ \t]*$/m,
  /^[ \t]*Inicio del mensaje reenviado:[ \t]*$/m,
];

/**
 * CRLF is why this exists. Real mail arrives with "\r\n", and both the `$`-anchored headers and the Outlook
 * "From:\nSent:" block fail against it: `$` in multiline mode matches before "\n", not before the "\r" that precedes
 * it, and `[ \t]` does not include "\r". Tested against a CRLF body before this was added, the Outlook marker matched
 * NOTHING and the Gmail one only appeared to work because the "> " block underneath it matched instead — a marker
 * silently doing nothing, which is the failure mode this repo keeps producing. Normalising once, up front, removes
 * the whole class rather than patching each pattern with "\r?".
 */
export const normalizeNewlines = (body: string): string => body.replace(/\r\n?/g, "\n");

/** The index where the quoted tail begins, or -1 when no marker is recognised. Indices are into the NORMALIZED body. */
export function quotedTailStart(body: string): number {
  const text = normalizeNewlines(body);
  let earliest = -1;
  for (const marker of QUOTE_MARKERS) {
    const match = text.match(marker);
    if (match?.index === undefined) continue;
    if (earliest === -1 || match.index < earliest) earliest = match.index;
  }
  return earliest;
}

/** A line that may sit inside a quoted tail without being the contact's own prose. */
function isQuotedTailLine(line: string, isFirst: boolean): boolean {
  const t = line.trim();
  if (t === "") return true;
  if (t.startsWith(">")) return true;
  // The marker's own line ("On ... wrote:", "----- Mensaje original -----") is part of the quote, not content.
  if (isFirst) return true;
  // A "--" signature delimiter is client chrome, not an answer.
  return t === "--";
}

/** True when nothing below `at` can be a sentence the contact wrote. */
function tailIsEntirelyQuoted(text: string, at: number): boolean {
  const lines = text.slice(at).split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (!isQuotedTailLine(lines[i]!, i === 0)) return false;
  }
  return true;
}

/**
 * A quoted block that opens with no client header has to be at least two lines.
 *
 * One line starting with ">" is far more often prose than a quote — "> 20% de margen es lo que pedimos" is a figure,
 * and cutting there answers the whole reply with "Gracias.". A real client-made quote repeats the prefix on every line
 * it carries, so the second line is where the shape becomes evidence. With a header above it ("On ... wrote:") a
 * single quoted line is fine: the header is the evidence.
 */
function bareBlockIsTooShort(text: string, at: number): boolean {
  const lines = text.slice(at).split("\n");
  if (!lines[0]!.trim().startsWith(">")) return false; // a header opened the tail; it carries the evidence
  return lines.filter((l) => l.trim().startsWith(">")).length < 2;
}

/**
 * `body` without its quoted tail, or `body` unchanged whenever the cut cannot be PROVED safe. Never returns an empty
 * string. See the header: refusing costs nothing, a wrong cut deletes what the contact wrote.
 */
export function stripQuotedReply(body: string): string {
  const text = normalizeNewlines(body);
  const at = quotedTailStart(text);
  if (at < 0) return body;
  const head = text.slice(0, at).trim();
  // Nothing above the marker: a bottom-posted reply, or a body that is only a quote. Cutting would return nothing.
  if (head === "") return body;
  // Something below the marker is NOT quoted, so it may be the contact answering. Refuse.
  if (!tailIsEntirelyQuoted(text, at)) return body;
  // A lone ">" line with no header above it is more likely a figure or a bullet than a quote. Refuse.
  if (bareBlockIsTooShort(text, at)) return body;
  return head;
}
