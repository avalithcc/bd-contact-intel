// Pure sequencing for the bulk "Generar mensajes" run: no database and no model import, so the deadline guard is
// unit-testable with a fake clock. bulkMessageActions.ts wires the real generator into it.
import type { GenerateOutreachMessageResult } from "@/lib/outreach/generateMessage";

/**
 * The bulk action runs under the /contacts page's maxDuration (300s). The gate below bounds when a draft may START, not when it
 * ends: a model call cannot be interrupted and one draft can take several calls (subject and banned-vocabulary retries).
 * Same reasoning as AUTO_PROSPECTING_BUDGET_MS (45s of a 60s route = 75%): 75% of 300s = 225s, which leaves 75s for ONE draft
 * still in flight when the deadline passes, plus the id and row reads before the loop and the response.
 */
export const BULK_GENERATE_BUDGET_MS = 225_000;

export interface BulkGenerateRunOptions<R> {
  ids: string[];
  generate: (id: string) => Promise<R>;
  /** Result for an id the deadline stopped before it started. */
  skipped: R;
  /** Epoch ms. Default: now() at call start plus BULK_GENERATE_BUDGET_MS. */
  deadlineMs?: number;
  now?: () => number;
}

export interface BulkGenerateRunItem<R> {
  id: string;
  result: R;
}

export const BULK_RUN_OUT_OF_TIME: GenerateOutreachMessageResult = { ok: false, errorKey: "runOutOfTime" };

/** Every id comes back with a result, in order. Sequential by design (owner decision) — never Promise.all. */
export async function runBulkGenerate<R>(opts: BulkGenerateRunOptions<R>): Promise<BulkGenerateRunItem<R>[]> {
  const now = opts.now ?? Date.now;
  const deadlineMs = opts.deadlineMs ?? now() + BULK_GENERATE_BUDGET_MS;
  const out: BulkGenerateRunItem<R>[] = [];
  let expired = false;
  for (const id of opts.ids) {
    // Checked only BEFORE starting a contact: one already in flight always runs to completion. Once it trips, every
    // later id is skipped without asking the clock again.
    if (!expired && now() >= deadlineMs) expired = true;
    if (expired) {
      out.push({ id, result: opts.skipped });
      continue;
    }
    out.push({ id, result: await opts.generate(id) });
  }
  return out;
}
