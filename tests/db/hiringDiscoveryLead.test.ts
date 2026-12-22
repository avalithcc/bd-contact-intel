/**
 * The discovery-lead table against a scratch database: the idempotent writer and the by-author read. Opt-in and fail-closed:
 * `npm run test:db`, DATABASE_URL must name a local `_e2e` database that has drizzle/0079 applied. Every row carries a per-run token
 * in its slug and is removed afterwards. Leads are built by the real producer (buildPostSignalRows), never by hand.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { assertScratchDatabaseUrl } from "../launch-readiness/scratchDbGuard";

assertScratchDatabaseUrl(process.env.DATABASE_URL);

const run = randomUUID().slice(0, 8);
const personIds: string[] = [];
const slugPrefix = `zz-${run}-`;

async function seedPerson(name: string, profileKey: string | null): Promise<string> {
  const { db } = await import("@/db");
  const { person } = await import("@/db/schema");
  const [p] = await db.insert(person).values({ firstName: name, lastName: run, profileKey, roleGroup: "c_level_tech" }).returning();
  personIds.push(p!.id);
  return p!.id;
}

after(async () => {
  const { db } = await import("@/db");
  const { person, hiringDiscoveryLead } = await import("@/db/schema");
  const { inArray, like } = await import("drizzle-orm");
  await db.delete(hiringDiscoveryLead).where(like(hiringDiscoveryLead.postUrl, `%${slugPrefix}%`));
  if (personIds.length) await db.delete(person).where(inArray(person.id, personIds));
});

const url = (slug: string, n: number) => `https://www.linkedin.com/posts/${slug}_hiring-post-${n}-activity-${n}-abcd`;

/** Leads exactly as the sweep produces them: polled person `finder` reshares posts written by `authorSlug`. */
async function leadsFrom(finder: string, finderSlug: string, posts: { postUrl: string; text?: string; reason?: string }[]) {
  const { buildPostSignalRows } = await import("@/lib/hiring/postPoll");
  const plan = buildPostSignalRows(finder, `linkedin.com/in/${finderSlug}`, posts.map((p) => ({ postUrl: p.postUrl, text: p.text ?? "We are hiring", reason: p.reason ?? "open role" })));
  return plan.leads;
}

async function rowsFor(authorSlug: string) {
  const { db } = await import("@/db");
  const { hiringDiscoveryLead } = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  return db.select().from(hiringDiscoveryLead).where(eq(hiringDiscoveryLead.authorSlug, authorSlug));
}

test("a lead is stored once per normalised post URL: re-poll, tracking parameter, duplicate in one batch and a second resharer all no-op", async () => {
  const { recordDiscoveryLeads } = await import("@/lib/hiring/postPollDb");
  const a = await seedPerson("idem-a", `linkedin.com/in/${slugPrefix}idem-a`);
  const b = await seedPerson("idem-b", `linkedin.com/in/${slugPrefix}idem-b`);
  const author = `${slugPrefix}idem-author`;
  const post = { postUrl: url(author, 1) };

  assert.equal(await recordDiscoveryLeads(a, await leadsFrom(a, `${slugPrefix}idem-a`, [post, post])), 1, "a duplicate inside one batch");
  assert.equal(await recordDiscoveryLeads(a, await leadsFrom(a, `${slugPrefix}idem-a`, [post])), 0, "the same post on a later poll");
  assert.equal(await recordDiscoveryLeads(a, await leadsFrom(a, `${slugPrefix}idem-a`, [{ postUrl: `${post.postUrl}?utm_source=share` }])), 0, "a tracking parameter");
  assert.equal(await recordDiscoveryLeads(b, await leadsFrom(b, `${slugPrefix}idem-b`, [post])), 0, "a second person resharing the same post");
  assert.equal(await recordDiscoveryLeads(a, await leadsFrom(a, `${slugPrefix}idem-a`, [{ postUrl: url(author, 2) }])), 1, "a different post still records");
  const rows = await rowsFor(author);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.postUrl === r.postUrl.split("?")[0] && r.status === "new" && r.authorship === "reshare"));
  assert.equal(rows.find((r) => r.postUrl === post.postUrl)!.foundViaPersonId, a, "the FIRST finder is kept");
});

