/**
 * "Respondió" in Seguimientos must mean a DATED reply this CRM recorded, not an
 * imported LinkedIn conversation.
 *
 * THE BUG, reported by the owner 2026-12-01: a contact whose last LinkedIn
 * message was 2024-03-26, and whose two emails (2026-10-06, 2026-11-16) went
 * unanswered, was shown as having replied. `person.status` is a cache and
 * `deriveStatus` promotes a person to `replied` as soon as any
 * `person_bd_connection` has `received_count > 0` — undated, and from another
 * channel. `follow_up_queue_item.due_status` captures that cache at selection
 * time, and the queue both labelled and RANKED on it: `(fuq_status = 'replied')
 * desc` put those contacts above everyone else.
 *
 * Measured against production the same day: of 3,096 people at `replied`, 2,889
 * had no reply activity at all and 2,854 of those were explained by a LinkedIn
 * connection, the oldest exchange dated 2015. In the live queue it was 874 of
 * 2,113 rows claiming a reply with nothing inbound ever recorded, against 172
 * real ones — so the priority rule was inverted for 41% of the queue.
 *
 * The fix is split, because the two halves have different lifetimes:
 *  - the LABEL is read-time (`repliedToUs` in queueQueries.ts), so rows already
 *    materialised stop lying immediately;
 *  - the RANK is selection-time (`fuqOrderBy` in candidateQuery.ts), so it
 *    applies to new builds and existing `position` values heal on the next one.
 * Both tested here.
 *
 * Opt-in and fail-closed like tests/db/followUpExpiry.test.ts, whose harness
 * this copies: `npm run test:db`, DATABASE_URL a local `_e2e` database, each
 * test in one transaction rolled back by a sentinel throw.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { assertScratchDatabaseUrl } from "../launch-readiness/scratchDbGuard";

assertScratchDatabaseUrl(process.env.DATABASE_URL);

after(async () => {
  const { db } = await import("@/db");
  await db.$client.end();
});

const ROLLBACK = new Error("rollback");
type Tx = Parameters<Parameters<typeof import("@/db").db.transaction>[0]>[0];

async function inRolledBackTransaction(body: (tx: Tx) => Promise<void>): Promise<void> {
  const { db } = await import("@/db");
  try {
    await db.transaction(async (tx) => {
      await body(tx);
      throw ROLLBACK;
    });
  } catch (err) {
    if (err !== ROLLBACK) throw err;
  }
}

const NOW = new Date();
const HOUR = 3600 * 1000;
const ago = (days: number) => new Date(NOW.getTime() - days * 24 * HOUR - HOUR);

async function today() {
  const { argentinaCalendarDate } = await import("@/lib/tasks/argentinaDate");
  return argentinaCalendarDate(NOW);
}

async function seedBd(tx: Tx) {
  const { bd } = await import("@/db/schema");
  const tag = Math.random().toString(36).slice(2);
  const [me] = await tx.insert(bd).values({ email: `zz-re-${tag}@example.test`, name: "ZZ Replied" }).returning();
  return me!.id;
}

/**
 * A contact at `replied` whose ONLY reply evidence is a LinkedIn connection —
 * the shape that caused the report. The unanswered `email_sent` is what puts it
 * in the queue and is deliberately the newest touch, exactly as in production:
 * the contact belongs in the queue, it is the label and the rank that were wrong.
 */
async function seedLinkedInOnly(tx: Tx, bdId: string, label: string, emailDaysAgo: number) {
  const { activity, person, personBdConnection } = await import("@/db/schema");
  const [p] = await tx
    .insert(person)
    .values({ firstName: label, lastName: "LinkedInOnly", ownerBdId: bdId, status: "replied" })
    .returning();
  await tx.insert(personBdConnection).values({
    personId: p!.id,
    bdId,
    messageCount: 5,
    sentCount: 3,
    receivedCount: 2,
    firstMessageAt: ago(620),
    lastMessageAt: ago(615),
    reciprocal: true,
    initiatedByMe: true,
  });
  await tx.insert(activity).values({
    personId: p!.id,
    actorBdId: bdId,
    type: "email_sent",
    metadata: { occurredAt: ago(emailDaysAgo).toISOString() },
    createdAt: ago(emailDaysAgo),
  });
  return p!.id;
}

/** A contact who really replied, through a channel the CRM recorded. */
async function seedRealReply(tx: Tx, bdId: string, label: string, daysAgo: number) {
  const { activity, person } = await import("@/db/schema");
  const [p] = await tx
    .insert(person)
    .values({ firstName: label, lastName: "RealReply", ownerBdId: bdId, status: "replied" })
    .returning();
  await tx.insert(activity).values({
    personId: p!.id,
    actorBdId: bdId,
    type: "reply_received",
    metadata: { occurredAt: ago(daysAgo).toISOString() },
    createdAt: ago(daysAgo),
  });
  return p!.id;
}

async function materialize(tx: Tx, bdId: string, queueDate: string) {
  const { materializeQueueInTx } = await import("@/lib/followUp/queueQueries");
  await materializeQueueInTx(tx as never, bdId, queueDate);
}

async function read(tx: Tx, bdId: string, queueDate: string) {
  const { readQueueRows } = await import("@/lib/followUp/queueQueries");
  return readQueueRows(bdId, queueDate, NOW, tx as never);
}

