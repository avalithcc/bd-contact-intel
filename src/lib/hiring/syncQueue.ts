// Pure sequencing for the ATS sync: no database import, so the deadline
// behaviour is unit-testable without a connection. sync.ts wires the real
// loader and the real per-company sync into it.

// /api/hiring/sync has maxDuration = 300s. The gate below bounds when a
// company may START, not when the last one ENDS (a SmartRecruiters company
// paginates several 15s fetches plus DB round trips, so its tail can run well
// past the deadline). The ATS sync therefore gets 215s, leaving
// classifyPendingStartups roughly 85s MINUS that last company's tail. It ran
// after an unbounded sync and got ~1s (20 of 261 companies had no startup
// classification).
export const ATS_SYNC_BUDGET_MS = 215_000;

// Pause between companies. Each request itself takes ~0.5s, so the effective
// spacing against any single ATS host stays ~0.7s, still polite. It was 500ms:
// 261 x 500ms = 130s of pure sleep, 43% of the whole budget.
export const SYNC_DELAY_MS = 200;

export interface SyncAllResult<R> {
  results: R[];
  /** Active companies the run never reached because the deadline passed. */
  skipped: number;
  truncated: boolean;
}

export interface SyncQueueOptions<C, R> {
  load: () => Promise<C[]>;
  syncOne: (company: C) => Promise<R>;
  delayMs?: number;
  /** Epoch ms. Default: now() at call start plus ATS_SYNC_BUDGET_MS. */
  deadlineMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export async function runSyncQueue<C, R>(opts: SyncQueueOptions<C, R>): Promise<SyncAllResult<R>> {
  const now = opts.now ?? Date.now;
  const delayMs = opts.delayMs ?? SYNC_DELAY_MS;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  const companies = await opts.load();
  // After load(): the loader's own time must not be charged to the budget.
  const deadlineMs = opts.deadlineMs ?? now() + ATS_SYNC_BUDGET_MS;
  const results: R[] = [];
  for (const [i, company] of companies.entries()) {
    // Checked only BEFORE starting a company: one already in flight always
    // runs to completion. A deadline checked mid-item bounds nothing, and a
    // hard kill skips catch/finally so nothing would record the truncation.
    if (now() >= deadlineMs) break;
    results.push(await opts.syncOne(company));
    // No pause after the final company: it would only burn budget.
    if (delayMs > 0 && i < companies.length - 1) await sleep(delayMs);
  }
  const skipped = companies.length - results.length;
  return { results, skipped, truncated: skipped > 0 };
}
