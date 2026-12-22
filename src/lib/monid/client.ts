import type { MonidConfig } from "./config";

// DB-free HTTP client for the Monid API. `fetchImpl` is injected so tests run with no network. The key is only ever
// placed in the Authorization header; no error or outcome carries it.

/** The only values the usage endpoint accepts (measured; anything else is HTTP 400). */
export type UsageRange = "7d" | "30d" | "12m" | "week" | "month" | "year";

export type FetchLike = typeof fetch;

export interface MonidMoney {
  value: number;
  currency: string;
}
export interface MonidControl {
  controlType: string;
  [amount: string]: unknown;
}

/** Wire shape of a run. The response is FLAT (not wrapped in `data`); `output` is the PROVIDER's payload and its shape belongs to each endpoint, not to Monid. */
export interface MonidRun {
  runId: string;
  /** UPPERCASE and case-sensitive: READY RUNNING STOPPING COMPLETED FAILED BLOCKED STOPPED TIMED_OUT. */
  status: string;
  cost?: MonidMoney;
  /** BILLING units, NOT the number of items: not a list length. Surfaced as `billingUnits`. */
  resultCount?: number;
  providerResponse?: { httpStatus?: number };
  /** Opaque on purpose: this client never reads into it. The caller knows which endpoint it asked for. */
  output?: unknown;
  controls?: MonidControl[];
}

export interface RunRequest {
  provider: string;
  endpoint: string;
  /** Three slots mirroring the CLI's -i, --query and --path. A query param placed in `body` is a validation error. */
  input?: { body?: unknown; queryParams?: Record<string, unknown>; pathParams?: Record<string, unknown> };
}

/**
 * Outcomes where NO run id exists. `runCreated` is the part a caller must read before retrying:
 * false = nothing ran and nothing was charged; "maybe" = the request may have reached Monid, so do NOT blindly retry.
 */
export type StartFailure =
  | { kind: "rate_limited"; runCreated: false; runId?: never }
  | { kind: "rejected"; runCreated: false; status: number; body: unknown; runId?: never }
  | { kind: "unknown"; runCreated: "maybe"; status: number | null; runId?: never };

export type StartResult = { kind: "started"; run: MonidRun } | StartFailure;

/** Outcomes of a run that exists. Every branch carries runId; the start failures carry `runId?: never`. */
export type RunOutcome =
  | { kind: "completed"; runId: string; /** The provider payload, untouched. An empty-looking value does NOT mean the data does not exist. */ output: unknown; billingUnits: number | null; cost: MonidMoney | null; reason?: never }
  /**
   * COMPLETED, but we cannot tell what happened: `no_output` (nothing came back) or `no_provider_status` (no
   * providerResponse.httpStatus, so we cannot rule out a provider error). Distinct from `completed` so a caller
   * cannot read a missing payload as "found nothing". It may have billed; `output` is whatever came back, raw.
   */
  | { kind: "completed_unclear"; reason: "no_output" | "no_provider_status"; runId: string; output: unknown; billingUnits: number | null; cost: MonidMoney | null }
  /** The PROVIDER answered 4xx/5xx. Not our failure and not billed. */
  | { kind: "provider_error"; runId: string; httpStatus: number; providerBody: unknown; billed: false }
  /** A workspace control stopped it. Terminal: never retry. */
  | { kind: "blocked"; runId: string; controls: MonidControl[] }
  /**
   * Whether these three statuses bill is UNVERIFIED and nothing here assumes either way. `cost` is carried through only
   * so the first real occurrence in production is observable instead of discarded; null when the response has none.
   */
  | { kind: "failed" | "timed_out" | "stopped"; runId: string; cost: MonidMoney | null }
  /** Still running when we gave up. The run EXISTS and may bill: poll this id later, never start a second run. */
  | { kind: "deadline"; runId: string; runStillExists: true; lastStatus: string; sawRateLimit: boolean }
  /** Polling got a 4xx other than 429 (e.g. a revoked key). The run exists. */
  | { kind: "poll_failed"; runId: string; status: number }
  | StartFailure;

export type ReadResult<T> = { ok: true; value: T; status?: never } | { ok: false; status: number | null; value?: never };

export interface MonidUsageTotals {
  runs: number;
  /** Validated by `parseCost`: a finite number >= 0. A body that does not carry one is an unreadable usage, never a zero. */
  cost: number;
  /** The `to` date of the usage window (top-level `to` in the response), or null when absent. */
  to: string | null;
}

