// Lazy, single-posting description fetch (Greenhouse only for now). No DB and
// no "@/db" import, so it unit-tests without a DATABASE_URL; the DB-touching
// helper lives in postingDescriptionFill.ts.
import { normalizePostingDescription } from "./postingDescription";

// One small response (~6KB of JSON). Real Greenhouse fetches measured 287ms, 540ms and 612ms, so 4s is about seven times the observed
// worst case. A description is optional and negative results are not cached (a dead board re-pays this on every run), so the cap is what
// bounds a hanging board; do not raise it without new measurements. It runs inside the prospecting run's pre-fill slice (PREFILL_BUDGET_MS).
const FETCH_TIMEOUT_MS = 4_000;

// Exact hostnames, matched by set membership (never a pattern, so a lookalike
// such as boards.eu.greenhouse.io.evil.com cannot match). The EU-region boards
// are served by the SAME global API host (boards-api.eu.greenhouse.io does not
// exist), so all four map to boards-api.greenhouse.io below.
const GREENHOUSE_BOARD_HOSTS = new Set([
  "boards.greenhouse.io",
  "job-boards.greenhouse.io",
  "boards.eu.greenhouse.io",
  "job-boards.eu.greenhouse.io",
]);

/**
 * Maps a stored Greenhouse board URL
 * (`https://job-boards.greenhouse.io/<slug>/jobs/<id>` or the `boards.` host)
 * to the single-posting API URL
 * (`https://boards-api.greenhouse.io/v1/boards/<slug>/jobs/<id>`).
 * Returns null for anything else, never guesses and never throws. A
 * non-numeric id is rejected: Greenhouse ids are numeric, and the id and slug
 * are the only parts spliced into the outgoing URL.
 */
export function greenhousePostingApiUrl(storedUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(storedUrl);
  } catch {
    return null;
  }
  // The URL parser strips tab/CR/LF, turns "\\" into "/", and resolves dot
  // segments (also as %2e) AFTER any pre-screen of the raw string would have
  // run, so "/jobs/123/.<TAB>./456" quietly becomes job 456. So the check is
  // on the parsed result: the path it ended up with must be the literal path
  // we were given, i.e. the parser changed nothing about it.
  if (!GREENHOUSE_BOARD_HOSTS.has(parsed.hostname)) return null;
  if (parsed.username !== "" || parsed.password !== "" || parsed.port !== "") return null;
  // The literal "https://" prefix here is also the scheme check.
  const rawPath = /^https:\/\/[^/?#]+(\/[^?#]*)/.exec(storedUrl)?.[1];
  if (rawPath !== parsed.pathname) return null;
  const match = /^\/([A-Za-z0-9_-]+)\/jobs\/(\d+)\/?$/.exec(parsed.pathname);
  if (!match) return null;
  return `https://boards-api.greenhouse.io/v1/boards/${match[1]}/jobs/${match[2]}`;
}

/**
 * Fetches one Greenhouse posting's description and returns it as normalized
 * plain text, or null when there is nothing usable: not a Greenhouse URL, a
 * non-OK status, a timeout, a network error, an unreadable body, or content
 * that normalizes to blank. Never throws: a missing description must degrade
 * the draft, never fail it.
 */
export async function fetchGreenhousePostingDescription(storedUrl: string): Promise<string | null> {
  const apiUrl = greenhousePostingApiUrl(storedUrl);
  if (!apiUrl) return null;
  try {
    const res = await fetch(apiUrl, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) return null;
    const body: unknown = await res.json();
    const content = (body as { content?: unknown } | null)?.content;
    if (typeof content !== "string") return null;
    return normalizePostingDescription(content);
  } catch {
    return null;
  }
}
