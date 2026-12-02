/**
 * Turns a company's stored posting texts into research notes for the outreach prompt. PURE (no `@/db`), like postingRow.ts.
 *
 * Why not just pass each description: a company's ads open with the same marketing paragraph (measured on prod: four Clara ads share a
 * 590 character prefix), and the prompt keeps only MAX_NOTE_CHARS per note. A plain `slice(0, MAX_NOTE_CHARS)` would hand the model four
 * copies of that paragraph and almost none of the role. So the shared opening is emitted ONCE as company context and each posting note
 * carries its own title plus what is left.
 */
import { MAX_NOTE_CHARS, MAX_NOTES } from "@/lib/outreach/messagePrompt";

export interface PostingText {
  title: string;
  description: string | null;
}

/**
 * Shortest shared prefix treated as boilerplate. A shared heading or one sentence ("About us", "Join our team") is under ~100 characters
 * and says nothing worth a note; 200 is two sentences of real company text, while the measured boilerplate is 590. Below it we strip
 * nothing, because cutting a short coincidence would only mangle the role text.
 */
export const MIN_SHARED_PREFIX_CHARS = 200;

const ELLIPSIS = "…";

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** Cuts to `max` characters on a word boundary (never mid-word), marking the cut. Within budget it returns the text untouched. */
export function trimToWordBoundary(text: string, max: number): string {
  if (text.length <= max) return text;
  const room = max - ELLIPSIS.length;
  let cut = text.slice(0, room);
  // The cut is clean only if the next character is a space; otherwise drop the partial word.
  if (text[room] !== " ") {
    const lastSpace = cut.lastIndexOf(" ");
    if (lastSpace > 0) cut = cut.slice(0, lastSpace);
  }
  return `${cut.trimEnd()}${ELLIPSIS}`;
}

/** Length of the prefix every text shares, backed off to a position where all of them sit on a word boundary. */
export function sharedWordPrefixLength(texts: string[]): number {
  let n = 0;
  const first = texts[0]!;
  const limit = Math.min(...texts.map((t) => t.length));
  while (n < limit && texts.every((t) => t[n] === first[n])) n++;
  // Back off while the shared text ends inside a word that continues differently (or at all) in some text.
  const boundaryAt = (pos: number) => first[pos - 1] === " " || texts.every((t) => t[pos] === undefined || t[pos] === " ");
  while (n > 0 && !boundaryAt(n)) n--;
  return n;
}

/**
 * Leading words of a title used to find where the role begins. Three covers "Staff Software Engineer" while staying clear of
 * suffixes that are not in the body ("- Remote First", "(Lider Tecnico)"); the title is also cut at the first dash, pipe, slash,
 * colon or parenthesis. Fewer than 2 words is too generic to locate anything, so no fallback is attempted.
 */
export const TITLE_LEAD_WORDS = 3;
const MIN_TITLE_LEAD_WORDS = 2;
/**
 * The title must appear within the first half of the ad. A title the boilerplate genuinely precedes sits right after it (measured: 590
 * chars into a multi-thousand character ad); a title found later is a passing mention, and cutting there would discard most of the ad.
 */
export const MAX_TITLE_CUT_FRACTION = 0.5;

/**
 * Single-description fallback: where the posting's own title first appears inside its (whitespace-squashed) text, as the start of a
 * word, or -1 when there is no acceptable boundary. Acceptable means the cut is at least MIN_SHARED_PREFIX_CHARS in (so there is a
 * real company block to split off, not position 0) and no further than MAX_TITLE_CUT_FRACTION of the text.
 */
