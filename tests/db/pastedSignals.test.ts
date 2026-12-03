/**
 * DB-backed proof of readPastedSignals: the SQL, not the pure filter, decides which rows are read, so a producer row can neither be
 * returned nor crowd a paste out of the cap. Opt-in and fail-closed (`npm run test:db`, DATABASE_URL must name a local `_e2e`
 * database). Every row is created under a per-run token and removed after.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { assertScratchDatabaseUrl } from "../launch-readiness/scratchDbGuard";

assertScratchDatabaseUrl(process.env.DATABASE_URL);

const run = randomUUID().slice(0, 8);
const ids: string[] = [];

after(async () => {
  const { db } = await import("@/db");
  const { person } = await import("@/db/schema");
  const { inArray } = await import("drizzle-orm");
  if (ids.length) await db.delete(person).where(inArray(person.id, ids)); // signals cascade with the person
});

test("only manual pastes are read, newest first, capped; newer producer rows do not crowd them out", async () => {
  const { db } = await import("@/db");
  const { person, signal } = await import("@/db/schema");
  const { readPastedSignals } = await import("@/lib/outreach/personNotesDb");
  const { MAX_PASTED_NOTES, pastedNotesFromRows } = await import("@/lib/outreach/personNotes");
  const [p] = await db.insert(person).values({ firstName: `T${run}`, lastName: "Notes", company: "Scratch Co" }).returning();
  ids.push(p!.id);
  const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 0, min));
  const rows = [
    ...Array.from({ length: 5 }, (_, i) => ({ source: "hiring", data: { body: `producer ${i}` }, createdAt: at(100 + i) })),
    ...Array.from({ length: MAX_PASTED_NOTES + 1 }, (_, i) => ({ source: "manual_paste", data: { body: `pasted ${i}` }, createdAt: at(i) })),
  ];
  await db.insert(signal).values(rows.map((r) => ({ personId: p!.id, ...r })));

  const read = await readPastedSignals(p!.id);
  assert.ok(read.every((r) => r.source === "manual_paste"));
  assert.deepEqual(pastedNotesFromRows(read), [`pasted ${MAX_PASTED_NOTES}`, `pasted ${MAX_PASTED_NOTES - 1}`, `pasted ${MAX_PASTED_NOTES - 2}`]);
});
