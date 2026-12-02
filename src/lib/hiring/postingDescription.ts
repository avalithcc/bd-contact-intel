// Pure normalizer for ATS job descriptions. No network, no DB, no "@/db"
// import, so it unit-tests without a DATABASE_URL (same rule as postingRow.ts).

// Cap on the stored text. The consumer is an LLM prompt, so an unbounded
// description would bloat both the row and every prompt built from it.
export const MAX_POSTING_DESCRIPTION_CHARS = 10000;

const NAMED_ENTITIES: Record<string, string> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(input: string): string {
  return input.replace(/&(?:#(\d+)|([a-zA-Z]+));/g, (whole, num?: string, name?: string) => {
    if (num !== undefined) {
      const code = Number(num);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[(name ?? "").toLowerCase()] ?? whole;
  });
}

function truncateOnWordBoundary(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  // If the character right after the cut is whitespace, the cut already
  // ends on a whole word.
  if (/\s/.test(text.charAt(max))) return cut.trimEnd();
  const lastSpace = cut.search(/\s\S*$/);
  return (lastSpace > 0 ? cut.slice(0, lastSpace) : cut).trimEnd();
}

/**
 * Turns an ATS's raw HTML description into stored plain text, or null when
 * there is nothing to store (so the column holds NULL, never "").
 *
 * Greenhouse sends HTML that is itself entity-escaped, so entities are
 * decoded first (turning `&lt;p&gt;` into `<p>`), then tags are handled, then
 * entities are decoded once more for text that was escaped twice
 * (`&amp;nbsp;`).
 */
export function normalizePostingDescription(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;

  let text = decodeEntities(raw);
  // Block boundaries become newlines BEFORE tags are stripped, so sentences
  // and bullets do not run together in the prompt.
  text = text
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|li|div|h[1-6])\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "");
  text = decodeEntities(text);

  // Control characters that carry no text. NUL is the one that matters: Postgres
  // refuses 0x00 in a text column, so one stray "\u0000" in a response would
  // fail the whole write. The other C0 controls (and DEL) are noise in a prompt
  // and can arrive via numeric entities. TAB, LF and CR are kept for the
  // whitespace handling below; VT and FF are left to it too (they collapse to
  // a space). C1 controls and lone surrogates are not stripped: Postgres
  // accepts them and they do no harm in a prompt.
  text = text.replace(/[\u0000-\u0008\u000E-\u001F\u007F]/g, "");

  text = text
    .replace(/\r\n?/g, "\n")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (text === "") return null;
  return truncateOnWordBoundary(text, MAX_POSTING_DESCRIPTION_CHARS);
}
