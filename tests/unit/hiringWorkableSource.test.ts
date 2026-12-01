/**
 * The Workable adapter's normalization. None of the other six adapters has a
 * test, so there is no file to extend — this one exists because Workable is the
 * only vendor whose location arrives as THREE separate fields
 * (`city`/`state`/`country`), any of which can be an empty string, while every
 * other adapter gets one free-text `location`. Joining them wrong is silent:
 * the posting still syncs, `classifyMarket` just files it as `other` and the
 * company drops out of every market cut.
 *
 * The payloads below are the real shape, taken from
 * `apply.workable.com/api/v1/widget/accounts/lawnstarter?details=true` on
 * 2026-12-01 (144 jobs). `globalThis.fetch` is stubbed so the exported
 * `workableSource.fetchPostings` itself runs — not a re-implementation of it.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { workableSource } from "@/lib/hiring/workable";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stub(body: unknown, init: { ok?: boolean; status?: number } = {}) {
  const calls: string[] = [];
  globalThis.fetch = (async (url: string | URL) => {
    calls.push(String(url));
    return {
      ok: init.ok ?? true,
      status: init.status ?? 200,
      statusText: init.status === 404 ? "Not Found" : "OK",
      json: async () => body,
    };
  }) as unknown as typeof fetch;
  return calls;
}

const job = (over: Record<string, unknown> = {}) => ({
  shortcode: "6210D5F0CD",
  title: "Analytics Engineering Manager, Data Platform & Governance",
  city: "Bogota",
  state: "",
  country: "Colombia",
  telecommuting: true,
  department: "Analytics",
  url: "https://apply.workable.com/j/6210D5F0CD",
  shortlink: "https://apply.workable.com/j/6210D5F0CD",
  published_on: "2026-11-30",
  ...over,
});

test("normalizes a posting into the pipeline's shape", async () => {
  const calls = stub({ name: "LawnStarter", jobs: [job()] });
  const [p] = await workableSource.fetchPostings({ slug: "lawnstarter" });

  assert.ok(calls[0]!.includes("details=true"), "details=true is what makes the location fields present at all");
  assert.equal(p!.externalId, "6210D5F0CD", "the shortcode is the ATS's own id, used for per-company dedup");
  assert.equal(p!.title, "Analytics Engineering Manager, Data Platform & Governance");
  assert.equal(p!.location, "Bogota, Colombia", "empty state dropped, most specific part first");
  assert.equal(p!.url, "https://apply.workable.com/j/6210D5F0CD");
  assert.equal(p!.department, "Analytics");
  assert.deepEqual(p!.postedAt, new Date("2026-11-30"));
});

test("a country-only posting keeps its country", async () => {
  // The real LawnStarter shape: city and state blank, country set. Dropping it
  // would make a Mexico role classify as `other` and vanish from the LATAM cut.
  stub({ jobs: [job({ city: "", state: "", country: "Mexico" })] });
  const [p] = await workableSource.fetchPostings({ slug: "lawnstarter" });
  assert.equal(p!.location, "Mexico");
});

test("telecommuting does NOT get written into the location", async () => {
  // markets.ts strips work-mode words before classifying, so prepending
  // "Remote" would add a token it is about to remove.
  stub({ jobs: [job({ city: "Sao Paulo", state: "", country: "Brazil", telecommuting: true })] });
  const [p] = await workableSource.fetchPostings({ slug: "x" });
  assert.equal(p!.location, "Sao Paulo, Brazil");
  assert.ok(!/remote/i.test(p!.location));
});

test("a posting with no geography at all yields an empty location, not a guess", async () => {
  // classifyMarket files "" as `other`, the same deliberate answer it gives a
  // bare "Remote": there is no way to know which market it is open to.
  stub({ jobs: [job({ city: "", state: "", country: "", telecommuting: true })] });
  const [p] = await workableSource.fetchPostings({ slug: "x" });
  assert.equal(p!.location, "");
});

test("a malformed entry is skipped, not thrown on", async () => {
  // One bad entry must not drop a whole company's sync.
  stub({ jobs: [{ title: "no shortcode" }, job(), { shortcode: "X" }, null, "nope"] });
  const out = await workableSource.fetchPostings({ slug: "x" });
  assert.equal(out.length, 1, "only the well-formed entry survives");
  assert.equal(out[0]!.externalId, "6210D5F0CD");
});

test("falls back to the shortlink when url is absent", async () => {
  stub({ jobs: [job({ url: undefined })] });
  const [p] = await workableSource.fetchPostings({ slug: "x" });
  assert.equal(p!.url, "https://apply.workable.com/j/6210D5F0CD");
});

test("a non-ok response throws and names the slug", async () => {
  stub({}, { ok: false, status: 404 });
  await assert.rejects(workableSource.fetchPostings({ slug: "nope" }), /Workable fetch failed for slug "nope": 404/);
});

test("a response without a jobs array throws", async () => {
  stub({ name: "LawnStarter" });
  await assert.rejects(workableSource.fetchPostings({ slug: "x" }), /without a jobs array/);
});

test("a bad config throws before any request", async () => {
  const calls = stub({ jobs: [] });
  await assert.rejects(workableSource.fetchPostings({ notASlug: 1 }), /Invalid Workable config/);
  assert.deepEqual(calls, [], "nothing was fetched");
});

test("an absurd payload is refused by the sanity bound", async () => {
  stub({ jobs: Array.from({ length: 2001 }, () => job()) });
  await assert.rejects(workableSource.fetchPostings({ slug: "x" }), /exceeding the 2000 sanity bound/);
});