export function titleCutIndex(title: string, text: string): number {
  const lead = squash(title).split(/\s*[-\u2013\u2014|/:(]\s*/)[0]!.split(" ").filter(Boolean).slice(0, TITLE_LEAD_WORDS);
  if (lead.length < MIN_TITLE_LEAD_WORDS) return -1;
  const hay = text.toLowerCase();
  const needle = lead.join(" ").toLowerCase();
  let at = hay.indexOf(needle);
  while (at !== -1 && at > 0 && hay[at - 1] !== " ") at = hay.indexOf(needle, at + 1);
  if (at < MIN_SHARED_PREFIX_CHARS || at > text.length * MAX_TITLE_CUT_FRACTION) return -1;
  return at;
}

/**
 * A shared opening is boilerplate only if it is a minority of the shortest ad in its group. Measured boilerplate is 590 characters of an
 * ad several times longer; identical ads (the same role posted in two cities) share 100%. Past 60% there is no role content left to
 * compare, so nothing is stripped and the full texts reach the notes under their own titles instead of as "company context".
 */
export const MAX_SHARED_PREFIX_FRACTION = 0.6;

/**
 * The largest group of texts (2 or more) that open with the same word-aligned prefix of at least MIN_SHARED_PREFIX_CHARS, and that
 * prefix length. One ad on a different template must not cancel the strip for the others, so this is not all-or-nothing. Anchored at
 * each text in turn (n is at most MAX_POSTINGS_PER_COMPANY), keeping the first of equal-sized groups.
 */
function largestSharedGroup(texts: readonly string[]): { members: number[]; cutAt: number } | null {
  let best: { members: number[]; cutAt: number } | null = null;
  for (let i = 0; i < texts.length; i++) {
    const members = texts.flatMap((t, j) => (j === i || sharedWordPrefixLength([texts[i]!, t]) >= MIN_SHARED_PREFIX_CHARS ? [j] : []));
    if (members.length < 2 || (best && members.length <= best.members.length)) continue;
    const group = members.map((j) => texts[j]!);
    const cutAt = sharedWordPrefixLength(group);
    if (cutAt < MIN_SHARED_PREFIX_CHARS || cutAt > MAX_SHARED_PREFIX_FRACTION * Math.min(...group.map((t) => t.length))) continue;
    best = { members, cutAt };
  }
  return best;
}

/** Drops the longest run of leading whole tokens the body shares with the title (at least 2, or the whole title): the note prints the title itself. */
function stripLeadingTitle(title: string, rest: string): string {
  const t = title.split(" ").filter(Boolean);
  const r = rest.split(" ").filter(Boolean);
  let n = 0;
  while (n < t.length && n < r.length && t[n]!.toLowerCase() === r[n]!.toLowerCase()) n++;
  return n >= 2 || (n === t.length && n > 0) ? r.slice(n).join(" ") : rest;
}

/** Notes (company context first, then one per posting) ready to pass as `signalBodies`. Never mutates its input. */
export function buildPostingNotes(postings: readonly PostingText[]): string[] {
  const usable = postings
    .map((p) => ({ title: squash(p.title), text: p.description === null ? "" : squash(p.description) }))
    .filter((p) => p.text !== "");
  if (usable.length === 0) return [];

  let boilerplate = "";
  const cuts = usable.map(() => 0);
  if (usable.length >= 2) {
    const group = largestSharedGroup(usable.map((p) => p.text));
    if (group) {
      boilerplate = usable[group.members[0]!]!.text.slice(0, group.cutAt).trim();
      for (const j of group.members) cuts[j] = group.cutAt;
    }
  } else {
    // One text: nothing to compare, so fall back to the title heuristic. No acceptable boundary leaves the text as it is.
    const at = titleCutIndex(usable[0]!.title, usable[0]!.text);
    if (at > 0) {
      boilerplate = usable[0]!.text.slice(0, at).trim();
      cuts[0] = at;
    }
  }

  const notes: string[] = [];
  if (boilerplate) notes.push(trimToWordBoundary(`Company context: ${boilerplate}`, MAX_NOTE_CHARS));
  usable.forEach((p, i) => {
    const rest = stripLeadingTitle(p.title, p.text.slice(cuts[i]!).trim()).trim();
    const note = trimToWordBoundary(p.title && rest ? `${p.title}: ${rest}` : p.title || rest, MAX_NOTE_CHARS);
    if (note) notes.push(note);
  });
  return notes.slice(0, MAX_NOTES);
}

/**
 * The draft's seam: `fill` is fillCompanyPostingDescriptions bound to a company. The text is enrichment, so any failure yields no
 * notes and the draft proceeds exactly as it did without them. (fillCompanyPostingDescriptions already swallows a write failure, but
 * its SELECT can still throw, and nothing here may fail a draft.)
 */
export async function loadPostingNotes(fill: () => Promise<readonly PostingText[]>): Promise<string[]> {
  try {
    return buildPostingNotes(await fill());
  } catch (err) {
    console.error("posting notes unavailable, drafting without them:", err);
    return [];
  }
}
