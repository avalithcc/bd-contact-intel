// Single resolver for "may Monid be used here". Monid spends real money from a prepaid wallet, so it is enabled
// only in Vercel production with the server-side key present (same contract as getLushaConfig): a local run can
// never spend the wallet. NODE_ENV is not used because preview deploys also run with NODE_ENV=production.
// Reports variable NAMES only, never values, and never throws.

export interface MonidConfig {
  apiKey: string;
  baseUrl: string;
}

export type MonidConfigResult =
  | { ok: true; config: MonidConfig; reason?: never; missing?: never; variable?: never }
  | { ok: false; reason: "not_production"; config?: never; missing?: never; variable?: never }
  | { ok: false; reason: "missing_env"; missing: string[]; config?: never; variable?: never }
  /** MONID_API_BASE_URL is set but is not an https URL. The bearer key must never travel in clear text or to an unparseable host. */
  | { ok: false; reason: "invalid_base_url"; variable: "MONID_API_BASE_URL"; config?: never; missing?: never };

const MONID_KEY_VAR = "MONID_API_KEY";
export const DEFAULT_BASE_URL = "https://api.monid.ai";

function isHttps(raw: string): boolean {
  try {
    return new URL(raw).protocol === "https:";
  } catch {
    return false;
  }
}

export function getMonidConfig(env: Record<string, string | undefined> = process.env): MonidConfigResult {
  if (env.VERCEL_ENV !== "production") return { ok: false, reason: "not_production" };
  const apiKey = (env[MONID_KEY_VAR] ?? "").trim();
  if (apiKey === "") return { ok: false, reason: "missing_env", missing: [MONID_KEY_VAR] };
  const override = (env.MONID_API_BASE_URL ?? "").trim().replace(/\/+$/, "");
  if (override !== "" && !isHttps(override)) return { ok: false, reason: "invalid_base_url", variable: "MONID_API_BASE_URL" };
  return { ok: true, config: { apiKey, baseUrl: override === "" ? DEFAULT_BASE_URL : override } };
}
