/**
 * DB-backed test for getRecentEmailHistory: the BD scope (R6), the two person links (person_id and
 * email_message_person), the automatic-mail filter and the row limit. Opt-in (`npm run test:db`), scratch database
 * only, one transaction rolled back by a sentinel throw. See tests/db/aliasEquivalence.test.ts.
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

test("reads only the BD's own mail, through both person links, never automatic mail, bounded", async () => {
  const { db } = await import("@/db");
  const { bd, person, emailMessage, emailMessagePerson } = await import("@/db/schema");
  const { getRecentEmailHistory, HISTORY_FETCH_LIMIT } = await import("@/lib/outreach/queries");
  try {
    await db.transaction(async (tx) => {
      const [me, other] = await tx
        .insert(bd)
        .values([
          { name: "zz-me", email: "zz-me@example.test" },
          { name: "zz-other", email: "zz-other@example.test" },
        ])
        .returning({ id: bd.id });
      const [target, stranger] = await tx.insert(person).values([{}, {}]).returning({ id: person.id });
      let n = 0;
      const mail = async (over: Record<string, unknown>) => {
        n += 1;
        const [m] = await tx
          .insert(emailMessage)
          .values({
            bdId: me!.id,
            gmailMessageId: `zz-m-${n}`,
            gmailThreadId: "zz-t",
            direction: "outbound",
            fromAddress: "zz@example.test",
            subject: `s${n}`,
            bodyText: `body${n}`,
            sentAt: new Date(Date.UTC(2026, 10, 1, 0, n)),
            matchedEmail: "x@example.test",
            matchConfidence: "exact",
            ...over,
          })
          .returning({ id: emailMessage.id });
        return m!.id;
      };

      await mail({ personId: target!.id, bodyText: "via-person-id" });
      const multi = await mail({ personId: stranger!.id, bodyText: "via-link-table" });
      await tx.insert(emailMessagePerson).values({
        emailMessageId: multi, personId: target!.id, matchedEmail: "x@example.test", matchConfidence: "exact",
      });
      await mail({ personId: target!.id, bodyText: "automatic", isAutomatic: true });
      await mail({ personId: target!.id, bdId: other!.id, bodyText: "another-bd" });
      await mail({ personId: stranger!.id, bodyText: "another-person" });

      const got = await getRecentEmailHistory(me!.id, target!.id, tx);
      const bodies = got.map((m) => m.content.split("\n\n")[1]);
      assert.deepEqual(bodies, ["via-person-id", "via-link-table"]);

      for (let i = 0; i < HISTORY_FETCH_LIMIT + 5; i += 1) await mail({ personId: target!.id, bodyText: `bulk${i}` });
      const capped = await getRecentEmailHistory(me!.id, target!.id, tx);
      assert.equal(capped.length, HISTORY_FETCH_LIMIT);
      assert.match(capped.at(-1)!.content, /bulk24/);

      throw ROLLBACK;
    });
  } catch (err) {
    if (err !== ROLLBACK) throw err;
  }
});
