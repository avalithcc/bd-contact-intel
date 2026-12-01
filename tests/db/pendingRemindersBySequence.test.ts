/**
 * The Seguimientos "Recordatorios de secuencia" section, at the level its unit
 * tests cannot reach.
 *
 * WHY THIS FILE EXISTS. `tests/unit/pendingRemindersQuery.test.ts` pins the
 * query's TEXT — the `order by` clause and the shared predicate as strings. It
 * cannot prove what that text DOES. The two invariants the section's whole
 * value rests on are pure SQL semantics:
 *
 *   1. A sequence with nothing pending must NOT appear. If it did, the owner
 *      would be sent to a screen with no work on it, and the section would stop
 *      meaning anything the day it listed everything.
 *   2. The order is most-overdue-FIRST, not most-pending-first. Measured in
 *      production 2026-12-01, those disagree: a sequence with 6 reminders
 *      waiting 8 days sorts above one with 13 waiting 4 days. Sorting by size
 *      would bury the oldest, which is exactly the burial this section exists
 *      to undo.
 *
 * Both live in the `join`, the `where` and the `order by` of
 * `buildPendingRemindersQuery`, so only a database executes them.
 *
 * Opt-in and fail-closed like tests/db/followUpOwnThread.test.ts, whose harness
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

const HOUR = 3600 * 1000;
const daysAgo = (n: number) => new Date(Date.now() - n * 24 * HOUR - HOUR);

async function seedBd(tx: Tx) {
  const { bd, emailAccount } = await import("@/db/schema");
  const salt = Math.random().toString(36).slice(2);
  const [me] = await tx.insert(bd).values({ email: `zz-rem-${salt}@example.test`, name: "ZZ Reminders" }).returning();
  const [acct] = await tx
    .insert(emailAccount)
    .values({ bdId: me!.id, emailAddress: `zz-rem-${salt}@example.test` })
    .returning();
  return { bdId: me!.id, emailAccountId: acct!.id };
}

async function seedSequence(tx: Tx, owner: { bdId: string; emailAccountId: string }, name: string) {
  const { sequence } = await import("@/db/schema");
  const { DEFAULT_SCHEDULE } = await import("@/lib/sequences/schedule");
  const [s] = await tx
    .insert(sequence)
    .values({ name, ownerBdId: owner.bdId, emailAccountId: owner.emailAccountId, schedule: DEFAULT_SCHEDULE })
    .returning();
  return s!.id;
}

/** One member of `sequence`, in `state`, with an optional step-2 reminder draft. */
async function seedMember(
  tx: Tx,
  bdId: string,
  sequenceId: string,
  opts: { state: string; overdueDays?: number; draft?: "none" | "unapproved" | "approved" },
) {
  const { person, sequenceMember, sequenceDraft } = await import("@/db/schema");
  const [p] = await tx.insert(person).values({ firstName: "ZZ", lastName: "Member", ownerBdId: bdId }).returning();
  const [m] = await tx
    .insert(sequenceMember)
    .values({
      sequenceId,
      personId: p!.id,
      state: opts.state,
      sentAt: daysAgo(20),
      reminderDueAt: opts.overdueDays === undefined ? null : daysAgo(opts.overdueDays),
    })
    .returning();
  const draft = opts.draft ?? "none";
  if (draft !== "none") {
    await tx.insert(sequenceDraft).values({
      sequenceMemberId: m!.id,
      step: 2,
      subject: "ZZ",
      body: "ZZ",
      approvedAt: draft === "approved" ? daysAgo(1) : null,
    });
  }
  return m!.id;
}

async function read(tx: Tx, bdId: string) {
  const { buildPendingRemindersQuery, toPendingReminderRows } = await import("@/lib/sequences/pendingRemindersQuery");
  const raw = (await tx.execute(buildPendingRemindersQuery(bdId))) as unknown as Record<string, unknown>[];
  return toPendingReminderRows([...raw]);
}

