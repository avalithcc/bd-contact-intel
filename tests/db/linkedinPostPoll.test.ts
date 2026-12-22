/**
 * The LinkedIn post poll's data layer against a scratch database: the idempotent signal writer, the stalest-first selector and the
 * poll cursor. Opt-in and fail-closed: `npm run test:db`, DATABASE_URL must name a local `_e2e` database that has drizzle/0078 applied.
 * Every row is created under a per-run token and removed afterwards.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { assertScratchDatabaseUrl } from "../launch-readiness/scratchDbGuard";

assertScratchDatabaseUrl(process.env.DATABASE_URL);

const run = randomUUID().slice(0, 8);
const personIds: string[] = [];

async function seedPerson(name: string, o: { roleGroup?: string | null; profileKey?: string | null; merged?: boolean } = {}): Promise<string> {
  const { db } = await import("@/db");
  const { person } = await import("@/db/schema");
  const profileKey = o.profileKey === undefined ? `linkedin.com/in/zz-${run}-${name}` : o.profileKey;
  const [p] = await db
    .insert(person)
    .values({ firstName: name, lastName: run, profileKey, roleGroup: o.roleGroup === undefined ? "c_level_tech" : o.roleGroup })
    .returning();
  personIds.push(p!.id);
  if (o.merged) {
    const { eq } = await import("drizzle-orm");
    await db.update(person).set({ mergedIntoId: personIds[0]! }).where(eq(person.id, p!.id));
  }
  return p!.id;
}

after(async () => {
  const { db } = await import("@/db");
  const { person } = await import("@/db/schema");
  const { inArray } = await import("drizzle-orm");
  // Signals and poll rows cascade from the person.
  if (personIds.length) await db.delete(person).where(inArray(person.id, personIds));
});

const url = (slug: string, n: number) => `https://www.linkedin.com/posts/${slug}_hiring-post-${n}-activity-${n}-abcd`;

async function signalsOf(personId: string) {
  const { db } = await import("@/db");
  const { signal } = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  return db.select().from(signal).where(eq(signal.personId, personId));
}

test("recording the same post twice stores one signal, and a duplicate inside one batch stores one", async () => {
  const { recordPostSignals } = await import("@/lib/hiring/postPollDb");
  const { buildPostSignalRows } = await import("@/lib/hiring/postPoll");
  const id = await seedPerson("idem");
  const slug = `zz-${run}-idem`;
  const post = { postUrl: url(slug, 1), text: "Hiring a Go engineer", reason: "open engineer role" };
  const key = `linkedin.com/in/${slug}`;
  const record = (posts: (typeof post)[]) => recordPostSignals(buildPostSignalRows(id, key, posts).rows);

  assert.equal(await record([post, post]), 1, "a duplicate inside one batch");
  assert.equal(await record([post]), 0, "the same post on a later poll");
  assert.equal(await record([{ ...post, postUrl: `${post.postUrl}?utm_source=share` }]), 0, "the same post with a tracking parameter");
  assert.equal(await record([{ ...post, postUrl: url(slug, 2) }]), 1, "a different post still records");
  const rows = await signalsOf(id);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.source === "linkedin_post" && r.actorBdId === null && r.consumedAt === null && r.companyKey === null));
});

test("a reshare does not claim the key: the real author's own poll still records the same post", async () => {
  const { recordPostSignals } = await import("@/lib/hiring/postPollDb");
  const { buildPostSignalRows } = await import("@/lib/hiring/postPoll");
  const author = await seedPerson("author");
  const resharer = await seedPerson("resharer");
  const authorSlug = `zz-${run}-author`;
  const post = { postUrl: url(authorSlug, 7), text: "We are hiring", reason: "open role" };
  const viaResharer = buildPostSignalRows(resharer, `linkedin.com/in/zz-${run}-resharer`, [post]);
  assert.equal(await recordPostSignals(viaResharer.rows), 0);
  assert.equal(viaResharer.leads.length, 1);
  assert.equal(await recordPostSignals(buildPostSignalRows(author, `linkedin.com/in/${authorSlug}`, [post]).rows), 1);
  assert.equal((await signalsOf(resharer)).length, 0);
  assert.equal((await signalsOf(author)).length, 1);
});

test("the selector takes never-polled first, then the stalest attempt, and reports the total due before the limit", async () => {
  const { selectDuePersons, savePollOutcomes } = await import("@/lib/hiring/postPollDb");
  const never = await seedPerson("sel-never");
  const old = await seedPerson("sel-old");
  const older = await seedPerson("sel-older");
  const recent = await seedPerson("sel-recent");
  const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000);
  await savePollOutcomes([{ personId: old, pendingRunId: null, pollError: null }], at(100));
  await savePollOutcomes([{ personId: older, pendingRunId: null, pollError: "fetch failed" }], at(200));
  await savePollOutcomes([{ personId: recent, pendingRunId: null, pollError: null }], at(1));

  const all = await selectDuePersons(1_000_000, 24);
  const mine = all.rows.map((r) => r.personId).filter((id) => [never, old, older, recent].includes(id));
  assert.deepEqual(mine, [never, older, old], "never polled, then the oldest ATTEMPT (a failed one included), and the recent one is not due");

  const limited = await selectDuePersons(1, 24);
  assert.equal(limited.rows.length, 1);
  assert.equal(limited.total, all.total, "total counts what is due, not what the limit returned");
  assert.equal(limited.rows[0]!.pendingRunId, null);
});

test("the selector keeps only live LinkedIn leadership persons", async () => {
  const { selectDuePersons } = await import("@/lib/hiring/postPollDb");
  const ok = await seedPerson("pred-ok");
  const merged = await seedPerson("pred-merged", { merged: true });
  const noLinkedin = await seedPerson("pred-nokey", { profileKey: null });
  const otherKey = await seedPerson("pred-other", { profileKey: `example.test/${run}/other` });
  const notLeader = await seedPerson("pred-ic", { roleGroup: "engineer" });
  const { rows } = await selectDuePersons(1_000_000, 24);
  const ids = new Set(rows.map((r) => r.personId));
  assert.ok(ids.has(ok));
  for (const excluded of [merged, noLinkedin, otherKey, notLeader]) assert.ok(!ids.has(excluded), "an out-of-population person was selected");
});

test("a person with a pending run is due even when polled a minute ago, and carries the run id", async () => {
  const { selectDuePersons, savePollOutcomes } = await import("@/lib/hiring/postPollDb");
  const id = await seedPerson("pending");
  await savePollOutcomes([{ personId: id, pendingRunId: "run-abc", pollError: null }], new Date(Date.now() - 60_000));
  const row = (await selectDuePersons(1_000_000, 24)).rows.find((r) => r.personId === id);
  assert.equal(row?.pendingRunId, "run-abc");
});

test("saving an outcome replaces the previous one: the attempt moves and the pending run and error clear", async () => {
  const { savePollOutcomes } = await import("@/lib/hiring/postPollDb");
  const { db } = await import("@/db");
  const { personPostPoll } = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  const id = await seedPerson("upsert");
  const first = new Date(Date.now() - 5 * 3_600_000);
  const second = new Date(Date.now() - 3_600_000);
  await savePollOutcomes([{ personId: id, pendingRunId: "run-1", pollError: "deadline" }], first);
  await savePollOutcomes([{ personId: id, pendingRunId: null, pollError: null }], second);
  const rows = await db.select().from(personPostPoll).where(eq(personPostPoll.personId, id));
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.polledAt.getTime(), second.getTime());
  assert.equal(rows[0]!.pendingRunId, null);
  assert.equal(rows[0]!.pollError, null);
});

test("a unique violation on some OTHER signal index is not swallowed by the idempotency clause", async () => {
  const { recordPostSignals } = await import("@/lib/hiring/postPollDb");
  const { db } = await import("@/db");
  const { sql } = await import("drizzle-orm");
  const id = await seedPerson("otherindex");
  const idx = `signal_zz_${run}_other_unique`;
  await db.execute(sql.raw(`create unique index ${idx} on signal ((data->>'zzKey')) where source = 'linkedin_post'`));
  try {
    const row = (n: number) => ({ personId: id, source: "linkedin_post", actorBdId: null, data: { postUrl: url(`zz-${run}-otherindex`, n), zzKey: "same" } });
    assert.equal(await recordPostSignals([row(1)]), 1);
    await assert.rejects(recordPostSignals([row(2)]), /unique|duplicate/i);
  } finally {
    await db.execute(sql.raw(`drop index if exists ${idx}`));
  }
});

test("a person holding a paid pending run comes back inside a small page, ahead of never-polled people", async () => {
  const { selectDuePersons, savePollOutcomes } = await import("@/lib/hiring/postPollDb");
  for (let i = 0; i < 5; i++) await seedPerson(`pend-never-${i}`);
  const paid = await seedPerson("pend-paid");
  await savePollOutcomes([{ personId: paid, pendingRunId: "run-paid", pollError: null }], new Date(Date.now() - 60_000));
  const page = await selectDuePersons(3, 24);
  // Other pending-run rows may share the page (the earlier test leaves one); never-polled people must not be ahead of any of them.
  assert.ok(page.rows.some((r) => r.personId === paid), "the paid pending run fell off the page");
  const firstUnpaid = page.rows.findIndex((r) => r.pendingRunId === null);
  assert.ok(firstUnpaid === -1 || page.rows.slice(firstUnpaid).every((r) => r.pendingRunId === null), "a never-polled person was served ahead of a paid run");
});

test("selectDuePersons rejects a refreshHours that is not a positive integer before it reaches SQL", async () => {
  const { selectDuePersons } = await import("@/lib/hiring/postPollDb");
  for (const bad of [0, -1, 1.5, Number.NaN]) await assert.rejects(selectDuePersons(1, bad), /refreshHours/);
});

test("re-saving the SAME pending run id does not refresh polled_at, so the abandon cutoff counts from the run's creation", async () => {
  const { savePollOutcomes, selectDuePersons } = await import("@/lib/hiring/postPollDb");
  const { abandonStalePending } = await import("@/lib/hiring/postPollRun");
  const id = await seedPerson("sameid");
  const created = new Date(Date.now() - 25 * 3_600_000);
  await savePollOutcomes([{ personId: id, pendingRunId: "run-same", pollError: null }], created);
  // A later retry that could not read the run saves the same id again (as the pending, unjudged and error paths do).
  await savePollOutcomes([{ personId: id, pendingRunId: "run-same", pollError: "unjudged" }], new Date());
  const row = (await selectDuePersons(1_000_000, 24)).rows.find((r) => r.personId === id)!;
  assert.equal(row.polledAt!.getTime(), created.getTime());
  assert.equal(abandonStalePending([row], Date.now())[0]!.pendingRunId, null, "a 25h-old run is abandoned even though it was re-saved");
});

test("a NEW pending run id, or no pending run, stamps the attempt", async () => {
  const { savePollOutcomes } = await import("@/lib/hiring/postPollDb");
  const { db } = await import("@/db");
  const { personPostPoll } = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  const id = await seedPerson("newid");
  const polledAt = async () => (await db.select().from(personPostPoll).where(eq(personPostPoll.personId, id)))[0]!.polledAt.getTime();
  await savePollOutcomes([{ personId: id, pendingRunId: "run-old", pollError: null }], new Date(Date.now() - 25 * 3_600_000));
  const now = new Date();
  await savePollOutcomes([{ personId: id, pendingRunId: "run-new", pollError: null }], now);
  assert.equal(await polledAt(), now.getTime());
  const later = new Date(now.getTime() + 1000);
  await savePollOutcomes([{ personId: id, pendingRunId: null, pollError: null }], later);
  assert.equal(await polledAt(), later.getTime());
});
