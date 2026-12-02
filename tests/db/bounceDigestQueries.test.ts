/**
 * DB-backed tests for the bounce reads behind the 08:30 digest: a BD is told only about bounces their own mailbox saw, the
 * 7-day floor and merged-away contacts are respected, and the last SENT digest (not a failed or pending one) sets the window.
 * Opt-in and fail-closed: `npm run test:db`, DATABASE_URL naming a `*_e2e` database on loopback.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { assertScratchDatabaseUrl } from "../launch-readiness/scratchDbGuard";

assertScratchDatabaseUrl(process.env.DATABASE_URL);

const run = randomUUID().slice(0, 8);
const bdIds: string[] = [];
const personIds: string[] = [];

after(async () => {
  const { db } = await import("@/db");
  const { bd, person } = await import("@/db/schema");
  const { inArray } = await import("drizzle-orm");
  if (personIds.length) await db.delete(person).where(inArray(person.id, personIds));
  if (bdIds.length) await db.delete(bd).where(inArray(bd.id, bdIds));
});

async function seedBd(tag: string) {
  const { db } = await import("@/db");
  const { bd } = await import("@/db/schema");
  const [b] = await db.insert(bd).values({ name: `ZZ Digest ${run} ${tag}`, email: `zz-bd-${run}-${tag}@example.test` }).returning();
  bdIds.push(b!.id);
  return b!.id;
}

async function seedPerson(tag: string, over: { mergedIntoId?: string } = {}) {
  const { db } = await import("@/db");
  const { person } = await import("@/db/schema");
  const address = `zz-bd-${run}-${tag}@example.test`;
  const [p] = await db.insert(person).values({ firstName: "Lucia", lastName: tag, email: address, emailNormalized: address, ...over }).returning();
  personIds.push(p!.id);
  return { id: p!.id, address };
}

async function bounce(bdId: string, p: { id: string; address: string }, createdAt: Date) {
  const { db } = await import("@/db");
  const { activity } = await import("@/db/schema");
  const { buildBounceMetadata } = await import("@/lib/gmail/bouncePlan");
  const meta = buildBounceMetadata(
    { dsnGmailMessageId: `dsn-${run}-${p.id}`, address: p.address, severity: "hard", statusCode: "5.1.1", reasonKey: "mailbox_not_found", diagnostic: null, originalSubject: "s", occurredAt: createdAt },
    { sequenceNames: ["Outreach"], scheduledCancelled: 1, discarded: 1 },
  );
  await db.insert(activity).values({ personId: p.id, type: "email_bounced", actorBdId: bdId, metadata: meta, createdAt });
}

test("each BD's rows are only the bounces their own mailbox saw; rows before `since` and merged-away contacts are out", async () => {
  const { getRecentBounceRowsForAllBds } = await import("@/lib/tasks/digestQueries");
  const now = new Date();
  const ana = await seedBd("ana");
  const luis = await seedBd("luis");
  const mine = await seedPerson("mine");
  const his = await seedPerson("his");
  const stale = await seedPerson("stale");
  const merged = await seedPerson("merged", { mergedIntoId: mine.id });
  await bounce(ana, mine, new Date(now.getTime() - 3_600_000));
  await bounce(luis, his, new Date(now.getTime() - 3_600_000));
  await bounce(ana, stale, new Date(now.getTime() - 8 * 86_400_000));
  await bounce(ana, merged, new Date(now.getTime() - 3_600_000));

  // The lower bound is the CALLER's (earliestBounceWindowStart, applied in the route), not the query's own constant.
  const since = new Date(now.getTime() - 7 * 86_400_000);
  const rows = (await getRecentBounceRowsForAllBds(since)).filter((r) => bdIds.includes(r.bdId));
  const ids = (bdId: string) => rows.filter((r) => r.bdId === bdId).map((r) => r.personId);
  assert.deepEqual(ids(ana), [mine.id]);
  assert.deepEqual(ids(luis), [his.id]);
  assert.ok(rows[0]!.createdAt instanceof Date);
  assert.equal(rows.find((r) => r.personId === mine.id)!.metadata!.severity, "hard");
});

/**
 * Rows come back newest-first ACROSS BDs, which is what makes the row cap safe.
 *
 * The ordering used to be `asc(bd.id), desc(created_at)`: grouped per BD, so reaching the cap amputated whichever BDs
 * sorted last by id — one mass bounce could cost a BD their entire digest with nothing logged. A global `created_at desc`
 * makes the cap drop the oldest rows instead.
 *
 * The assertion is on the ORDER, not on which rows survive a small limit, and deliberately so: the cap applies to the
 * whole table, so a test that reads with `limit 2` would have its two slots taken by any other seeded row and fail for
 * reasons that have nothing to do with this query. The lower-id BD is given the OLDEST bounce on purpose — that is the
 * arrangement the old ordering returns out of sequence, and uuids are random, so it is resolved here instead of hoped for.
 */
test("rows come back newest-first across BDs, not grouped by bd id", async () => {
  const { getRecentBounceRowsForAllBds } = await import("@/lib/tasks/digestQueries");
  const now = new Date();
  const [lowerId, higherId] = [await seedBd("ord-a"), await seedBd("ord-b")].sort();
  const oldest = await seedPerson("ord-oldest");
  const middle = await seedPerson("ord-middle");
  const newest = await seedPerson("ord-newest");
  await bounce(lowerId!, oldest, new Date(now.getTime() - 5 * 3_600_000));
  await bounce(higherId!, middle, new Date(now.getTime() - 3 * 3_600_000));
  await bounce(higherId!, newest, new Date(now.getTime() - 3_600_000));

  const since = new Date(now.getTime() - 7 * 86_400_000);
  const mine = (await getRecentBounceRowsForAllBds(since)).filter((r) => [lowerId, higherId].includes(r.bdId));
  assert.deepEqual(mine.map((r) => r.personId), [newest.id, middle.id, oldest.id]);
  for (let i = 1; i < mine.length; i++) {
    assert.ok(mine[i - 1]!.createdAt.getTime() >= mine[i]!.createdAt.getTime(), "strictly newest-first");
  }
});

test("the last SENT digest sets the window: failed and pending rows are ignored, and a BD with none is absent", async () => {
  const { getLastSentDigestAtByBd } = await import("@/lib/tasks/digestQueries");
  const { db } = await import("@/db");
  const { taskDigestSend } = await import("@/db/schema");
  const ana = await seedBd("sent");
  const none = await seedBd("none");
  const older = new Date("2026-11-10T11:30:00Z");
  const newer = new Date("2026-11-12T11:30:00Z");
  await db.insert(taskDigestSend).values([
    { bdId: ana, sendDate: "2026-11-10", status: "sent", sentAt: older },
    { bdId: ana, sendDate: "2026-11-12", status: "sent", sentAt: newer },
    { bdId: ana, sendDate: "2026-11-13", status: "failed" },
    { bdId: ana, sendDate: "2026-11-14", status: "pending" },
  ]);
  const byBd = await getLastSentDigestAtByBd();
  assert.ok(byBd.get(ana) instanceof Date);
  assert.equal(byBd.get(ana)!.getTime(), newer.getTime());
  assert.equal(byBd.has(none), false);
});
