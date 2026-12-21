import assert from "node:assert/strict";
import { test } from "node:test";
import { MANUAL_PASTE_SOURCE, LINKEDIN_POST_SOURCE, pastedNotesFromRows } from "@/lib/outreach/personNotes";
import { buildPostSignalRows, normalizePostUrl, profileSlugOf, type JudgedPost } from "@/lib/hiring/postPoll";

const OWN = "https://www.linkedin.com/posts/jane-doe_we-are-hiring-a-backend-engineer-activity-111-aaaa";
const RESHARE = "https://www.linkedin.com/posts/someone-else_platform-team-is-growing-activity-222-bbbb";
const BARE = "https://www.linkedin.com/posts/ugcPost-333-cccc_dddd";
const posts: JudgedPost[] = [
  { postUrl: OWN, text: "We are hiring a backend engineer", reason: "open backend role" },
  { postUrl: RESHARE, text: "Platform team is growing", reason: "platform team hiring" },
  { postUrl: BARE, text: "Join our team", reason: "open role" },
];
const KEY = "linkedin.com/in/jane-doe";

test("a judged post is never recorded under the manual paste source", () => {
  // readPastedSignals puts manual_paste bodies FIRST in the outreach prompt; a machine-judged post must never reach it.
  assert.notEqual(LINKEDIN_POST_SOURCE, MANUAL_PASTE_SOURCE);
  const { rows } = buildPostSignalRows("p-1", KEY, posts);
  assert.equal(rows.length, 1);
  assert.deepEqual(pastedNotesFromRows(rows.map((r) => ({ source: r.source, data: { ...(r.data as object), body: "x" } }))), []);
});

test("the row carries the post url, text, reason and authorship, and no human actor", () => {
  const [own] = buildPostSignalRows("p-1", KEY, posts).rows;
  assert.equal(own!.source, LINKEDIN_POST_SOURCE);
  assert.equal(own!.personId, "p-1");
  assert.equal(own!.actorBdId, null);
  assert.deepEqual(own!.data, { postUrl: OWN, text: "We are hiring a backend engineer", reason: "open backend role", authorship: "own" });
});

test("only the person's own post becomes a signal; a reshare and an unattributable post come back as leads", () => {
  const { rows, leads } = buildPostSignalRows("p-1", KEY, posts);
  assert.deepEqual(rows.map((r) => (r.data as { postUrl: string }).postUrl), [OWN]);
  assert.deepEqual(leads.map((l) => [l.postUrl, l.authorship, l.authorSlug]), [
    [RESHARE, "reshare", "someone-else"],
    [BARE, "unknown", null],
  ]);
});

test("profileSlugOf strips the prefix and a trailing slash, and nothing else", () => {
  assert.equal(profileSlugOf("linkedin.com/in/jane-doe"), "jane-doe");
  assert.equal(profileSlugOf("linkedin.com/in/jane-doe/"), "jane-doe");
});

test("normalizePostUrl drops query, fragment and trailing slash, and keeps the slug case and encoding", () => {
  assert.equal(normalizePostUrl(`${OWN}?utm_source=share&rcm=XYZ#top`), OWN);
  assert.equal(normalizePostUrl("https://www.linkedin.com/feed/update/urn:li:activity:7000000000000000001/"), "https://www.linkedin.com/feed/update/urn:li:activity:7000000000000000001");
  const encoded = "https://www.linkedin.com/posts/Jos%C3%A9-Perez_hiring-activity-1-abcd";
  assert.equal(normalizePostUrl(encoded), encoded);
});

test("normalizePostUrl lowercases the host only, so host spellings of one post share a key and the slug keeps its case", () => {
  const path = "posts/Jane-Doe_hiring-activity-1-abcd";
  assert.equal(normalizePostUrl(`https://WWW.LinkedIn.com/${path}`), `https://www.linkedin.com/${path}`);
  assert.equal(normalizePostUrl(`https://linkedin.com/${path}`), `https://linkedin.com/${path}`);
  assert.equal(normalizePostUrl(`https://ES.linkedin.com/${path}/`), `https://es.linkedin.com/${path}`);
});

test("the same post with a tracking parameter yields the same stored url, and own is still recognised", () => {
  const [a] = buildPostSignalRows("p-1", KEY, [{ ...posts[0]!, postUrl: `${OWN}?utm_source=share` }]).rows;
  const [b] = buildPostSignalRows("p-1", KEY, [posts[0]!]).rows;
  assert.deepEqual(a!.data, b!.data);
});

test("the builder does not mutate its input and gives the same plan when called twice", () => {
  // Dirty urls on purpose: a builder that normalised IN PLACE would change this input and be caught.
  const input = structuredClone(posts).map((p) => ({ ...p, postUrl: `${p.postUrl}/?utm_source=share` }));
  const before = structuredClone(input);
  const first = buildPostSignalRows("p-1", KEY, input);
  const second = buildPostSignalRows("p-1", KEY, input);
  assert.deepEqual(input, before);
  assert.deepEqual(first, second);
});
