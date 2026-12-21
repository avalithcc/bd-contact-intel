import { parseCost, type ReadResult, type MonidUsageTotals, type UsageRange } from "./client";

// Spend guard. There is deliberately NO local ledger: Monid's own GET /v1/usage counts every run on the workspace,
// including runs made outside this app, which a local table would never see (the same defect as Lusha credits spent
// through the MCP tool). The wallet balance is the ultimate hard cap, since Monid cannot spend past it; this guard
// is a soft early stop, not the last line of defence. It reads spend BEFORE the run, so it cannot see runs in flight
// or the cost of the run about to start.
//
// Usage windows, measured: the endpoint accepts exactly 7d | 30d | 12m | week | month | year and answers HTTP 400 to
// anything else (1d, 24h, today, mtd, 90d, all). There is NO daily window; the shortest is a week, so a daily cap is
// not expressible. 7d and 30d are rolling (today minus 6 / minus 29 days); week, month and year are calendar.
// The cap is a MONTHLY budget on the calendar month. A calendar month does not self-heal (a cap hit on the 3rd stops
// the flow for weeks), so every refusal reports the window, the observed spend, the cap and the window's `to` date.
//
// Usage is eventually consistent, measured: after a run returned COMPLETED, usage read immediately did NOT count it
// (runs 68, cost 0.93335 before and right after); 5 s later it did (runs 69, cost 0.9335). The lag is between 0 and 5 s.
// Overshoot bound = lag / run duration * cost per run: with ~5 s runs, a ~5 s lag and $0.003 a run that is about one
// run, under a cent. That bound holds ONLY if the caller runs SERIALLY (check, run, check, run). A parallel burst
// passes every check against the same stale total and has no bound but the wallet balance.
//
// Never add up per-run costs here: they are tiny fractions (0.003, 0.00015) and floating-point sums of them drift,
// whereas Monid's reported total comes already summed. Compare that total against the cap.

export const SPEND_WINDOW = "month" satisfies UsageRange;
const CAP_VAR = "MONID_MONTHLY_SPEND_CAP_USD";

interface Context {
  window: typeof SPEND_WINDOW;
  /** Where the window ends (usage `to`), so a reader can tell how long a stop lasts. null when Monid omitted it. */
  to: string | null;
}

export type SpendHeadroom =
  | ({ ok: true; capUsd: number; observedUsd: number; reason?: never } & Context)
  | { ok: false; reason: "invalid_cap"; capUsd?: never; observedUsd?: never; window?: never; to?: never }
  | { ok: false; reason: "kill_switch"; capUsd: 0; observedUsd?: never; window?: never; to?: never }
  | ({ ok: false; reason: "cap_reached"; capUsd: number; observedUsd: number } & Context)
  | { ok: false; reason: "usage_unavailable"; capUsd: number; window: typeof SPEND_WINDOW; observedUsd?: never; to?: never }
  | { ok: false; reason: "usage_unreadable"; window: typeof SPEND_WINDOW; capUsd?: never; observedUsd?: never; to?: never };

/**
 * A guard against a typo, not a policy: 10,000 USD per month is far above anything this workspace should spend, so a
 * larger value (including "99999999" and a 400-digit string that Number() turns into Infinity) is refused, not honoured.
 */
export const MAX_CAP_USD = 10_000;

/** Unset, blank, negative, NaN, non-decimal text or above MAX_CAP_USD is NOT "unlimited": it is refused. 0 is the kill switch. */
function parseCap(raw: string | undefined): number | null {
  const text = (raw ?? "").trim();
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const value = Number(text);
  return value <= MAX_CAP_USD ? value : null; // also catches Infinity
}

export async function checkSpendHeadroom({ client, env = process.env }: { client: { getUsage: (range: UsageRange) => Promise<ReadResult<MonidUsageTotals>> }; env?: Record<string, string | undefined> }): Promise<SpendHeadroom> {
  const capUsd = parseCap(env[CAP_VAR]);
  if (capUsd === null) return { ok: false, reason: "invalid_cap" };
  if (capUsd === 0) return { ok: false, reason: "kill_switch", capUsd: 0 };
  const usage = await client.getUsage(SPEND_WINDOW);
  if (!usage.ok) return { ok: false, reason: "usage_unavailable", capUsd, window: SPEND_WINDOW };
  // The client already validates this; a getUsage that hands over anything else is refused here, never read as zero.
  const observedUsd = parseCost(usage.value.cost);
  if (observedUsd === null) return { ok: false, reason: "usage_unreadable", window: SPEND_WINDOW };
  const context: Context = { window: SPEND_WINDOW, to: usage.value.to };
  return observedUsd >= capUsd ? { ok: false, reason: "cap_reached", capUsd, observedUsd, ...context } : { ok: true, capUsd, observedUsd, ...context };
}
