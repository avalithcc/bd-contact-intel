import { generateText } from "ai";

// DB-free on purpose (same convention as leadership.ts and tenders/classify.ts): the judge, the parser and the
// authorship rule are pure, so unit tests drive them without a database or a network.

/** Same model as the tender classifier and the outreach generator. */
export const JUDGE_MODEL = "anthropic/claude-sonnet-5";
/** The cap counts reasoning tokens too; ~30 tokens per answered row plus room for the thinking. The validated run used 32000 with batches of 32. */
export const MAX_OUTPUT_TOKENS = 32_000;
export const BATCH_SIZE = 32;
const TEXT_MAX = 500;
const REASON_MAX = 120;

/**
 * The prompt validated on 94 hand-labelled posts (16 of 16 positives, zero false positives, every trap caught), verbatim.
 * Changing its wording invalidates that validation.
 */
export const JUDGE_SYSTEM_PROMPT = `You judge LinkedIn posts for Avalith, a software engineering company that sells engineering capacity: development teams, platform and cloud work, cybersecurity, and software support and maintenance.

For each item decide whether the post advertises or announces an OPEN ROLE in software or technology — a position someone could apply to, or an explicit statement that a named technology team is hiring right now.

Answer false for all of these, even when they use hiring-adjacent words: product or feature launches, financial results, awards, appointments to a board or the C-suite, thought leadership and technical essays, the author's own career moves ("I'm starting a new position", "I was promoted"), descriptions of hiring the author did in the PAST, generic employer branding that names no role, offers to help place people who were laid off somewhere else, and open roles outside software and technology such as sales, marketing, hospitality, building maintenance or shipboard crew.

Respond ONLY with a JSON array, no text around it, one object per item: {"n": <item number>, "relevant": true|false, "reason": "<at most eight words>"}.`;

export type Authorship = "own" | "reshare" | "unknown";

const slugOf = (raw: string): string => {
  try {
    return decodeURIComponent(raw).toLowerCase();
  } catch {
    return raw.toLowerCase();
  }
};

// The author slug is everything between `/posts/` and the FIRST underscore. Do NOT enumerate what follows it: real urls
// end in `-activity-`, `-ugcPost-`, `-share-`, a bare `_activity-<id>` with no text slug, or nothing recognisable at all,
// and a suffix-based pattern marked a third of a real 105-post sample as unknown (losing hiring managers found only
// through reshares). Stop at the underscore and ignore the rest.
const AUTHOR_SLUG = /\/posts\/([^_/?#]+)_/;
// `/posts/ugcPost-<id>-<hash>` has no author. Its hash may itself contain an underscore, so it is excluded by shape
// before the underscore rule can mistake `ugcPost-<id>-<hash-start>` for a slug.
const NO_AUTHOR = /^ugcpost-\d+-/i;

/**
 * Who wrote the post, derived from the post URL ONLY. The API's own `author.profileUrl` is filled with the profile that
 * was QUERIED, so it reports a reshare as the contact's own post and must never be read.
 *
 * Three states, never two: the bare `/posts/ugcPost-<id>-<hash>` form carries no author slug, so authorship is unknowable
 * there. A URL with no underscore after `/posts/` is unknown too, and an empty queried slug cannot be compared, so it is
 * unknown.
 */
export function attributeAuthor(postUrl: string, profileSlug: string): Authorship {
  const author = postAuthorSlug(postUrl);
  const queried = slugOf(profileSlug.trim());
  if (author === null || queried === "") return "unknown";
  return author === queried ? "own" : "reshare";
}

/** The author slug the post URL names (decoded, lowercased), or null when the URL carries none. Parsed by postAuthorRawSlug. */
export function postAuthorSlug(postUrl: string): string | null {
  const raw = postAuthorRawSlug(postUrl);
  return raw === null ? null : slugOf(raw);
}

/** The author segment of the post URL exactly as written (still percent-encoded), or null when the URL carries none. The ONE place that parses it. */
export function postAuthorRawSlug(postUrl: string): string | null {
  const match = AUTHOR_SLUG.exec(postUrl);
  if (!match || NO_AUTHOR.test(match[1]!)) return null;
  return match[1]!;
}

export interface PostToJudge {
  /** Caller's id for the post; it is the item number the model answers with, so it must be unique within a call. */
  id: number;
  text: string;
}

export interface PostVerdict {
  relevant: boolean;
  reason: string;
}

export interface JudgeResult {
  verdicts: Map<number, PostVerdict>;
  /** Ids that got no verdict: empty text, a truncated or failed batch, or a row the model skipped. Input order. */
  unjudged: number[];
}

/** Pure: id to verdict. A row with a wrong type, an id outside `validIds`, no reason, or a second row for the same id is dropped, never guessed. */
export function parsePostVerdicts(text: string, validIds: ReadonlySet<number>): Map<number, PostVerdict> {
  const out = new Map<number, PostVerdict>();
  const contradicted = new Set<number>();
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start === -1 || end <= start) return out;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return out;
  }
  if (!Array.isArray(parsed)) return out;
  for (const row of parsed) {
    if (typeof row !== "object" || row === null) continue;
    const { n, relevant, reason } = row as Record<string, unknown>;
    if (typeof n !== "number" || !Number.isInteger(n) || !validIds.has(n)) continue;
    if (typeof relevant !== "boolean" || typeof reason !== "string" || reason.trim() === "") continue;
    // Two valid rows for one id contradict each other; picking either is guessing, so the id gets no verdict at all.
    if (contradicted.has(n) || out.has(n)) {
      out.delete(n);
      contradicted.add(n);
      continue;
    }
    out.set(n, { relevant, reason: reason.trim().slice(0, REASON_MAX) });
  }
  return out;
}

