import { loadPostingNotes, type PostingText } from "@/lib/outreach/postingNotes";

/** How a draft gets the company's job-ad text: `fill` is bound to the company key by the caller's choice of function. */
export type PostingTextSource = (companyKey: string) => Promise<readonly PostingText[]>;

/**
 * The job-ad notes for one person's draft. No company key means no ads. Goes through loadPostingNotes, so a throwing source yields
 * [] and the ad text can never fail a draft. The caller picks the source: the single-click action passes the fetching fill, the bulk
 * action passes the stored-only read after one batch-wide prefill.
 */
export async function loadPersonAdNotes(companyKey: string | null, source: PostingTextSource): Promise<string[]> {
  if (!companyKey) return [];
  return loadPostingNotes(() => source(companyKey));
}