test("a repeat sighting touches nothing: a dismissed lead is not resurrected and its text and reason are not overwritten", async () => {
  const { recordDiscoveryLeads } = await import("@/lib/hiring/postPollDb");
  const { db } = await import("@/db");
  const { hiringDiscoveryLead } = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  const a = await seedPerson("dis-a", `linkedin.com/in/${slugPrefix}dis-a`);
  const author = `${slugPrefix}dis-author`;
  const post = { postUrl: url(author, 3), text: "first text", reason: "first reason" };
  await recordDiscoveryLeads(a, await leadsFrom(a, `${slugPrefix}dis-a`, [post]));
  await db.update(hiringDiscoveryLead).set({ status: "dismissed" }).where(eq(hiringDiscoveryLead.authorSlug, author));

  assert.equal(await recordDiscoveryLeads(a, await leadsFrom(a, `${slugPrefix}dis-a`, [{ ...post, text: "second text", reason: "second reason" }])), 0);
  const [row] = await rowsFor(author);
  assert.deepEqual([row!.status, row!.postText, row!.reason], ["dismissed", "first text", "first reason"]);
});

test("an unattributable post (the bare ugcPost URL) is stored with a null author, and an empty batch writes nothing", async () => {
  const { recordDiscoveryLeads } = await import("@/lib/hiring/postPollDb");
  const { db } = await import("@/db");
  const { hiringDiscoveryLead } = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  const a = await seedPerson("ugc-a", `linkedin.com/in/${slugPrefix}ugc-a`);
  const ugc = `https://www.linkedin.com/posts/ugcPost-7000${run.replace(/\D/g, "1")}-AbCd`;
  const leads = await leadsFrom(a, `${slugPrefix}ugc-a`, [{ postUrl: ugc }]);
  assert.equal(leads[0]!.authorSlug, null);
  assert.equal(await recordDiscoveryLeads(a, leads), 1);
  assert.equal(await recordDiscoveryLeads(a, []), 0);
  const [row] = await db.select().from(hiringDiscoveryLead).where(eq(hiringDiscoveryLead.postUrl, leads[0]!.postUrl));
  assert.deepEqual([row!.authorSlug, row!.authorship], [null, "unknown"]);
  await db.delete(hiringDiscoveryLead).where(eq(hiringDiscoveryLead.postUrl, leads[0]!.postUrl));
});

test("deleting the person who surfaced a lead keeps the lead (the lead is about the author)", async () => {
  const { recordDiscoveryLeads } = await import("@/lib/hiring/postPollDb");
  const { db } = await import("@/db");
  const { person } = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  const a = await seedPerson("fk-a", `linkedin.com/in/${slugPrefix}fk-a`);
  const author = `${slugPrefix}fk-author`;
  await recordDiscoveryLeads(a, await leadsFrom(a, `${slugPrefix}fk-a`, [{ postUrl: url(author, 4) }]));
  await db.delete(person).where(eq(person.id, a));
  const [row] = await rowsFor(author);
  assert.equal(row!.foundViaPersonId, null);
});

