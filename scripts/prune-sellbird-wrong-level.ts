/**
 * Deletes named `sellbird` person rows that are the WRONG CONTACT, by id, from production.
 *
 * WHY A DELETE AND NOT THE CRM's OWN DISCARD. "Descartar contacto" writes a `discarded` activity and
 * `deriveStatus()` caches `person.status = 'discarded'`, which is the right mechanism for a contact a BD has judged
 * — but it does NOT protect the hiring pipeline, for two independent reasons found by reading the gate:
 *
 *   1. `verifiedLeaderAtSql` (src/lib/prospecting/producer.ts:28) filters on merged_into_id, email_status,
 *      role_group and company_key (through company_alias) and NOT on `person.status`. A discarded row therefore
 *      still reads as "this company has a verified decision maker" forever, and arms the company's hiring signal
 *      the moment anything gives that row an owner.
 *   2. `"discarded"` is in neither `NO_PROGRESS_ACTIVITY_TYPES` nor `NON_TOUCH_ACTIVITY_TYPES`, so
 *      `isOwnerTouchType("discarded")` is true and `createActivityInTx` (src/lib/activity/queries.ts:199) would run
 *      `transferOwnersOnTouch` — the discard itself hands the row an owner. `consumer.ts:79` requires exactly
 *      `owner_bd_id is not null`, so that one write turns an invisible row into a candidate, and `recordOutcome`
 *      (consumer.ts:118) stamps `consumed_at = now()` in the claim UPDATE, before it branches on drafted-vs-refused.
 *      The refusal would permanently spend the company's hiring signal.
 *
 * So for these rows a delete is the only operation that removes them from the producer's gate. The cost is the
 * verification credit a future Sellbird cycle would spend re-finding the same person: ~1 each, accepted.
 *
 * REVERT. `audit_log.metadata.deletedRows` is the ONLY copy of the destroyed rows, so it is captured with
 * `to_jsonb(p)` rather than a drizzle `.select()`: drizzle hands back PROPERTY names (firstName, ownerBdId) and JS
 * `Date`s, so a `jsonb_populate_record(null::person, ...)` re-insert would silently drop every camelCase field and
 * every timestamp would lose its microseconds. `to_jsonb` gives the real column names and full-precision values, so
 * the stored object re-inserts verbatim.
 *
 * GUARDS — every one runs INSIDE the transaction, against rows locked `for update`, so a BD who claims a row or
 * logs an activity between the dry run and the write cannot be overtaken:
 *   0  ids come from argv; nothing is selected by name, title or company, so this script cannot pick its own targets.
 *   1  every id exists, is `source_key = 'sellbird'` and is not a merge loser.
 *   2  every id is OWNERLESS. An owner means a human took the contact, and that decision outranks this cleanup.
 *   3  EVERY foreign key that references `person` is read from pg_constraint at run time and counted — not a
 *      hardcoded list that goes stale when a table is added. Any child row at all aborts: a human decides what
 *      happens to history, never an ON DELETE CASCADE, and never an ON DELETE SET NULL that orphans a row the
 *      revert does not carry. pg_constraint, not information_schema, because constraint names there are unique per
 *      table rather than per schema and another schema's rule gets cross-attached.
 *   4  the write is rolled back unless it removed exactly as many rows as there were ids.
 *   5  after the commit the ids are re-READ and must be gone. The lane total is PRINTED, never asserted: it is a
 *      count other writers touch, so an equality over it throws on a delete that in fact succeeded.
 *
 * REASON. It is REQUIRED on the command line, and it was hardcoded until 2026-12-10. `metadata.deletedRows` is the
 * only copy of a destroyed row, so the reason beside it is the only explanation anyone will ever have of why it went.
 * A fixed string guarantees the SECOND use records the first use's reason: the run that found this was deleting a row
 * whose employer is stale (the person has moved to another company), while the string said "a CEO where the buyer is an
 * engineering leader". Deleting a row is permanent; a wrong reason in its only record is a permanent lie.
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/prune-sellbird-wrong-level.ts --reason="..." <id> [<id> ...]            # dry run
 *   npx tsx --env-file=.env scripts/prune-sellbird-wrong-level.ts --reason="..." <id> [<id> ...] --execute
 */
import { inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { auditLog, person } from "@/db/schema";

const SOURCE = "sellbird";
const ACTOR_BD_ID = "c4e4270c-91d2-4785-9375-e6436f676403";
const ACTION = "prune_sellbird_wrong_level";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Ref = { child: string; column: string; on_delete: string };
type Target = { id: string; company_key: string | null; role_group: string | null; job_title: string | null; name: string; owner_bd_id: string | null; row: unknown };

/** Every FK pointing at `person`, straight from the catalog, so a table added later is covered without an edit. */
async function referencesToPerson(tx: Tx): Promise<Ref[]> {
  const rows = await tx.execute<Ref>(sql`
    select c.conrelid::regclass::text as child,
           (select a.attname from unnest(c.conkey) k join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k limit 1) as column,
           case c.confdeltype when 'a' then 'NO ACTION' when 'r' then 'RESTRICT' when 'c' then 'CASCADE'
                              when 'n' then 'SET NULL' when 'd' then 'SET DEFAULT' else c.confdeltype::text end as on_delete
    from pg_constraint c
    where c.contype = 'f' and c.confrelid = 'person'::regclass
    order by 1, 2
  `);
  return Array.from(rows);
}

/** Guards 1-3 on a locked read. Throws on the first violation; returns the rows to delete. */
async function check(tx: Tx, ids: string[]): Promise<Target[]> {
  const idList = sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `);

  // `to_jsonb(p)` is the revert copy: real column names, full-precision timestamps. `for update` holds the rows
  // for the rest of the transaction, so guard 2 and the child counts below cannot be raced by a concurrent write.
  const rows = await tx.execute<Target>(sql`
    select p.id::text as id, p.company_key, p.role_group, p.job_title,
           coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '') as name,
           p.owner_bd_id::text as owner_bd_id, to_jsonb(p) as row
    from person p
    where p.id in (${idList}) and p.source_key = ${SOURCE} and p.merged_into_id is null
    for update
  `);
  const targets = Array.from(rows);

  if (targets.length !== ids.length) {
    const found = new Set(targets.map((r) => r.id));
    throw new Error(`GUARD 1 FAILED: not a live '${SOURCE}' row: ${ids.filter((i) => !found.has(i)).join(", ")}`);
  }
  const owned = targets.filter((r) => r.owner_bd_id !== null);
  if (owned.length > 0) throw new Error(`GUARD 2 FAILED: ${owned.length} row(s) have an owner; a human took them: ${owned.map((r) => r.id).join(", ")}`);

  console.log(`\n${targets.length} row(s) to delete:\n`);
  for (const r of targets) {
    console.log(`  ${r.id}  ${String(r.company_key).padEnd(18)} ${String(r.role_group).padEnd(18)} ${String(r.job_title).slice(0, 34).padEnd(34)} ${r.name}`);
  }

  const refs = await referencesToPerson(tx);
  console.log(`\nchild rows across all ${refs.length} foreign key(s) referencing person:`);
  const offenders: string[] = [];
  for (const ref of refs) {
    const [c] = await tx.execute<{ n: number }>(
      sql`select count(*)::int as n from ${sql.raw(ref.child)} where ${sql.raw(ref.column)} in (${idList})`,
    );
    const n = Number(c!.n);
    if (n > 0) {
      console.log(`  ${String(n).padStart(4)}  ${ref.on_delete.padEnd(10)} ${ref.child}.${ref.column}`);
      offenders.push(`${ref.child}.${ref.column}=${n} (${ref.on_delete})`);
    }
  }
  if (offenders.length > 0) {
    throw new Error(`GUARD 3 FAILED: history is attached to these rows (${offenders.join(", ")}). A human decides, not a cascade.`);
  }
  console.log(`  none. Nothing is lost but the person rows themselves.`);
  return targets;
}

async function main() {
  const execute = process.argv.includes("--execute");
  const ids = process.argv.slice(2).filter((a) => !a.startsWith("--")).map((a) => a.toLowerCase());

  // Required, and checked before the dry run too, so a run cannot reach --execute having never supplied one.
  const reasonArg = process.argv.slice(2).find((a) => a.startsWith("--reason="));
  const reason = reasonArg?.slice("--reason=".length).trim() ?? "";
  if (reason.length < 20) {
    throw new Error('--reason="..." is required and must say why these rows are the wrong contact (at least 20 characters)');
  }

  if (ids.length === 0) throw new Error("give at least one person id");
  const bad = ids.filter((i) => !UUID.test(i));
  if (bad.length > 0) throw new Error(`not uuids: ${bad.join(", ")}`);
  if (new Set(ids).size !== ids.length) throw new Error("duplicate id in the argument list");

  if (!execute) {
    // The dry run uses the same transaction and the same locks, then throws its own abort, so what it checks is
    // exactly what the real run checks — not a second, looser copy of the rules.
    const ABORT = "__dry_run__";
    await db
      .transaction(async (tx) => {
        await check(tx, ids);
        throw new Error(ABORT);
      })
      .catch((e: unknown) => {
        if (!(e instanceof Error) || e.message !== ABORT) throw e;
        console.log(`\nDRY RUN. Rolled back, nothing written. Re-run with --execute to delete ${ids.length} row(s).`);
      });
    process.exit(0);
  }

  await db.transaction(async (tx) => {
    const targets = await check(tx, ids);
    // The audit row is the only copy of what is destroyed, so it is written from the locked read and commits with
    // the delete. `person_id` is deliberately left null: that FK is ON DELETE SET NULL, so a value here would be
    // erased by this very delete (same reason the 'bd_deleted' action keeps its target in metadata).
    await tx.insert(auditLog).values({
      actorBdId: ACTOR_BD_ID,
      action: ACTION,
      metadata: {
        reason,
        source: SOURCE,
        deletedIds: ids,
        deletedRows: targets.map((t) => t.row),
      },
    });
    const gone = await tx.delete(person).where(inArray(person.id, ids)).returning({ id: person.id });
    if (gone.length !== ids.length) throw new Error(`GUARD 4 FAILED: delete removed ${gone.length} of ${ids.length}; rolling back`);
  });

  // GUARD 5 — verify by READING, never from the delete's own count.
  const left = await db.select({ id: person.id }).from(person).where(inArray(person.id, ids));
  const [lane] = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from person where source_key = ${SOURCE} and merged_into_id is null`,
  );
  console.log(`\n  deleted : ${ids.length}`);
  console.log(`  still present (must be 0) : ${left.length}`);
  console.log(`  lane '${SOURCE}' now : ${lane!.n}   (printed, not asserted — other writers touch this count)`);
  if (left.length !== 0) throw new Error("GUARD 5 FAILED: a target id is still present after the commit");
  console.log(`  verified. Revert: re-insert audit_log.metadata.deletedRows of the newest '${ACTION}' row.`);
  process.exit(0);
}

void main().catch((e) => {
  console.error(`\n${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
