import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { fetchGreenhousePostingDescription, greenhousePostingApiUrl } from "@/lib/hiring/postingDescriptionFetch";

const API = "https://boards-api.greenhouse.io/v1/boards/clara/jobs/5292702007";

test("job-boards host maps to the single-posting API url", () => {
  assert.equal(greenhousePostingApiUrl("https://job-boards.greenhouse.io/clara/jobs/5292702007"), API);
});

test("boards host maps to the same API url", () => {
  assert.equal(greenhousePostingApiUrl("https://boards.greenhouse.io/clara/jobs/5292702007"), API);
});

test("a trailing slash is tolerated", () => {
  assert.equal(greenhousePostingApiUrl("https://job-boards.greenhouse.io/clara/jobs/5292702007/"), API);
});

test("a query string on the stored url is dropped, not forwarded", () => {
  assert.equal(greenhousePostingApiUrl("https://job-boards.greenhouse.io/clara/jobs/5292702007?gh_src=abc"), API);
});

test("a non-Greenhouse url returns null", () => {
  assert.equal(greenhousePostingApiUrl("https://jobs.lever.co/clara/5292702007"), null);
  assert.equal(greenhousePostingApiUrl("https://evil.test/boards.greenhouse.io/clara/jobs/5292702007"), null);
});

test("a Greenhouse host without /jobs/<id> returns null", () => {
  assert.equal(greenhousePostingApiUrl("https://job-boards.greenhouse.io/clara"), null);
  assert.equal(greenhousePostingApiUrl("https://job-boards.greenhouse.io/clara/jobs"), null);
});

test("a non-numeric id returns null (pinned: only numeric ids are spliced into the API url)", () => {
  assert.equal(greenhousePostingApiUrl("https://job-boards.greenhouse.io/clara/jobs/abc"), null);
});

test("dot segments that would resolve to another posting return null, in every spelling", () => {
  const base = "https://job-boards.greenhouse.io/clara/jobs/123";
  assert.equal(greenhousePostingApiUrl(`${base}/../456`), null);
  assert.equal(greenhousePostingApiUrl(`${base}/%2e%2e/456`), null);
  assert.equal(greenhousePostingApiUrl(`${base}/%2E./456`), null);
  assert.equal(greenhousePostingApiUrl(`${base}/.\t./456`), null);
  assert.equal(greenhousePostingApiUrl(`${base}/.\n./456`), null);
  assert.equal(greenhousePostingApiUrl(`${base}\\..\\456`), null);
});

test("a tab or newline inside the id or slug returns null rather than being silently removed", () => {
  assert.equal(greenhousePostingApiUrl("https://job-boards.greenhouse.io/clara/jobs/12\t3"), null);
  assert.equal(greenhousePostingApiUrl("https://job-boards.greenhouse.io/cl\nara/jobs/123"), null);
});

test("userinfo and a non-default port return null", () => {
  assert.equal(greenhousePostingApiUrl("https://x@job-boards.greenhouse.io/clara/jobs/123"), null);
  assert.equal(greenhousePostingApiUrl("https://x:y@job-boards.greenhouse.io/clara/jobs/123"), null);
  assert.equal(greenhousePostingApiUrl("https://job-boards.greenhouse.io:8443/clara/jobs/123"), null);
});

test("a non-https scheme returns null", () => {
  assert.equal(greenhousePostingApiUrl("http://job-boards.greenhouse.io/clara/jobs/123"), null);
});

test("a percent-encoded slug or id returns null", () => {
  assert.equal(greenhousePostingApiUrl("https://job-boards.greenhouse.io/cl%61ra/jobs/123"), null);
});

test("a leading-zero id is kept verbatim, not renumbered", () => {
  assert.equal(
    greenhousePostingApiUrl("https://job-boards.greenhouse.io/clara/jobs/0007"),
    "https://boards-api.greenhouse.io/v1/boards/clara/jobs/0007",
  );
});