/**
 * Judges posts in batches of BATCH_SIZE. Refuses a duplicate id up front (a caller bug, thrown before any model call: a
 * shared id would credit one post's verdict to another). Past that it NEVER throws: a failed or cut-off batch yields no verdicts for itself and the
 * rest still run. A post with no text is never sent and is reported as unjudged, not as "not hiring"; every post ends up
 * either in `verdicts` or in `unjudged`, so the caller can see truncation.
 */
export async function judgeHiringPosts(posts: readonly PostToJudge[], generate: typeof generateText = generateText): Promise<JudgeResult> {
  const seen = new Set<number>();
  for (const p of posts) {
    if (seen.has(p.id)) throw new Error(`judgeHiringPosts: duplicate post id ${p.id}`);
    seen.add(p.id);
  }
  const verdicts = new Map<number, PostVerdict>();
  // The live API returns null text for some posts, so the type is not trusted.
  const textOf = (p: PostToJudge): string => (p.text ?? "").trim();
  const sendable = posts.filter((p) => textOf(p) !== "");
  for (let i = 0; i < sendable.length; i += BATCH_SIZE) {
    const batch = sendable.slice(i, i + BATCH_SIZE);
    try {
      const { text, finishReason } = await generate({
        model: JUDGE_MODEL,
        system: JUDGE_SYSTEM_PROMPT,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        // Item numbers are the caller's ids (global, multi-digit, not 1..N per batch) ON PURPOSE: the 94-post validation ran
        // with global indices in batches of 32 (batch two was 33-64). Do not "align" this with classify.ts; it would change
        // the user turn and invalidate the validation.
        prompt: batch.map((p) => `${p.id}. ${textOf(p).slice(0, TEXT_MAX)}`).join("\n\n"),
      });
      if (finishReason === "length") continue;
      for (const [id, verdict] of parsePostVerdicts(text, new Set(batch.map((p) => p.id)))) verdicts.set(id, verdict);
    } catch (error) {
      console.error("judgeHiringPosts batch failed", error);
    }
  }
  return { verdicts, unjudged: posts.filter((p) => !verdicts.has(p.id)).map((p) => p.id) };
}