test("selectLeadAuthors: one row per author, newest first, counting only NEW posts, flagging authors already in the CRM", async () => {
  const { recordDiscoveryLeads, selectLeadAuthors } = await import("@/lib/hiring/postPollDb");
  const { db } = await import("@/db");
  const { hiringDiscoveryLead } = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  const f = await seedPerson("read-f", `linkedin.com/in/${slugPrefix}read-f`);
  const fk = `${slugPrefix}read-f`;
  const oldAuthor = `${slugPrefix}read-old`;
  const busy = `${slugPrefix}read-busy`;
  const known = `${slugPrefix}read-known`;
  const gone = `${slugPrefix}read-gone`;
  const knownId = await seedPerson("known", `linkedin.com/in/${known}`);
  await recordDiscoveryLeads(f, await leadsFrom(f, fk, [{ postUrl: url(oldAuthor, 1) }, { postUrl: url(busy, 1), reason: "older busy" }, { postUrl: url(busy, 2), reason: "newest busy" }, { postUrl: url(busy, 3) }, { postUrl: url(known, 1) }, { postUrl: url(gone, 1) }]));
  // Spread created_at deterministically: busy newest, then known, then old.
  const stamp = async (slug: string, n: number, minutesAgo: number) =>
    db.execute((await import("drizzle-orm")).sql`update hiring_discovery_lead set created_at = now() - make_interval(mins => ${minutesAgo}) where post_url = ${url(slug, n)}`);
  await stamp(oldAuthor, 1, 500);
  await stamp(busy, 1, 40);
  await stamp(busy, 2, 5);
  await stamp(busy, 3, 30);
  await stamp(known, 1, 100);
  await stamp(gone, 1, 200);
  await db.update(hiringDiscoveryLead).set({ status: "dismissed" }).where(eq(hiringDiscoveryLead.postUrl, url(busy, 3)));
  await db.update(hiringDiscoveryLead).set({ status: "dismissed" }).where(eq(hiringDiscoveryLead.authorSlug, gone));

  const mine = (await selectLeadAuthors(200)).filter((r) => r.authorSlug.startsWith(slugPrefix + "read-"));
  assert.deepEqual(mine.map((r) => r.authorSlug), [busy, known, oldAuthor], "newest first; a fully dismissed author is gone");
  const b = mine[0]!;
  assert.equal(b.newPosts, 2, "the dismissed post is not counted");
  assert.equal(b.latestReason, "newest busy");
  assert.equal(b.latestPostUrl, url(busy, 2));
  assert.ok(b.newestAt instanceof Date && typeof b.newPosts === "number");
  assert.equal(b.crmPersonId, null);
  assert.equal(mine[1]!.crmPersonId, knownId);
  assert.equal(mine[2]!.crmPersonId, null);

  const notInCrm = (await selectLeadAuthors(200, { excludeInCrm: true })).filter((r) => r.authorSlug.startsWith(slugPrefix + "read-"));
  assert.deepEqual(notInCrm.map((r) => r.authorSlug), [busy, oldAuthor]);
});

test("selectLeadAuthors: the limit bounds the result after ordering, and a null-author lead never appears", async () => {
  const { recordDiscoveryLeads, selectLeadAuthors } = await import("@/lib/hiring/postPollDb");
  const { db } = await import("@/db");
  const { sql } = await import("drizzle-orm");
  const f = await seedPerson("lim-f", `linkedin.com/in/${slugPrefix}lim-f`);
  const slugs = [1, 2, 3].map((n) => `${slugPrefix}lim-${n}`);
  await recordDiscoveryLeads(f, await leadsFrom(f, `${slugPrefix}lim-f`, slugs.map((s) => ({ postUrl: url(s, 1) }))));
  for (const [i, s] of slugs.entries()) await db.execute(sql`update hiring_discovery_lead set created_at = now() + make_interval(secs => ${i + 1000}) where post_url = ${url(s, 1)}`);
  // An unattributable lead stamped NEWEST of all: it must not take a slot, appear, or crash the grouping.
  const ugc = (await leadsFrom(f, `${slugPrefix}lim-f`, [{ postUrl: `https://www.linkedin.com/posts/ugcPost-9${run.replace(/\D/g, "2")}-AbCd` }]))[0]!;
  assert.equal(ugc.authorSlug, null);
  await recordDiscoveryLeads(f, [ugc]);
  await db.execute(sql`update hiring_discovery_lead set created_at = now() + make_interval(secs => 9000) where post_url = ${ugc.postUrl}`);
  try {
    // A limit of 2 returns exactly the two newest ATTRIBUTABLE authors, in order.
    assert.deepEqual((await selectLeadAuthors(2)).map((r) => r.authorSlug), [slugs[2], slugs[1]]);
  } finally {
    await db.execute(sql`delete from hiring_discovery_lead where post_url = ${ugc.postUrl}`);
  }
});

