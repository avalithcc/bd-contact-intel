/**
 * The Secuencias list row's overdue badge, end to end through the real reader.
 *
 * WHY THIS FILE EXISTS. The overdue numbers travel through four layers that no
 * unit test joins up: SQL column aliases in `readListRows`
 * (`reminder_overdue`, `reminder_overdue_days`), the matching keys on
 * `ListDbRow`, the camelCase fields `groupListRows` maps them to, and the
 * aggregation in `listView`. The unit tests pin the two ENDS — hand-built raw
 * rows into `groupListRows`, and member objects into `listView` — so renaming
 * a SQL alias on one side would make the badge silently vanish while every
 * unit test stayed green. That is the exact failure this codebase keeps
 * producing: a read that quietly returns nothing, with no error anywhere.
 *
 * So this executes the real SQL and the real mapping together, by calling
 * `listSequencesForBd` (what `/sequences` calls) and feeding its output to
 * `listView` (what the row renders from). It also pins what the unit tests
 * cannot: that the overdue count is computed by Postgres against `now()`.
 *
 * Opt-in and fail-closed like tests/db/pendingRemindersBySequence.test.ts,
 * whose harness this copies: `npm run test:db`, DATABASE_URL a local `_e2e`
 * database, each test in one transaction rolled back by a sentinel throw.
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
  const [me] = await tx.insert(bd).values({ email: `zz-lov-${salt}@example.test`, name: "ZZ ListOverdue" }).returning();
  const [acct] = await tx
    .insert(emailAccount)
    .values({ bdId: me!.id, emailAddress: `zz-lov-${salt}@example.test` })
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

async function seedMember(
  tx: Tx,
  bdId: string,
  sequenceId: string,
  opts: { overdueDays: number | null; draft: "none" | "unapproved" | "approved" },
) {
  const { person, sequenceMember, sequenceDraft } = await import("@/db/schema");
  const [p] = await tx.insert(person).values({ firstName: "ZZ", lastName: "LO", ownerBdId: bdId }).returning();
  const [m] = await tx
    .insert(sequenceMember)
    .values({
      sequenceId,
      personId: p!.id,
      state: "sent",
      sentAt: daysAgo(30),
      reminderDueAt: opts.overdueDays === null ? null : daysAgo(opts.overdueDays),
    })
    .returning();
  if (opts.draft !== "none") {
    await tx.insert(sequenceDraft).values({
      sequenceMemberId: m!.id,
      step: 2,
      subject: "ZZ",
      body: "ZZ",
      approvedAt: opts.draft === "approved" ? daysAgo(1) : null,
    });
  }
}

/**
 * The row the list renders: the reader `/sequences` calls, then the view the
 * row renders from. The transaction is passed as the executor, because the
 * module-level `db` is outside it and would not see the seeded rows.
 */
async function readRow(tx: Tx, bdId: string, name: string) {
  const { listSequencesForBd } = await import("@/lib/sequences/pageQueries");
  const { listView } = await import("@/lib/sequences/listView");
  const rows = await listSequencesForBd(bdId, tx as never);
  return listView(rows).rows.find((x) => x.name === name);
}

test("the overdue badge survives the whole path: SQL aliases, mapping, aggregation", async () => {
  await inRolledBackTransaction(async (tx) => {
    const owner = await seedBd(tx);
    const s = await seedSequence(tx, owner, "ZZ overdue mix");
    await seedMember(tx, owner.bdId, s, { overdueDays: 8, draft: "unapproved" });
    await seedMember(tx, owner.bdId, s, { overdueDays: 3, draft: "none" });
    // Pending but NOT overdue: due in the future.
    await seedMember(tx, owner.bdId, s, { overdueDays: -5, draft: "none" });
    // Not pending at all: an approved reminder. Must land in neither number,
    // and its 40 days must not become the "oldest".
    await seedMember(tx, owner.bdId, s, { overdueDays: 40, draft: "approved" });
    // No due date: pending, never overdue.
    await seedMember(tx, owner.bdId, s, { overdueDays: null, draft: "none" });

    const row = await readRow(tx, owner.bdId, "ZZ overdue mix");
    assert.ok(row, "the sequence should be in the list");
    assert.equal(row.remindersToReview, 4, "every unapproved reminder is pending, due or not");
    assert.equal(row.remindersOverdue, 2, "only the two past their due date are overdue");
    assert.equal(row.remindersOldestOverdueDays, 8, "the approved member's 40 days must not leak in");
  });
});

test("nothing overdue: the badge and the oldest phrase both stay hidden", async () => {
  await inRolledBackTransaction(async (tx) => {
    const owner = await seedBd(tx);
    const s = await seedSequence(tx, owner, "ZZ none overdue");
    await seedMember(tx, owner.bdId, s, { overdueDays: -2, draft: "unapproved" });
    await seedMember(tx, owner.bdId, s, { overdueDays: null, draft: "none" });

    const row = await readRow(tx, owner.bdId, "ZZ none overdue");
    assert.ok(row);
    assert.equal(row.remindersToReview, 2);
    assert.equal(row.remindersOverdue, 0);
    assert.equal(row.remindersOldestOverdueDays, 0, "a future due date must never read as a negative wait");
  });
});
