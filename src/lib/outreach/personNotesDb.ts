/**
 * The DB-bound binding of the notes seam. Both draft paths (contacts and sequences) call loadPersonNotesLive, so the pasted-research
 * read cannot be wired in one and forgotten in the other. The pure seam and its behaviour live in personNotes.ts.
 */
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { signal } from "@/db/schema";
import { loadPersonNotes, MANUAL_PASTE_SOURCE, MAX_PASTED_NOTES, type PostingTextSource, type PastedSignalRow } from "@/lib/outreach/personNotes";

/**
 * The person's newest manual pastes: one SELECT, filtered on the explicit source, bounded. Only rows with a person_id are seen: the
 * person-level paste (addManualSignal) is the covered path; a paste saved against a lead or company subject without one is not.
 */
export async function readPastedSignals(personId: string): Promise<PastedSignalRow[]> {
  return db
    .select({ source: signal.source, data: signal.data })
    .from(signal)
    .where(and(eq(signal.personId, personId), eq(signal.source, MANUAL_PASTE_SOURCE)))
    .orderBy(desc(signal.createdAt))
    .limit(MAX_PASTED_NOTES);
}

export const loadPersonNotesLive = (who: { personId: string; companyKey: string | null }, adSource: PostingTextSource) =>
  loadPersonNotes(who, adSource, readPastedSignals);
