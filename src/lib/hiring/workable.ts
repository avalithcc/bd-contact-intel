import type { JobSource, NormalizedPosting } from "./types";

export interface WorkableConfig {
  slug: string;
}

interface WorkablePosting {
  shortcode: string;
  title: string;
  city?: string;
  state?: string;
  country?: string;
  telecommuting?: boolean;
  url?: string;
  shortlink?: string;
  department?: string;
  published_on?: string;
}

function isWorkableConfig(config: unknown): config is WorkableConfig {
  return (
    typeof config === "object" &&
    config !== null &&
    typeof (config as { slug?: unknown }).slug === "string"
  );
}

function isWorkablePosting(entry: unknown): entry is WorkablePosting {
  return (
    typeof entry === "object" &&
    entry !== null &&
    typeof (entry as { shortcode?: unknown }).shortcode === "string" &&
    typeof (entry as { title?: unknown }).title === "string"
  );
}

// Same sanity bound as the other adapters: one malformed or huge payload must
// not balloon memory and DB work for a single company.
const MAX_POSTINGS_PER_RESPONSE = 2000;

/**
 * Workable's location fields are SEPARATE (`city`, `state`, `country`) and any
 * of them can be an empty string, unlike every other adapter here, which gets
 * one free-text `location`. They are joined into the single string
 * `classifyMarket` reads (src/lib/hiring/markets.ts), most specific first, so
 * "Bogota, Colombia" and a country-only "Mexico" both classify correctly.
 *
 * `telecommuting` is NOT folded in. markets.ts strips work-mode words from a
 * location before classifying ("Remote, Denver, CO" is Denver), so prepending
 * "Remote" would add a token it is about to remove — and a remote job with a
 * country still classifies on the country. A remote job with NO geography at
 * all stays an empty string, which classifies as `other`, the same deliberate
 * answer markets.ts gives for a bare "Remote".
 */
function joinLocation(p: WorkablePosting): string {
  return [p.city, p.state, p.country]
    .map((part) => (typeof part === "string" ? part.trim() : ""))
    .filter(Boolean)
    .join(", ");
}

/**
 * Workable's public job board API — no auth required:
 * https://apply.workable.com/api/v1/widget/accounts/{slug}?details=true
 *
 * `details=true` is what makes the response carry `city`/`state`/`country` per
 * job; without it the locations come back empty and every posting would
 * classify as `other`.
 *
 * The response also carries the ACCOUNT NAME at `name` (verified 2026-12-01:
 * slug `lawnstarter` returns "LawnStarter"), which is identity evidence of the
 * kind Greenhouse's `boards-api.greenhouse.io/v1/boards/{slug}` gives and Ashby
 * does not. `fetchPostings` does not use it — the JobSource contract is
 * postings only — but a future slug-verification step should read it rather
 * than inferring identity from job titles.
 *
 * Added 2026-12-01: 3 of the 94 Wellfound LATAM companies publish here
 * (LawnStarter, Intuition Machines, Blaze), carrying 10 of the 65 postings on
 * an ATS this CRM can read, and they were invisible because no adapter existed.
 * Registering it in ./registry.ts is the whole change — discovery derives its
 * probe list from `Object.keys(JOB_SOURCES)`, so it starts probing Workable on
 * its own.
 */
export const workableSource: JobSource = {
  async fetchPostings(config: unknown): Promise<NormalizedPosting[]> {
    if (!isWorkableConfig(config)) {
      throw new Error(
        `Invalid Workable config: expected { slug: string }, got ${JSON.stringify(config)}`,
      );
    }
    const url = `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(config.slug)}?details=true`;
    // Cap each request so one hanging ATS can't eat the whole 60s function
    // budget (see maxDuration in the sync route) and starve later companies.
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) {
      throw new Error(
        `Workable fetch failed for slug "${config.slug}": ${res.status} ${res.statusText}`,
      );
    }
    const body: unknown = await res.json();
    const jobs = (body as { jobs?: unknown }).jobs;
    if (!Array.isArray(jobs)) {
      throw new Error(
        `Workable fetch for slug "${config.slug}" returned a response without a jobs array`,
      );
    }
    if (jobs.length > MAX_POSTINGS_PER_RESPONSE) {
      throw new Error(
        `Workable fetch for slug "${config.slug}" returned ${jobs.length} postings, ` +
          `exceeding the ${MAX_POSTINGS_PER_RESPONSE} sanity bound`,
      );
    }
    // Skip (rather than crash on) entries that don't match the expected shape:
    // one malformed entry must not drop the whole company's sync.
    return jobs.filter(isWorkablePosting).map((p) => ({
      externalId: p.shortcode,
      title: p.title,
      location: joinLocation(p),
      url: p.url ?? p.shortlink ?? "",
      department: p.department,
      // `published_on` is a bare date ("2026-11-30"), which Date parses as UTC
      // midnight — the same treatment the other adapters' ISO strings get.
      postedAt: p.published_on ? new Date(p.published_on) : undefined,
    }));
  },
};
