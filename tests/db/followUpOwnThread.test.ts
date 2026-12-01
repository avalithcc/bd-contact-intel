/**
 * The Seguimientos email button must offer "Insistir" on a thread that is
 * already open, including one opened by a SEQUENCE send.
 *
 * THE BUG, reported by the owner 2026-12-01: Federico Carossino (Wheel the
 * World) appeared in Seguimientos with only "Correo", although his record
 * clearly showed a mail already sent. His single `email_sent` activity carried
 * `metadata.sequenceId`, and `emailedByMeExists` excludes exactly that —
 * because that flag answers "did YOU write this, personally" for the
 * "Le escribiste" badge, not "is there a thread I can reply on".
 * `emailActionKind` had borrowed it, so the queue offered a COLD compose, on a
 * brand-new thread with a duplicate subject, to a contact already mid-thread.
 *
 * A sequence send is repliable: `buildReleaseMessage` sends through the BD's
 * own mailbox (`accountEmail`) and its step 2 already replies in-thread, and
 * the stored activity carries a real `gmailThreadId`. Verified in production
 * the same day for that contact: thread `1a1f99fce9c4df21`, `rfc_message_id`
 * present, recipient stored — so `planThreadReply` would have succeeded.
 *
 * The fix is a SECOND read-time flag, `hasOwnThread` (`ownThreadExists` in
 * queueQueries.ts), which the button reads instead. `emailedByMe` is unchanged
 * and still means personal mail, because the badge depends on that meaning —
 * which is why both flags are asserted on the same row here. Measured against
 * production before shipping: the swap gives "Insistir" to 2 people who were
 * offered "Correo" and takes it from nobody.
 *
 * Opt-in and fail-closed like tests/db/followUpRepliedEvidence.test.ts, whose
 * harness this copies: `npm run test:db`, DATABASE_URL a local `_e2e`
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

const NOW = new Date();
const HOUR = 3600 * 1000;
const ago = (days: number) => new Date(NOW.getTime() - days * 24 * HOUR - HOUR);

async function today() {
  const { argentinaCalendarDate } = await import("@/lib/tasks/argentinaDate");
  return argentinaCalendarDate(NOW);
}

async function seedBd(tx: Tx, tag: string) {
  const { bd } = await import("@/db/schema");
  const salt = Math.random().toString(36).slice(2);
  const [me] = await tx
    .insert(bd)
    .values({ email: `zz-thread-${tag}-${salt}@example.test`, name: `ZZ Thread ${tag}` })
    .returning();
  return me!.id;
}

/** One contact with one `email_sent`, whose metadata the caller shapes. */
async function seedWithSend(
  tx: Tx,
  bdId: string,
  label: string,
  metadata: Record<string, unknown>,
  actorBdId: string | null = bdId,
) {
  const { activity, person } = await import("@/db/schema");
  const [p] = await tx
    .insert(person)
    .values({ firstName: label, lastName: "OwnThread", ownerBdId: bdId, status: "contacted" })
    .returning();
  await tx.insert(activity).values({
    personId: p!.id,
    actorBdId,
    type: "email_sent",
    metadata: { occurredAt: ago(11).toISOString(), ...metadata },
    createdAt: ago(11),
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

test("a sequence send opens a thread: hasOwnThread true, emailedByMe still false, button = Insistir", async () => {
  await inRolledBackTransaction(async (tx) => {
    const { emailActionKind } = await import("@/lib/followUp/emailAction");
    const bdId = await seedBd(tx, "seq");
    const queueDate = await today();
    // The exact production shape: a sequence send, with a real Gmail thread.
    const personId = await seedWithSend(tx, bdId, "Federico", {
      sequenceId: "9751efcb-9a7e-40b1-9d2c-f482d02fc189",
      gmailThreadId: "1a1f99fce9c4df21",
    });

    await materialize(tx, bdId, queueDate);
    const row = (await read(tx, bdId, queueDate)).find((r) => r.personId === personId);
    assert.ok(row, "the contact should be in today's queue");

    // The badge's meaning is untouched: this was not a personal mail.
    assert.equal(row.emailedByMe, false, "a sequence send is not a personal email");
    // The button's question is a different one, and its answer is yes.
    assert.equal(row.hasOwnThread, true, "a sequence send leaves a repliable thread");
    assert.equal(emailActionKind(row), "insist");
  });
});

test("a personal send with a thread reads true on BOTH flags", async () => {
  await inRolledBackTransaction(async (tx) => {
    const { emailActionKind } = await import("@/lib/followUp/emailAction");
    const bdId = await seedBd(tx, "personal");
    const queueDate = await today();
    const personId = await seedWithSend(tx, bdId, "Valentina", { gmailThreadId: "t-personal" });

    await materialize(tx, bdId, queueDate);
    const row = (await read(tx, bdId, queueDate)).find((r) => r.personId === personId);
    assert.ok(row);
    assert.equal(row.emailedByMe, true);
    assert.equal(row.hasOwnThread, true);
    assert.equal(emailActionKind(row), "insist");
  });
});

test("a send with no gmailThreadId is NOT a thread: the button correctly says Correo", async () => {
  await inRolledBackTransaction(async (tx) => {
    const { emailActionKind } = await import("@/lib/followUp/emailAction");
    const bdId = await seedBd(tx, "nothread");
    const queueDate = await today();
    // A hand-logged or pre-thread-tracking send. Before this change the button
    // offered "Insistir" here and then silently fell back to a plain composer,
    // because resolveThreadReply finds no thread. Saying "Correo" up front is
    // the honest answer, and production has no such row to lose it.
    const personId = await seedWithSend(tx, bdId, "Sinhilo", {});

    await materialize(tx, bdId, queueDate);
    const row = (await read(tx, bdId, queueDate)).find((r) => r.personId === personId);
    assert.ok(row);
    assert.equal(row.emailedByMe, true, "it IS a personal mail — the badge still shows");
    assert.equal(row.hasOwnThread, false, "but there is no thread to reply on");
    assert.equal(emailActionKind(row), "compose");
  });
});

test("a sequence send with no gmailThreadId is still not a thread", async () => {
  await inRolledBackTransaction(async (tx) => {
    const { emailActionKind } = await import("@/lib/followUp/emailAction");
    const bdId = await seedBd(tx, "seqnothread");
    const queueDate = await today();
    // Pins the thread condition independently of the sequence one. Someone
    // "fixing" ownThreadExists by only dropping `sequenceId is null` — and
    // never adding the gmailThreadId test — would pass every other case here
    // and fail this one.
    const personId = await seedWithSend(tx, bdId, "Secuencia", { sequenceId: "seq-no-thread" });

    await materialize(tx, bdId, queueDate);
    const row = (await read(tx, bdId, queueDate)).find((r) => r.personId === personId);
    assert.ok(row);
    assert.equal(row.emailedByMe, false);
    assert.equal(row.hasOwnThread, false);
    assert.equal(emailActionKind(row), "compose");
  });
});

test("another BD's thread is not mine: Gmail replies leave from the signed-in mailbox", async () => {
  await inRolledBackTransaction(async (tx) => {
    const { emailActionKind } = await import("@/lib/followUp/emailAction");
    const mine = await seedBd(tx, "mine");
    const other = await seedBd(tx, "other");
    const queueDate = await today();
    // Owned by me (so it reaches my queue), but the mail was sent by someone
    // else. Replying would need their mailbox, which no BD can borrow.
    const personId = await seedWithSend(tx, mine, "Ajeno", { gmailThreadId: "t-foreign" }, other);

    await materialize(tx, mine, queueDate);
    const row = (await read(tx, mine, queueDate)).find((r) => r.personId === personId);
    assert.ok(row);
    assert.equal(row.hasOwnThread, false);
    assert.equal(emailActionKind(row), "compose");
  });
});