test("selectLeadAuthors: an author with an accented or percent-encoded slug who is already in the CRM is reported IN the CRM", async () => {
  const { recordDiscoveryLeads, selectLeadAuthors } = await import("@/lib/hiring/postPollDb");
  const { normalizeProfileKey } = await import("@/lib/csv");
  const f = await seedPerson("enc-f", `linkedin.com/in/${slugPrefix}enc-f`);
  // [slug as the post URL writes it, slug as the author's own profile URL writes it]
  const shapes = [
    { post: `${slugPrefix}enc-josé-garcía`, profile: `${slugPrefix}enc-josé-garcía` }, // raw accents in both
    { post: `${slugPrefix}enc-mu%C3%B1oz`, profile: `${slugPrefix}enc-mu%c3%b1oz` }, // encoded, mixed case hex
    { post: `${slugPrefix}enc-a%26b`, profile: `${slugPrefix}enc-a%26b` }, // an encoded reserved character
    { post: `${slugPrefix}enc-plain`, profile: `${slugPrefix}enc-plain` },
  ];
  const expected = new Map<string, string>();
  for (const [i, s] of shapes.entries()) {
    // person.profile_key is produced by the real normaliser from the profile URL, exactly as the importers do.
    const key = normalizeProfileKey(`https://www.linkedin.com/in/${s.profile}`)!;
    expected.set(key, await seedPerson(`enc-${i}`, key));
  }
  const leads = await leadsFrom(f, `${slugPrefix}enc-f`, shapes.map((s, i) => ({ postUrl: url(s.post, i + 1) })));
  await recordDiscoveryLeads(f, leads);

  const got = (await selectLeadAuthors(200)).filter((r) => r.authorSlug.startsWith(`${slugPrefix}enc-`));
  assert.equal(got.length, shapes.length, "one author per shape (the encoded and raw forms of one person would collapse; these are four people)");
  const inCrm = got.map((r) => r.crmPersonId).sort();
  assert.deepEqual(inCrm, [...expected.values()].sort(), "every author is matched to the person seeded for them");
  assert.deepEqual((await selectLeadAuthors(200, { excludeInCrm: true })).filter((r) => r.authorSlug.startsWith(`${slugPrefix}enc-`)), []);
});

test("selectLeadAuthors: excludeInCrm is applied BEFORE the limit, so in-CRM authors cannot fill the page", async () => {
  const { recordDiscoveryLeads, selectLeadAuthors } = await import("@/lib/hiring/postPollDb");
  const { normalizeProfileKey } = await import("@/lib/csv");
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@/db");
  const f = await seedPerson("ord-f", `linkedin.com/in/${slugPrefix}ord-f`);
  // Three authors ALREADY in the CRM, stamped newer than the one actionable author. If the exclusion ran after the
  // limit, a limit of 2 would take two of these, then drop them, and answer with an empty queue while a real lead waits.
  const inCrm = [1, 2, 3].map((n) => `${slugPrefix}ord-in-${n}`);
  const open = `${slugPrefix}ord-open`;
  for (const s of inCrm) await seedPerson(`ord-${s}`, normalizeProfileKey(`https://www.linkedin.com/in/${s}`)!);
  const all = [...inCrm, open];
  await recordDiscoveryLeads(f, await leadsFrom(f, `${slugPrefix}ord-f`, all.map((s, i) => ({ postUrl: url(s, i + 1) }))));
  // Newest first: the three in-CRM authors sit above the actionable one, and all four above every other test's rows.
  for (const [i, s] of all.entries()) await db.execute(sql`update hiring_discovery_lead set created_at = now() + make_interval(secs => ${20_000 + (all.length - i)}) where post_url = ${url(s, i + 1)}`);
  try {
    assert.deepEqual((await selectLeadAuthors(2)).map((r) => r.authorSlug), [inCrm[0], inCrm[1]], "unfiltered, the in-CRM authors are the two newest");
    // Not the ONLY row: older actionable authors from other tests follow it. What matters is that it is REACHED and ranks
    // first. Under the bug (exclusion after the limit) the page holds the two in-CRM authors, both get dropped, and this is
    // empty.
    assert.equal((await selectLeadAuthors(2, { excludeInCrm: true }))[0]?.authorSlug, open, "excluding them reaches the actionable author behind them");
  } finally {
    for (const [i, s] of all.entries()) await db.execute(sql`delete from hiring_discovery_lead where post_url = ${url(s, i + 1)}`);
  }
});
