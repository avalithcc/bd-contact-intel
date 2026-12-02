/**
 * Lever, Ashby and Teamtailor already return the ad text in the list response
 * we fetch today (measured 2026-12-02: no extra request, no extra bytes), so
 * the adapters just map it through normalizePostingDescription. Payload shapes
 * are the real ones; `fetch` is stubbed so the exported sources themselves run.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { leverSource } from "@/lib/hiring/lever";
import { ashbySource } from "@/lib/hiring/ashby";
import { teamtailorSource } from "@/lib/hiring/teamtailor";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stub(body: unknown) {
  globalThis.fetch = (async () => ({
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => body,
  })) as unknown as typeof fetch;
}

const lever = (over: Record<string, unknown> = {}) => ({
  id: "abc-1",
  text: "Account Executive",
  hostedUrl: "https://jobs.lever.co/x/abc-1",
  categories: { location: "Remote" },
  description: "<div><p>Opening paragraph.</p></div>",
  descriptionPlain: "Opening paragraph.",
  lists: [
    { text: "What You'll Do", content: "<li>Pursue deals</li><li>Run demos</li>" },
    { text: "Who You Are", content: "<li>5 years in sales</li>" },
  ],
  additional: "<div>Base range $87,069-$124,385</div>",
  ...over,
});

test("lever: opening, lists and additional all reach the description, in order", async () => {
  stub([lever()]);
  const [p] = await leverSource.fetchPostings({ slug: "x" });
  // Mutation caught: using descriptionPlain (opening only) drops everything after line 1.
  assert.equal(
    p!.description,
    "Opening paragraph.\n\nWhat You'll Do\n\nPursue deals\nRun demos\n\nWho You Are\n\n5 years in sales\n\nBase range $87,069-$124,385",
  );
});

test("lever: a posting with no text fields still syncs with description undefined", async () => {
  stub([lever({ description: undefined, lists: undefined, additional: undefined })]);
  const [p] = await leverSource.fetchPostings({ slug: "x" });
  // Mutation caught: throwing or returning "" when the fields are absent.
  assert.equal(p!.title, "Account Executive");
  assert.equal(p!.description, undefined);
});

test("lever: text that normalizes to blank yields undefined, not an empty string", async () => {
  stub([lever({ description: "<div>&nbsp;</div>", lists: [], additional: "<p> </p>" })]);
  const [p] = await leverSource.fetchPostings({ slug: "x" });
  // Mutation caught: dropping the `?? undefined` (or the normalizer) stores "" / null.
  assert.equal(p!.description, undefined);
});

test("lever: entity-escaped markup becomes readable text", async () => {
  stub([lever({ description: "&lt;p&gt;R&amp;D &amp;amp; Ops&lt;/p&gt;", lists: [], additional: undefined })]);
  const [p] = await leverSource.fetchPostings({ slug: "x" });
  // Mutation caught: bypassing the normalizer leaves raw tags / &amp; in the prompt.
  assert.equal(p!.description, "R&D & Ops");
});

test("lever: a malformed list entry does not drop the posting", async () => {
  stub([lever({ lists: [null, { text: 5, content: 7 }, { text: "Ok", content: "<li>fine</li>" }] })]);
  const [p] = await leverSource.fetchPostings({ slug: "x" });
  // Mutation caught: dereferencing list.text without a guard throws on null.
  assert.ok(p!.description!.includes("fine"));
});

const ashby = (over: Record<string, unknown> = {}) => ({
  id: "job-1",
  title: "Engineer",
  location: "Remote",
  jobUrl: "https://jobs.ashbyhq.com/x/job-1",
  descriptionHtml: '<p style="min-height:1.5em">We build tools.</p><ul><li>Ship &amp; learn</li></ul>',
  descriptionPlain: "We build tools.\nShip & learn",
  ...over,
});

test("ashby: descriptionHtml maps into a normalized description", async () => {
  stub({ jobs: [ashby()] });
  const [p] = await ashbySource.fetchPostings({ slug: "x" });
  // Mutation caught: forgetting to map it at all, or leaving tags in.
  assert.equal(p!.description, "We build tools.\nShip & learn");
});

test("ashby: falls back to descriptionPlain when the HTML is absent or blank", async () => {
  stub({ jobs: [ashby({ descriptionHtml: "<p> </p>" }), ashby({ id: "j2", descriptionHtml: undefined })] });
  const ps = await ashbySource.fetchPostings({ slug: "x" });
  // Mutation caught: a blank-but-present HTML field must not shadow the plain text.
  assert.equal(ps[0]!.description, "We build tools.\nShip & learn");
  assert.equal(ps[1]!.description, "We build tools.\nShip & learn");
});

test("ashby: no description at all still syncs, undefined", async () => {
  stub({ jobs: [ashby({ descriptionHtml: undefined, descriptionPlain: undefined })] });
  const [p] = await ashbySource.fetchPostings({ slug: "x" });
  assert.equal(p!.externalId, "job-1");
  assert.equal(p!.description, undefined);
});

test("ashby: blank html and blank plain yield undefined, not an empty string", async () => {
  stub({ jobs: [ashby({ descriptionHtml: "  ", descriptionPlain: "\n" })] });
  const [p] = await ashbySource.fetchPostings({ slug: "x" });
  // Mutation caught: returning the raw "" / null from the normalizer.
  assert.equal(p!.description, undefined);
});

test("ashby: entity-escaped markup becomes readable text", async () => {
  stub({ jobs: [ashby({ descriptionHtml: "&lt;p&gt;Fish &amp;amp; chips&lt;/p&gt;" })] });
  const [p] = await ashbySource.fetchPostings({ slug: "x" });
  assert.equal(p!.description, "Fish & chips");
});

test("ashby: an unlisted posting is still skipped (description mapping did not disturb the filter)", async () => {
  stub({ jobs: [ashby({ isListed: false })] });
  assert.deepEqual(await ashbySource.fetchPostings({ slug: "x" }), []);
});

const tt = (over: Record<string, unknown> = {}) => ({
  id: "1",
  title: "Designer",
  url: "https://x.teamtailor.com/jobs/1-designer",
  content_html:
    '<figure><lite-youtube videoid="a"></lite-youtube></figure><h4><strong>Join us</strong></h4><p>R&amp;D team.</p>',
  ...over,
});

test("teamtailor: content_html maps into a normalized description, embeds stripped", async () => {
  stub({ items: [tt()] });
  const [p] = await teamtailorSource.fetchPostings({ slug: "x" });
  // Mutation caught: leaving content_html unmapped (the state before this change).
  assert.equal(p!.description, "Join us\nR&D team.");
});

test("teamtailor: no content_html still syncs, undefined", async () => {
  stub({ items: [tt({ content_html: undefined })] });
  const [p] = await teamtailorSource.fetchPostings({ slug: "x" });
  assert.equal(p!.title, "Designer");
  assert.equal(p!.description, undefined);
});

test("teamtailor: content that is only an embed normalizes to undefined, not an empty string", async () => {
  stub({ items: [tt({ content_html: '<figure><lite-youtube videoid="a"></lite-youtube></figure>' })] });
  const [p] = await teamtailorSource.fetchPostings({ slug: "x" });
  assert.equal(p!.description, undefined);
});

test("teamtailor: entity-escaped markup becomes readable text", async () => {
  stub({ items: [tt({ content_html: "&lt;p&gt;Sales &amp;amp; Ops&lt;/p&gt;" })] });
  const [p] = await teamtailorSource.fetchPostings({ slug: "x" });
  assert.equal(p!.description, "Sales & Ops");
});

test("teamtailor: a non-string content_html does not throw", async () => {
  stub({ items: [tt({ content_html: 42 })] });
  const [p] = await teamtailorSource.fetchPostings({ slug: "x" });
  assert.equal(p!.description, undefined);
});