test("garbage input returns null instead of throwing", () => {
  assert.equal(greenhousePostingApiUrl("not a url"), null);
  assert.equal(greenhousePostingApiUrl(""), null);
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stub(res: { ok?: boolean; status?: number; body?: unknown; throws?: boolean }) {
  const calls: string[] = [];
  globalThis.fetch = (async (url: string | URL) => {
    calls.push(String(url));
    if (res.throws) throw new Error("boom");
    return { ok: res.ok ?? true, status: res.status ?? 200, json: async () => res.body };
  }) as unknown as typeof fetch;
  return calls;
}

const STORED = "https://job-boards.greenhouse.io/clara/jobs/5292702007";

test("happy path: requests the derived API url and returns normalized text", async () => {
  const calls = stub({ body: { content: "&lt;p&gt;Own the ledger &amp;amp; billing.&lt;/p&gt;&lt;p&gt;Ship weekly.&lt;/p&gt;" } });
  assert.equal(await fetchGreenhousePostingDescription(STORED), "Own the ledger & billing.\nShip weekly.");
  assert.deepEqual(calls, [API]);
});

test("non-OK status returns null", async () => {
  stub({ ok: false, status: 404, body: { content: "&lt;p&gt;x&lt;/p&gt;" } });
  assert.equal(await fetchGreenhousePostingDescription(STORED), null);
});

test("a body with no content key returns null", async () => {
  stub({ body: { id: 1 } });
  assert.equal(await fetchGreenhousePostingDescription(STORED), null);
});

test("a body that is null returns null", async () => {
  stub({ body: null });
  assert.equal(await fetchGreenhousePostingDescription(STORED), null);
});

test("content that normalizes to blank returns null, not an empty string", async () => {
  stub({ body: { content: "&lt;p&gt;&lt;/p&gt;" } });
  assert.equal(await fetchGreenhousePostingDescription(STORED), null);
});

test("a network error or timeout returns null instead of throwing", async () => {
  stub({ throws: true });
  assert.equal(await fetchGreenhousePostingDescription(STORED), null);
});

test("a non-Greenhouse url makes no network call", async () => {
  const calls = stub({ body: { content: "&lt;p&gt;x&lt;/p&gt;" } });
  assert.equal(await fetchGreenhousePostingDescription("https://jobs.lever.co/a/1"), null);
  assert.equal(calls.length, 0);
});

test("EU-region boards (real stored shapes) map to the same global API host", () => {
  assert.equal(
    greenhousePostingApiUrl("https://job-boards.eu.greenhouse.io/getnet/jobs/5015296101"),
    "https://boards-api.greenhouse.io/v1/boards/getnet/jobs/5015296101",
  );
  assert.equal(
    greenhousePostingApiUrl("https://job-boards.eu.greenhouse.io/brainlabs/jobs/4901722101"),
    "https://boards-api.greenhouse.io/v1/boards/brainlabs/jobs/4901722101",
  );
});

test("the boards.eu form drops its ?gh_jid query", () => {
  assert.equal(
    greenhousePostingApiUrl("https://boards.eu.greenhouse.io/nice/jobs/5041250101?gh_jid=5041250101"),
    "https://boards-api.greenhouse.io/v1/boards/nice/jobs/5041250101",
  );
});

test("hosts are matched exactly: lookalikes and the API host itself return null", () => {
  assert.equal(greenhousePostingApiUrl("https://boards.eu.greenhouse.io.evil.com/clara/jobs/123"), null);
  assert.equal(greenhousePostingApiUrl("https://notgreenhouse.io/clara/jobs/123"), null);
  assert.equal(greenhousePostingApiUrl("https://evil-boards.eu.greenhouse.io/clara/jobs/123"), null);
  assert.equal(greenhousePostingApiUrl("https://boards-api.greenhouse.io/clara/jobs/123"), null);
});

test("the hardening cases hold on both EU hosts too", () => {
  for (const host of ["boards.eu.greenhouse.io", "job-boards.eu.greenhouse.io"]) {
    const base = `https://${host}/clara/jobs/123`;
    assert.equal(greenhousePostingApiUrl(`${base}/../456`), null);
    assert.equal(greenhousePostingApiUrl(`${base}/%2e%2e/456`), null);
    assert.equal(greenhousePostingApiUrl(`${base}/.\t./456`), null);
    assert.equal(greenhousePostingApiUrl(`${base}\\..\\456`), null);
    assert.equal(greenhousePostingApiUrl(`https://x@${host}/clara/jobs/123`), null);
    assert.equal(greenhousePostingApiUrl(`https://${host}:8443/clara/jobs/123`), null);
    assert.equal(greenhousePostingApiUrl(`http://${host}/clara/jobs/123`), null);
  }
});