/** The one rule for a usage cost: a finite number >= 0, or a plain decimal string. Anything else (null, "", NaN, negative) is null. */
export function parseCost(raw: unknown): number | null {
  const value = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+(\.\d+)?$/.test(raw.trim()) ? Number(raw) : NaN;
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/** A run's cost, validated with the same `parseCost` rule as usage totals. Anything unreadable is null, never a zero. */
function moneyOf(raw: unknown): MonidMoney | null {
  if (!isRecord(raw) || typeof raw.currency !== "string") return null;
  const value = parseCost(raw.value);
  return value === null ? null : { value, currency: raw.currency };
}

const DEFAULT_TIMEOUT_MS = 30_000;
const TERMINAL = new Set(["COMPLETED", "FAILED", "BLOCKED", "STOPPED", "TIMED_OUT"]);
const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;
const isRun = (x: unknown): x is MonidRun => isRecord(x) && typeof x.runId === "string" && typeof x.status === "string";

export interface RunToCompletionInput extends RunRequest {
  /**
   * How long to keep polling, as a DURATION in ms — not an absolute timestamp.
   *
   * Deliberately NOT named `deadlineMs`: everywhere else in this codebase that
   * name means an absolute instant (`cronRun.ts` and `syncQueue.ts` both do
   * `deadlineMs = clock() + BUDGET` and then compare `now() >= deadlineMs`).
   * While this field carried that name, a caller passed `Date.now() + 120_000`
   * and got a poll deadline ~1.8e12 ms away: the wait was unbounded and the
   * deadline path never ran. Do not rename it back.
   *
   * On expiry the paid run keeps going server-side, so the outcome carries
   * `runId` and `runStillExists: true` — resume with `getRun`, never re-run.
   */
  maxWaitMs: number;
  sleep: (ms: number) => Promise<void>;
  /**
   * Awaited right after the run is created and BEFORE the first poll, so a caller can persist the id of a run that is already billed
   * before anything slow happens (a hard kill mid-poll would otherwise lose it). If it throws, the error PROPAGATES and the run is not
   * polled: failing to record a paid run id is worth failing loudly, and the caller never gets an outcome for it.
   */
  onStart?: (runId: string) => Promise<void>;
  now?: () => number;
  pollIntervalMs?: number;
}

export function createMonidClient({ config, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS }: { config: MonidConfig; fetchImpl?: FetchLike; timeoutMs?: number }) {
  type Raw = { status: number; body: unknown } | null; // null = network failure OR timeout (the same event: no answer)

  async function call(method: "GET" | "POST", path: string, payload?: unknown): Promise<Raw> {
    try {
      const res = await fetchImpl(`${config.baseUrl}${path}`, {
        method,
        headers: { Authorization: `Bearer ${config.apiKey}`, ...(payload === undefined ? {} : { "Content-Type": "application/json" }) },
        body: payload === undefined ? undefined : JSON.stringify(payload),
        // Same as the Lusha client: a hung request must not outlive the function that hosts it. On start this is
        // "maybe created"; while polling it is "ask again", exactly like any other dropped connection.
        signal: AbortSignal.timeout(timeoutMs),
      });
      const body: unknown = await res.json().catch(() => null);
      return { status: res.status, body };
    } catch {
      return null;
    }
  }

  async function startRun(req: RunRequest): Promise<StartResult> {
    // `input` is omitted entirely when absent, never sent as null.
    const raw = await call("POST", "/v1/run", { provider: req.provider, endpoint: req.endpoint, ...(req.input === undefined ? {} : { input: req.input }) });
    if (raw === null) return { kind: "unknown", runCreated: "maybe", status: null };
    if (raw.status === 429) return { kind: "rate_limited", runCreated: false };
    if (raw.status >= 200 && raw.status < 300 && isRun(raw.body)) return { kind: "started", run: raw.body };
    if (raw.status >= 400 && raw.status < 500) return { kind: "rejected", runCreated: false, status: raw.status, body: raw.body };
    return { kind: "unknown", runCreated: "maybe", status: raw.status };
  }

  /** Classifies a TERMINAL run; null when it is not terminal yet. An unrecognised status is not terminal. */
  function classify(run: MonidRun): RunOutcome | null {
    if (!TERMINAL.has(run.status)) return null;
    const { runId } = run;
    if (run.status === "BLOCKED") return { kind: "blocked", runId, controls: run.controls ?? [] };
    const cost = moneyOf(run.cost);
    if (run.status === "FAILED") return { kind: "failed", runId, cost };
    if (run.status === "TIMED_OUT") return { kind: "timed_out", runId, cost };
    if (run.status === "STOPPED") return { kind: "stopped", runId, cost };
    const httpStatus = run.providerResponse?.httpStatus;
    if (typeof httpStatus === "number" && httpStatus >= 400) return { kind: "provider_error", runId, httpStatus, providerBody: run.output, billed: false };
    const rest = { runId, output: run.output, billingUnits: typeof run.resultCount === "number" ? run.resultCount : null, cost };
    // Checked in this order: with no provider status we cannot rule out a provider error, whatever the output says.
    if (typeof httpStatus !== "number") return { kind: "completed_unclear", reason: "no_provider_status", ...rest };
    if (run.output === undefined || run.output === null) return { kind: "completed_unclear", reason: "no_output", ...rest };
    return { kind: "completed", ...rest };
  }

  async function getRun(runId: string): Promise<Raw> {
    return call("GET", `/v1/runs/${encodeURIComponent(runId)}`);
  }

  /**
   * ONE read of a run that already exists (a paid run that outlived a deadline). Never starts anything. `pending` means "ask again later":
   * still running, or the read failed in a way that says nothing about the run (dropped connection, 429, 5xx, unreadable body).
   */
  async function resumeRun(runId: string): Promise<RunOutcome | { kind: "pending"; runId: string }> {
    const raw = await getRun(runId);
    if (raw === null || raw.status >= 500 || raw.status === 429 || (raw.status < 400 && !isRun(raw.body))) return { kind: "pending", runId };
    if (raw.status >= 400) return { kind: "poll_failed", runId, status: raw.status };
    return classify(raw.body as MonidRun) ?? { kind: "pending", runId };
  }

  async function runToCompletion(input: RunToCompletionInput): Promise<RunOutcome> {
    const now = input.now ?? Date.now;
    const interval = input.pollIntervalMs ?? 2000;
    const deadline = now() + input.maxWaitMs;
    const started = await startRun(input);
    if (started.kind !== "started") return started;
    const { runId } = started.run;
    await input.onStart?.(runId);
    let last = started.run.status;
    let sawRateLimit = false;
    let outcome = classify(started.run);
    while (outcome === null) {
      if (now() >= deadline) return { kind: "deadline", runId, runStillExists: true, lastStatus: last, sawRateLimit };
      await input.sleep(interval);
      const raw = await getRun(runId);
      // The run already exists from here on: a 429, a 5xx or a dropped connection means "ask again", NEVER "start again".
      if (raw === null || raw.status >= 500) continue;
      if (raw.status === 429) { sawRateLimit = true; continue; }
      if (raw.status >= 400) return { kind: "poll_failed", runId, status: raw.status };
      if (!isRun(raw.body)) continue;
      last = raw.body.status;
      outcome = classify(raw.body);
    }
    return outcome;
  }

  async function read<T>(path: string, pick: (body: Record<string, unknown>) => T | undefined): Promise<ReadResult<T>> {
    const raw = await call("GET", path);
    if (raw === null) return { ok: false, status: null };
    if (raw.status < 200 || raw.status >= 300) return { ok: false, status: raw.status };
    const value = isRecord(raw.body) ? pick(raw.body) : undefined;
    return value === undefined ? { ok: false, status: raw.status } : { ok: true, value };
  }

  return {
    startRun,
    getRun,
    runToCompletion,
    resumeRun,
    getBalance: () => read<MonidMoney>("/v1/wallet/balance", (b) => (isRecord(b.balance) ? (b.balance as unknown as MonidMoney) : undefined)),
    getUsage: (range: UsageRange) => read<MonidUsageTotals>(`/v1/usage?range=${encodeURIComponent(range)}`, (b) => {
      const cost = isRecord(b.totals) ? parseCost(b.totals.cost) : null;
      return isRecord(b.totals) && cost !== null ? { runs: b.totals.runs as number, cost, to: typeof b.to === "string" ? b.to : null } : undefined;
    }),
  };
}

export type MonidClient = ReturnType<typeof createMonidClient>;
