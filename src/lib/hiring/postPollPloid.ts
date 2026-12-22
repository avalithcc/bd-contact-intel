/**
 * DB-free: the `ploid /linkedin/posts` endpoint, i.e. everything that knows its request and response shape. The Monid client never
 * interprets `output` (the shape belongs to the ENDPOINT: litescrape /linkedin/company-posts answers `output.posts[]`, this one
 * `output.data.items[]`), so the extractor lives here and nowhere else.
 */
import type { MonidClient } from "@/lib/monid/client";
import { POST_POLL_MAX_WAIT_MS, POST_POLL_POSTS_LIMIT, PaidRunUnrecordedError, type DuePerson, type FetchOutcome, type PollOutcomeRow, type RawPost } from "@/lib/hiring/postPollRun";
import { profileSlugOf } from "@/lib/hiring/postPoll";

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

export type Extraction = { ok: true; posts: RawPost[] } | { ok: false; message: string };

/**
 * "No `items` field at all" (shape unknown) is an ERROR and "items is an empty array" is a genuine "no posts": the first must never
 * collapse into the second, because an empty list reads exactly like "nothing found". Items without a usable `postUrl` are skipped,
 * but a non-empty list that yields none is an error too (the field names changed), not an empty result.
 */
export function extractPloidPosts(output: unknown): Extraction {
  const items = isRecord(output) && isRecord(output.data) ? output.data.items : undefined;
  if (!Array.isArray(items)) return { ok: false, message: "ploid output has no data.items array" };
  const posts: RawPost[] = [];
  for (const item of items) {
    if (!isRecord(item) || typeof item.postUrl !== "string" || item.postUrl.trim() === "") continue;
    posts.push({ postUrl: item.postUrl, text: typeof item.text === "string" ? item.text : "" });
  }
  if (items.length > 0 && posts.length === 0) return { ok: false, message: "ploid items carry no postUrl" };
  return { ok: true, posts };
}

/** Rejections that say the whole workspace is unusable, not that this person's request was bad. */
const WORKSPACE_REJECTIONS = new Set([401, 402, 403]);

/**
 * Resumes the person's pending paid run when there is one (NEVER starts a second: that pays twice), otherwise starts a run.
 * Whenever a run is still unread the SAME run id comes back as `pending`: the caller overwrites pending_run_id with it.
 */
export async function fetchPloidPosts(client: Pick<MonidClient, "runToCompletion" | "resumeRun">, person: DuePerson, sleep: (ms: number) => Promise<void>,
  /** REQUIRED so that wiring cannot silently drop it: records the id of a run the moment it is created. A failure HALTS the sweep (PaidRunUnrecordedError). */
  recordStart: (outcome: PollOutcomeRow, at: Date) => Promise<void>,
): Promise<FetchOutcome> {
  const onStart = async (runId: string) => {
    try {
      await recordStart({ personId: person.personId, pendingRunId: runId, pollError: null }, new Date());
    } catch (err) {
      console.error("post-poll: paid run created but NOT recorded, run id:", runId);
      throw new PaidRunUnrecordedError(runId, err);
    }
  };
  const outcome =
    person.pendingRunId !== null
      ? await client.resumeRun(person.pendingRunId)
      : await client.runToCompletion({
          provider: "ploid",
          endpoint: "/linkedin/posts",
          input: { queryParams: { identifier: profileSlugOf(person.profileKey), limit: POST_POLL_POSTS_LIMIT } },
          maxWaitMs: POST_POLL_MAX_WAIT_MS,
          sleep,
          onStart,
        });
  switch (outcome.kind) {
    case "completed": {
      const extracted = extractPloidPosts(outcome.output);
      return extracted.ok ? { kind: "posts", posts: extracted.posts, runId: outcome.runId } : { kind: "error", message: extracted.message };
    }
    case "pending":
    case "deadline":
      return { kind: "pending", runId: outcome.runId };
    case "rate_limited":
      return { kind: "halt", message: "rate_limited" };
    case "blocked":
      // A fresh start blocked means a workspace control will block everything: halt. A RESUMED run blocked is about that one run.
      return person.pendingRunId !== null ? { kind: "error", message: "resumed_run_blocked" } : { kind: "halt", message: "blocked_by_workspace_control" };
    case "rejected":
      return WORKSPACE_REJECTIONS.has(outcome.status) ? { kind: "halt", message: `rejected_${outcome.status}` } : { kind: "error", message: `rejected_${outcome.status}` };
    case "completed_unclear":
      return { kind: "error", message: `completed_unclear_${outcome.reason}` };
    case "provider_error":
      return { kind: "error", message: `provider_error_${outcome.httpStatus}` };
    case "poll_failed":
      return { kind: "error", message: `poll_failed_${outcome.status}` };
    case "unknown":
      return { kind: "error", message: "start_unknown" };
    default:
      return { kind: "error", message: outcome.kind };
  }
}
