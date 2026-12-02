/**
 * The Greenhouse list adapter deliberately does NOT fetch descriptions
 * (16.5x bigger response, see the comment in greenhouse.ts). `globalThis.fetch`
 * is stubbed so the exported `greenhouseSource.fetchPostings` itself runs.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { greenhouseSource } from "@/lib/hiring/greenhouse";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stub(body: unknown) {
  const calls: string[] = [];
  globalThis.fetch = (async (url: string | URL) => {
    calls.push(String(url));
    return { ok: true, status: 200, statusText: "OK", json: async () => body };
  }) as unknown as typeof fetch;
  return calls;
}

const job = (over: Record<string, unknown> = {}) => ({
  id: 1001,
  title: "Backend Engineer",
  absolute_url: "https://example.test/jobs/1001",
  location: { name: "Remote" },
  ...over,
});

test("requests the bare list endpoint, with no query string (no ?content=true)", async () => {
  const calls = stub({ jobs: [] });
  await greenhouseSource.fetchPostings({ slug: "acme" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0], "https://boards-api.greenhouse.io/v1/boards/acme/jobs");
});

test("a job that carries content still syncs, and the list adapter leaves description unset", async () => {
  stub({ jobs: [job({ content: "&lt;p&gt;Own the ledger.&lt;/p&gt;" })] });
  const postings = await greenhouseSource.fetchPostings({ slug: "acme" });
  assert.equal(postings.length, 1);
  assert.equal(postings[0].externalId, "1001");
  assert.equal(postings[0].description, undefined);
});
