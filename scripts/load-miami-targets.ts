/**
 * Load the Miami target companies as owned, noted CRM companies.
 *
 * PUBLIC-REPO SAFE: the payload (src/lib/companies/miamiTargets.ts) holds public
 * company facts only. No person, no email, and NO BD id: the owner is the
 * required --owner=<bd uuid> argument, validated against the `bd` table.
 *
 * WHAT IT WRITES (one transaction, one audit_log row, action 'load_miami_targets'):
 *   - new rows: company_key, display_name, city, country, industry, owner_bd_id,
 *     notes (hiring signal), created/updated_by_bd_id. relationship_stage keeps
 *     its default 'prospect'; domain is never set.
 *   - existing rows: ONLY columns that are NULL today, plus notes APPENDED. A
 *     stage, a domain or anything a BD wrote is never touched. company_property_history
 *     gets one 'import' row per filled column.
 *   - never touches target_company (the ATS scrape config) or job_posting.
 * Re-running is a no-op (the notes marker and the NULL-only rule).
 *
 * REVERT: audit_log.metadata.insertedKeys are deleted by key; metadata.updated[]
 * holds each previous value per column (null means restore NULL).
 *
 * Modes:
 *   (default)   dry run: reads only, prints the exact rows and collision checks
 *   --rehearse  runs the real write path in a transaction that is ROLLED BACK
 *   --execute   commits (owner approval required first)
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/load-miami-targets.ts --owner=<bd uuid> [--rehearse | --execute]
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "../src/db";
import { auditLog, bd, company, companyAlias, companyPropertyHistory, person } from "../src/db/schema";
import {
  DEFERRED,
  TARGETS,
  planTarget,
  targetKey,
  type ExistingCompany,
  type TargetPlan,
} from "../src/lib/companies/miamiTargets";

export const LOAD_AUDIT_ACTION = "load_miami_targets";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseArgs(argv: readonly string[]) {
  const out = { owner: "", execute: false, rehearse: false };
  for (const a of argv) {
    if (a === "--execute") out.execute = true;
    else if (a === "--rehearse") out.rehearse = true;
    else if (a.startsWith("--owner=")) out.owner = a.slice(8).trim();
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!UUID_RE.test(out.owner)) throw new Error("--owner=<bd uuid> is required");
  if (out.execute && out.rehearse) throw new Error("--execute and --rehearse are mutually exclusive");
  return out;
}

class RehearsalRollback extends Error {}

type Reader = Pick<typeof db, "select">;

async function readState(r: Reader, keys: string[]) {
  const rows = await r.select().from(company).where(inArray(company.companyKey, keys));
  const aliases = await r.select({ aliasKey: companyAlias.aliasKey }).from(companyAlias).where(inArray(companyAlias.aliasKey, keys));
  const orphans = await r
    .select({ k: person.companyKey, n: sql<number>`count(*)::int` })
    .from(person)
    .where(and(inArray(person.companyKey, keys), isNull(person.mergedIntoId)))
    .groupBy(person.companyKey);
  return {
    existing: new Map(rows.map((x) => [x.companyKey, x as ExistingCompany])),
    aliasKeys: new Set(aliases.map((a) => a.aliasKey)),
    personCounts: new Map(orphans.map((o) => [o.k as string, Number(o.n)])),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const [owner] = await db.select({ id: bd.id }).from(bd).where(eq(bd.id, args.owner));
  if (!owner) throw new Error("--owner does not match any bd row; nothing was read or written");

  const keys = TARGETS.map(targetKey);
  const { existing, aliasKeys, personCounts } = await readState(db, keys);

  const plans: { spec: (typeof TARGETS)[number]; plan: TargetPlan }[] = TARGETS.map((spec) => ({
    spec,
    plan: planTarget(spec, existing.get(targetKey(spec)) ?? null, args.owner),
  }));

  console.log(`mode: ${args.execute ? "EXECUTE" : args.rehearse ? "REHEARSE (rolled back)" : "dry run"}`);
  for (const { spec, plan } of plans) {
    const key = targetKey(spec);
    console.log(`\n== ${spec.displayName}  key="${key}"  -> ${plan.action.toUpperCase()}`);
    console.log(`   checks: existingKey=${existing.has(key)} existingAlias=${aliasKeys.has(key)} person.company_key rows=${personCounts.get(key) ?? 0} domain=not set (company_domain_idx untouched)`);
    if (plan.action === "blocked") console.log(`   BLOCKED: ${plan.reason}`);
    if (plan.action === "insert") console.log(`   row: ${JSON.stringify({ ...plan.row, ownerBdId: "<--owner>", createdByBdId: "<--owner>", updatedByBdId: "<--owner>" })}`);
    if (plan.action === "update") console.log(`   set: ${JSON.stringify({ ...plan.set, ownerBdId: plan.set.ownerBdId ? "<--owner>" : undefined, updatedByBdId: "<--owner>" })}`);
  }
  for (const d of DEFERRED) console.log(`\n== ${d.displayName}  DEFERRED: ${d.reason}`);

  const count = (a: TargetPlan["action"]) => plans.filter((p) => p.plan.action === a).length;
  console.log(`\nsummary: ${count("insert")} inserts / ${count("update")} updates / ${count("noop")} noop / ${count("blocked")} blocked / ${DEFERRED.length} deferred`);
  if (!args.execute && !args.rehearse) return;
  if (count("blocked") > 0) console.log("note: blocked rows are skipped, the rest is written");

  const inserts = plans.filter((p) => p.plan.action === "insert").map((p) => (p.plan as Extract<TargetPlan, { action: "insert" }>).row);
  const updates = plans.filter((p) => p.plan.action === "update").map((p) => p.plan as Extract<TargetPlan, { action: "update" }>);
  if (inserts.length + updates.length === 0) return console.log("nothing to write");

  try {
    await db.transaction(async (tx) => {
      if (inserts.length) await tx.insert(company).values(inserts as unknown as (typeof company.$inferInsert)[]);
      for (const u of updates) {
        await tx.update(company).set({ ...u.set, updatedAt: new Date() }).where(eq(company.companyKey, u.key));
      }
      const history = updates.flatMap((u) =>
        Object.keys(u.previous)
          .filter((c) => c !== "notes")
          .map((c) => ({ companyKey: u.key, property: c, oldValue: null, newValue: u.set[c], changedByBdId: args.owner, source: "import" })),
      );
      if (history.length) await tx.insert(companyPropertyHistory).values(history);
      await tx.insert(auditLog).values({
        actorBdId: args.owner,
        action: LOAD_AUDIT_ACTION,
        metadata: {
          insertedKeys: inserts.map((r) => r.companyKey),
          updated: updates.map((u) => ({ key: u.key, previous: u.previous })),
          deferred: DEFERRED.map((d) => d.displayName),
          blocked: plans.filter((p) => p.plan.action === "blocked").map((p) => p.spec.displayName),
        },
      });
      // Read back inside the same transaction.
      const back = await readState(tx, keys);
      const ok = inserts.every((r) => back.existing.has(r.companyKey as string));
      console.log(`read-back in tx: inserted rows present=${ok}; total target rows now=${back.existing.size}`);
      const stages = await tx.select({ k: company.companyKey, s: company.relationshipStage }).from(company).where(inArray(company.companyKey, keys));
      console.log(`stages: ${JSON.stringify(stages.map((x) => `${x.k}:${x.s}`))}`);
      if (args.rehearse) throw new RehearsalRollback();
    });
    console.log("COMMITTED");
  } catch (err) {
    if (err instanceof RehearsalRollback) console.log("rehearsal: transaction ROLLED BACK, nothing persisted");
    else throw err;
  }
  if (args.rehearse) {
    const after = await readState(db, keys);
    console.log(`post-rollback check: target keys present=${[...after.existing.keys()].length} (before=${existing.size})`);
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