test("a LinkedIn-only contact is in the queue but does NOT read as having replied", async () => {
  await inRolledBackTransaction(async (tx) => {
    const bdId = await seedBd(tx);
    const d0 = await today();
    const personId = await seedLinkedInOnly(tx, bdId, "li", 15);

    await materialize(tx, bdId, d0);
    const rows = await read(tx, bdId, d0);
    const row = rows.find((r) => r.personId === personId);

    assert.ok(row, "the unanswered email still puts the contact in the queue");
    // The cache said `replied`, so the captured column does too — that column is
    // an honest record of the cache and is deliberately NOT re-semanticised.
    assert.equal(row.dueStatus, "replied");
    // ...but there is no dated reply, which is what the page now renders on.
    assert.equal(row.repliedToUs, false, "a LinkedIn received_count is not a reply this CRM recorded");
  });
});

test("a contact who really replied reads as having replied", async () => {
  await inRolledBackTransaction(async (tx) => {
    const bdId = await seedBd(tx);
    const d0 = await today();
    const personId = await seedRealReply(tx, bdId, "real", 15);

    await materialize(tx, bdId, d0);
    const row = (await read(tx, bdId, d0)).find((r) => r.personId === personId);

    assert.ok(row);
    assert.equal(row.dueStatus, "replied");
    assert.equal(row.repliedToUs, true);
  });
});

test("a BD's manual move to Respondió counts as a dated reply", async () => {
  await inRolledBackTransaction(async (tx) => {
    const { activity, person } = await import("@/db/schema");
    const bdId = await seedBd(tx);
    const d0 = await today();
    // The only way a BD can now record a reply that happened off-channel — a
    // LinkedIn message, a call someone else took — is to move the stage by hand.
    // `rateReplyActivitySql` counts `status_change` with metadata.status
    // 'replied'/'meeting', so the click flips the label AND the rank together.
    // replyRateEvidence.ts warns this is self-satisfying for a RATIO; this screen
    // has no denominator, so there is nothing to inflate.
    const [p] = await tx
      .insert(person)
      .values({ firstName: "manual", lastName: "Moved", ownerBdId: bdId, status: "replied" })
      .returning();
    await tx.insert(activity).values({
      personId: p!.id,
      actorBdId: bdId,
      type: "email_sent",
      metadata: { occurredAt: ago(20).toISOString() },
      createdAt: ago(20),
    });
    await tx.insert(activity).values({
      personId: p!.id,
      actorBdId: bdId,
      type: "status_change",
      metadata: { status: "replied", occurredAt: ago(10).toISOString() },
      createdAt: ago(10),
    });

    await materialize(tx, bdId, d0);
    const row = (await read(tx, bdId, d0)).find((r) => r.personId === p!.id);
    assert.ok(row);
    assert.equal(row.repliedToUs, true, "a hand-recorded reply is dated evidence");
  });
});

test("an auto-reply is NOT a reply", async () => {
  await inRolledBackTransaction(async (tx) => {
    const { activity, person } = await import("@/db/schema");
    const bdId = await seedBd(tx);
    const d0 = await today();
    // `auto_reply_received` is its own activity type and is outside
    // RATE_EVENT_ACTIVITY_TYPES, so an out-of-office can never read as a reply.
    // Pinned here because it is the one inbound type a BD would most resent
    // being ranked first on.
    const [p] = await tx
      .insert(person)
      .values({ firstName: "ooo", lastName: "AutoReply", ownerBdId: bdId, status: "replied" })
      .returning();
    await tx.insert(activity).values({
      personId: p!.id,
      actorBdId: bdId,
      type: "email_sent",
      metadata: { occurredAt: ago(20).toISOString() },
      createdAt: ago(20),
    });
    await tx.insert(activity).values({
      personId: p!.id,
      actorBdId: bdId,
      type: "auto_reply_received",
      metadata: { occurredAt: ago(19).toISOString() },
      createdAt: ago(19),
    });

    await materialize(tx, bdId, d0);
    const row = (await read(tx, bdId, d0)).find((r) => r.personId === p!.id);
    assert.ok(row);
    assert.equal(row.repliedToUs, false, "an out-of-office is not an answer");
  });
});

test("a real reply outranks a LinkedIn-only contact with a more recent touch", async () => {
  await inRolledBackTransaction(async (tx) => {
    const bdId = await seedBd(tx);
    const d0 = await today();
    // The LinkedIn-only contact's touch is NEWER (7 days vs 30), so under the old
    // rule it won twice over: `replied` first, then most-recent-touch first. Only
    // the dated-evidence rank can put the real reply above it.
    const linkedIn = await seedLinkedInOnly(tx, bdId, "li", 7);
    const real = await seedRealReply(tx, bdId, "real", 30);

    await materialize(tx, bdId, d0);
    const rows = await read(tx, bdId, d0);
    const posOf = (id: string) => rows.find((r) => r.personId === id)?.position;

    assert.ok(posOf(real) !== undefined && posOf(linkedIn) !== undefined, "both are in the queue");
    assert.ok(
      posOf(real)! < posOf(linkedIn)!,
      `the real reply must rank first: real=${posOf(real)} linkedIn=${posOf(linkedIn)}`,
    );
  });
});