test("a sequence with nothing pending never appears", async () => {
  await inRolledBackTransaction(async (tx) => {
    const owner = await seedBd(tx);
    const pending = await seedSequence(tx, owner, "ZZ has work");
    const settled = await seedSequence(tx, owner, "ZZ all approved");
    const done = await seedSequence(tx, owner, "ZZ already replied");
    const empty = await seedSequence(tx, owner, "ZZ no members");

    await seedMember(tx, owner.bdId, pending, { state: "sent", overdueDays: 3, draft: "none" });
    // Every reason a sequence can have no pending reminder, one per sequence.
    await seedMember(tx, owner.bdId, settled, { state: "sent", overdueDays: 3, draft: "approved" });
    await seedMember(tx, owner.bdId, done, { state: "no_reply", overdueDays: 9, draft: "none" });

    const rows = await read(tx, owner.bdId);
    assert.deepEqual(
      rows.map((r) => r.name),
      ["ZZ has work"],
      "only the sequence with an unapproved reminder on a sent member may appear",
    );
    assert.equal(rows.find((r) => r.name === "ZZ no members"), undefined);
    assert.equal(rows.find((r) => r.name === "ZZ all approved"), undefined);
    assert.equal(rows.find((r) => r.name === "ZZ already replied"), undefined);
    void empty;
  });
});

test("the order is most-overdue-first, even when a bigger sequence is newer", async () => {
  await inRolledBackTransaction(async (tx) => {
    const owner = await seedBd(tx);
    // Production's exact shape on 2026-12-01: the SMALLER sequence has waited
    // longer. Sorted by size, the 8-day-old one would sit last.
    const older = await seedSequence(tx, owner, "ZZ older smaller");
    const bigger = await seedSequence(tx, owner, "ZZ newer bigger");

    await seedMember(tx, owner.bdId, older, { state: "sent", overdueDays: 8, draft: "unapproved" });
    await seedMember(tx, owner.bdId, older, { state: "sent", overdueDays: 8, draft: "none" });
    for (let i = 0; i < 5; i++) {
      await seedMember(tx, owner.bdId, bigger, { state: "sent", overdueDays: 4, draft: "none" });
    }

    const rows = await read(tx, owner.bdId);
    assert.deepEqual(
      rows.map((r) => r.name),
      ["ZZ older smaller", "ZZ newer bigger"],
    );
    assert.equal(rows[0]!.pending, 2);
    assert.equal(rows[0]!.oldestOverdueDays, 8);
    assert.equal(rows[1]!.pending, 5);
    assert.equal(rows[1]!.oldestOverdueDays, 4);
  });
});

test("written, not-written and overdue split the pending total without overlap", async () => {
  await inRolledBackTransaction(async (tx) => {
    const owner = await seedBd(tx);
    const s = await seedSequence(tx, owner, "ZZ mixed");
    await seedMember(tx, owner.bdId, s, { state: "sent", overdueDays: 5, draft: "unapproved" });
    await seedMember(tx, owner.bdId, s, { state: "sent", overdueDays: 2, draft: "none" });
    // Not due yet: still pending (the owner chose due-ness is not part of it), but not overdue.
    await seedMember(tx, owner.bdId, s, { state: "sent", overdueDays: -5, draft: "none" });

    const [row] = await read(tx, owner.bdId);
    assert.ok(row);
    assert.equal(row.pending, 3);
    assert.equal(row.written + row.notWritten, row.pending, "every pending reminder is written or not, never both");
    assert.equal(row.written, 1);
    assert.equal(row.overdue, 2, "the one not yet due is pending but not overdue");
    assert.equal(row.oldestOverdueDays, 5);
  });
});

test("another BD's sequence is never in my section", async () => {
  await inRolledBackTransaction(async (tx) => {
    const mine = await seedBd(tx);
    const other = await seedBd(tx);
    const theirs = await seedSequence(tx, other, "ZZ not mine");
    await seedMember(tx, other.bdId, theirs, { state: "sent", overdueDays: 30, draft: "none" });

    assert.deepEqual(await read(tx, mine.bdId), []);
    assert.equal((await read(tx, other.bdId)).length, 1);
  });
});
