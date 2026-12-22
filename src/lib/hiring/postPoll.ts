/**
 * Pure, DB-free half of the LinkedIn post poll: what a judged post becomes as a `signal` row. The writer is in postPollDb.ts.
 * The row is shaped here and nowhere else, so the tests build their fixtures from the real producer.
 */
import type { NewSignal } from "@/db/schema";
import { normalizeProfileKey } from "@/lib/csv";
import { attributeAuthor, postAuthorRawSlug, postAuthorSlug, type Authorship } from "@/lib/hiring/postJudge";
import { LINKEDIN_POST_SOURCE } from "@/lib/outreach/personNotes";

/** A post the judge said advertises an open role. */
export interface JudgedPost {
  postUrl: string;
  text: string;
  reason: string;
}

/** A hiring post that is NOT this person's own: reported to the run as a discovery lead, never recorded as their signal. */
export interface PostLead {
  postUrl: string;
  authorship: Exclude<Authorship, "own">;
  /** The slug the URL names as author (a reshare names the real hiring manager); null when the URL carries none. */
  authorSlug: string | null;
  /**
   * The key to compare with person.profile_key, built by normalizeProfileKey: the SAME function that produced person.profile_key, from the
   * RAW (still percent-encoded) slug. authorSlug is decoded for display and does NOT match an encoded profile_key (accented and encoded
   * slugs miss); these two values are comparable only because one function made both. Null when authorSlug is null.
   */
  authorProfileKey: string | null;
  text: string;
  reason: string;
}

export interface PostSignalPlan {
  rows: NewSignal[];
  leads: PostLead[];
}

const PROFILE_PREFIX = "linkedin.com/in/";

/** `linkedin.com/in/<slug>` (person.profile_key) to `<slug>`; what attributeAuthor compares the post URL against. */
export function profileSlugOf(profileKey: string): string {
  const rest = profileKey.startsWith(PROFILE_PREFIX) ? profileKey.slice(PROFILE_PREFIX.length) : profileKey;
  return rest.replace(/\/+$/, "");
}

/**
 * The idempotency key of a post: the URL without query string, fragment and trailing slash, with the HOST lowercased (www.linkedin.com,
 * linkedin.com and es.linkedin.com are different keys for one post, and each extra key is a second payment). The path is NOT lowercased
 * and NOT decoded: the slug is part of the identity and attributeAuthor parses it. The stored postUrl and the unique index both see this value.
 */
export function normalizePostUrl(postUrl: string): string {
  return postUrl
    .trim()
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
    .replace(/^(https?:\/\/)([^/]+)/i, (_m, scheme: string, host: string) => scheme.toLowerCase() + host.toLowerCase());
}

/** The join key for a post's author (see PostLead.authorProfileKey). */
export function authorProfileKeyOf(postUrl: string): string | null {
  const raw = postAuthorRawSlug(postUrl);
  return raw === null ? null : normalizeProfileKey(`${PROFILE_PREFIX}${raw}`);
}

/**
 * Only a post the person wrote themselves becomes their signal. A reshare names someone else as the hiring party, and an
 * unattributable post (the bare ugcPost form) cannot be pinned on anyone: both come back as `leads` instead.
 *
 * This is also what makes signal_linkedin_post_unique (keyed by the URL alone) correct: an own post has exactly one author, so one
 * URL is one signal for one person, and a reshare can never claim the key before the real author's own poll does.
 * Never mutates `posts`.
 */
export function buildPostSignalRows(personId: string, profileKey: string, posts: readonly JudgedPost[]): PostSignalPlan {
  const slug = profileSlugOf(profileKey);
  const plan: PostSignalPlan = { rows: [], leads: [] };
  for (const post of posts) {
    const postUrl = normalizePostUrl(post.postUrl);
    const authorship = attributeAuthor(postUrl, slug);
    if (authorship === "own") {
      plan.rows.push({ personId, source: LINKEDIN_POST_SOURCE, actorBdId: null, data: { postUrl, text: post.text, reason: post.reason, authorship } });
    } else {
      plan.leads.push({ postUrl, authorship, authorSlug: postAuthorSlug(postUrl), authorProfileKey: authorProfileKeyOf(postUrl), text: post.text, reason: post.reason });
    }
  }
  return plan;
}
