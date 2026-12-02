/**
 * The pre-fill phase of a prospecting run: fetches and stores the posting texts of the companies about to be drafted, so the draft loop
 * itself makes no outgoing request and its time budget is exactly what it was. DB-free (the fill is injected), like plan.ts.
 */

/**
 * Wall-clock slice for the whole phase. Real Greenhouse fetches measured 287ms, 540ms and 612ms, so the daily cap of eight companies
 * costs about 5s in practice; 12s leaves room for one slow board (each fetch is capped at 4s) without eating the draft loop's share of
 * AUTO_PROSPECTING_BUDGET_MS. Checked before each company, never inside one, so a company in flight finishes (worst case 12s + 4s).
 */
export const PREFILL_BUDGET_MS = 12_000;

export interface PrefillSummary {
  /** Companies whose fill ran to completion. */
  filled: number;
  /** Companies whose fill threw: they draft without notes, the run goes on. */
  failed: number;
  /** Companies NOT filled because the slice ran out: they draft without notes. A quality drop, never a lost draft. */
  skippedForTime: number;
}

/** Fills each distinct key once, sequentially (one host, polite), stopping to start new companies once `deadlineMs` passes. */
export async function prefillCompanies(
  keys: readonly string[],
  fill: (companyKey: string) => Promise<unknown>,
  deadlineMs: number,
  clock: () => number,
): Promise<PrefillSummary> {
  const summary: PrefillSummary = { filled: 0, failed: 0, skippedForTime: 0 };
  for (const key of new Set(keys)) {
    if (clock() >= deadlineMs) {
      summary.skippedForTime++;
      continue;
    }
    try {
      await fill(key);
      summary.filled++;
    } catch (err) {
      // Enrichment only: a failure must never stop the run or a draft.
      console.error(`posting prefill failed for ${key}:`, err);
      summary.failed++;
    }
  }
  return summary;
}
