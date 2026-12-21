import { loadPostingNotes, type PostingText } from "@/lib/outreach/postingNotes";

/** How a draft gets the company's job-ad text: `fill` is bound to the company key by the caller's choice of function. */
export type PostingTextSource = (companyKey: string) => Promise<readonly PostingText[]>;

/** The `signal.source` that addManualSignal writes for the "Pegar señal" quick action: a human's own research. */
export const MANUAL_PASTE_SOURCE = "manual_paste";
/**
 * The `signal.source` of a LinkedIn post the scheduled poll judged to advertise an open role (src/lib/hiring/postPoll.ts). Evidence for
 * a human to read, NOT a note: it must never share MANUAL_PASTE_SOURCE, because readPastedSignals feeds that source into the draft prompt.
 */
export const LINKEDIN_POST_SOURCE = "linkedin_post";
/** At most this many pasted notes reach a draft, newest first; the prompt keeps MAX_NOTES in all. */
export const MAX_PASTED_NOTES = 3;

export interface PastedSignalRow {
  source: string;
  data: unknown;
}
/** Newest first. A plain read with no network, so it is the same for a single click and for a loop. */
export type PastedSignalSource = (personId: string) => Promise<readonly PastedSignalRow[]>;

/**
 * Keeps only manual pastes (an explicit source match, never merely "has a body key": a producer row must not leak into the prompt),
 * trims, drops empties and caps. Order is preserved, so newest-first in means newest-first out.
 */
export function pastedNotesFromRows(rows: readonly PastedSignalRow[]): string[] {
  return rows
    .filter((r) => r.source === MANUAL_PASTE_SOURCE)
    .map((r) => (r.data as { body?: unknown } | null)?.body)
    .map((b) => (typeof b === "string" ? b.trim() : ""))
    .filter(Boolean)
    .slice(0, MAX_PASTED_NOTES);
}

async function loadPastedNotes(personId: string, source: PastedSignalSource): Promise<string[]> {
  try {
    return pastedNotesFromRows(await source(personId));
  } catch (err) {
    console.error("pasted notes unavailable, drafting without them:", err);
    return [];
  }
}

/**
 * Everything a person's draft is told about them beyond the profile: the human's pasted research FIRST (so it wins the prompt's
 * MAX_NOTES x MAX_NOTE_CHARS budget and is never the note that gets dropped), then the company's job-ad notes. No company key means
 * no ads. Both reads degrade to [] on failure, so neither can fail a draft. The caller picks the ad source: the single-click action
 * passes the fetching fill, anything looped passes the stored-only read.
 */
export async function loadPersonNotes(
  who: { personId: string; companyKey: string | null },
  adSource: PostingTextSource,
  pastedSource: PastedSignalSource,
): Promise<string[]> {
  const pasted = await loadPastedNotes(who.personId, pastedSource);
  const ads = who.companyKey ? await loadPostingNotes(() => adSource(who.companyKey!)) : [];
  return [...pasted, ...ads];
}
