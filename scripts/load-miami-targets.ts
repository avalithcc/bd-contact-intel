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
 * Re-running is a no-op: a row carrying the notes marker was already loaded, for
 * every column (a BD who cleared an owner on purpose is not overruled).
 *
 * "FILL ONLY NULL" HOLDS IN THE DATABASE: inside the write transaction the rows
 * are re-read with SELECT ... FOR UPDATE and re-planned from that locked state,
 * so a BD edit between the dry-run read and the commit is either seen by the
 * plan or blocked until we commit. The planner never works from a stale read.
 *
 * REVERT (from audit_log.metadata alone): insertedKeys are deleted by key;
 * updated[] holds, per row, previous (column -> old value, null = restore NULL),
 * previousUpdatedAt, previousUpdatedByBdId and historyRowIds (delete those).
 *
 * --repair-notes: rewrites ONLY the legacy hiring-signal block in the loaded
 * rows to the current Spanish text (audit action 'repair_miami_notes'; revert =
 * restore previousNotes / previousUpdatedAt / previousUpdatedByBdId).
 *
 * Modes:
 *   (default)   dry run: reads only, prints the exact rows and collision checks
 *   --rehearse  runs the real write path in a transaction that is ROLLED BACK
 *   --execute   commits (owner approval required first)
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/load-miami-targets.ts --owner=<bd uuid> [--repair-notes] [--rehearse | --execute]
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "../src/db";
import { auditLog, bd, company, companyAlias, companyPropertyHistory, person } from "../src/db/schema";
import {
  DEFERRED,
  TARGETS,
  buildAuditMetadata,
  buildHistoryRows,
  planNotesRepair,
  planTarget,
  runLoadTransaction,
  targetKey,
  type ExistingCompany,
  type PlanChecks,
  type TargetPlan,
  type UpdatePlan,
} from "../src/lib/companies/miamiTargets";

export const LOAD_AUDIT_ACTION = "load_miami_targets";
export const REPAIR_AUDIT_ACTION = "repair_miami_notes";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseArgs(argv: readonly string[]) {
  const out = { owner: "", execute: false, rehearse: false, repairNotes: false };
  for (const a of argv) {
    if (a === "--execute") out.execute = true;
    else if (a === "--rehearse") out.rehearse = true;
    else if (a === "--repair-notes") out.repairNotes = true;
    else if (a.startsWith("--owner=")) out.owner = a.slice(8).trim();
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!UUID_RE.test(out.owner)) throw new Error("--owner=<bd uuid> is required");
  if (out.execute && out.rehearse) throw new Error("--execute and --rehearse are mutually exclusive");
  return out;
}

type Reader = Pick<typeof db, "select">;

/** `lock` takes row locks on the existing company rows (only meaningful inside a transaction). */
async function readState(r: Reader, keys: string[], lock = false) {
  const q = r.select().from(company).where(inArray(company.companyKey, keys));
  const rows = await (lock ? q.for("update") : q);
  const aliases = await r.select({ aliasKey: companyAlias.aliasKey }).from(companyAlias).where(inArray(companyAlias.aliasKey, keys));
  const orphans = await r
    .select({ k: person.companyKey, n: sql<number>`count(*)::int` })
    .from(person)
    .where(and(inArray(person.companyKey, keys), isNull(person.mergedIntoId)))
    .groupBy(person.companyKey);
  const checks: PlanChecks = {
    aliasKeys: new Set(aliases.map((a) => a.aliasKey)),
    personCounts: new Map(orphans.map((o) => [o.k as string, Number(o.n)])),
  };
  return { existing: new Map(rows.map((x) => [x.companyKey, x as ExistingCompany])), checks };
}

function planAll(state: Awaited<ReturnType<typeof readState>>, owner: string) {
  return TARGETS.map((spec) => ({ spec, plan: planTarget(spec, state.existing.get(targetKey(spec)) ?? null, owner, state.checks) }));
}

async function repairNotes(args: ReturnType<typeof parseArgs>, keys: string[]) {
  const plan = (state: Awaited<ReturnType<typeof readState>>) =>
    TARGETS.map((spec) => ({ spec, r: planNotesRepair(spec, state.existing.get(targetKey(spec))?.notes ?? null) }));
  const first = plan(await readState(db, keys));
  console.log(`mode: repair-notes ${args.execute ? "EXECUTE" : args.rehearse ? "REHEARSE (rolled back)" : "dry run"}`);
  for (const { spec, r } of first) console.log(`   ${spec.displayName}: ${r.action.toUpperCase()}${r.action === "skipped" ? ` (${r.reason})` : ""}`);
  const n = first.filter((x) => x.r.action === "repair").length;
  console.log(`summary: ${n} to repair / ${first.filter((x) => x.r.action === "noop").length} already current / ${first.filter((x) => x.r.action === "skipped").length} skipped`);
  if (!args.execute && !args.rehearse) return;
  if (n === 0) return console.log("nothing to write");
  const outcome = await runLoadTransaction<Parameters<Parameters<typeof db.transaction>[0]>[0]>(
    (fn) => db.transaction(fn).then(() => undefined),
    args.rehearse,
    async (tx) => {
      const state = await readState(tx, keys, true);
      const repaired: { key: string; previousNotes: string; previousUpdatedAt: string; previousUpdatedByBdId: string | null }[] = [];
      for (const spec of TARGETS) {
        const cur = state.existing.get(targetKey(spec));
        const r = planNotesRepair(spec, cur?.notes ?? null);
        if (r.action !== "repair" || !cur) continue;
        await tx.update(company).set({ notes: r.notes, updatedAt: new Date(), updatedByBdId: args.owner }).where(eq(company.companyKey, r.key));
        repaired.push({ key: r.key, previousNotes: cur.notes as string, previousUpdatedAt: cur.updatedAt.toISOString(), previousUpdatedByBdId: cur.updatedByBdId });
      }
      await tx.insert(auditLog).values({ actorBdId: args.owner, action: REPAIR_AUDIT_ACTION, metadata: { repaired } });
      const back = plan(await readState(tx, keys));
      console.log(`read-back in tx: rows repaired=${repaired.length}; now ${back.filter((x) => x.r.action === "noop").length} current / ${back.filter((x) => x.r.action === "repair").length} still legacy`);
      for (const { spec } of first.filter((x) => x.r.action === "repair")) {
        const after = (await tx.select({ n: company.notes }).from(company).where(eq(company.companyKey, targetKey(spec))))[0]?.n ?? "";
        console.log(`--- ${spec.displayName}\n${after}`);
      }
    },
  );
  console.log(outcome === "committed" ? "COMMITTED" : "rehearsal: transaction ROLLED BACK, nothing persisted");
  if (args.rehearse) {
    const after = plan(await readState(db, keys));
    console.log(`post-rollback check: still to repair=${after.filter((x) => x.r.action === "repair").length} (before=${n})`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const [owner] = await db.select({ id: bd.id }).from(bd).where(eq(bd.id, args.owner));
  if (!owner) throw new Error("--owner does not match any bd row; nothing was read or written");

  const keys = TARGETS.map(targetKey);
  if (args.repairNotes) return repairNotes(args, keys);
  const state = await readState(db, keys);
  const { existing, checks } = state;
  const plans = planAll(state, args.owner);

  console.log(`mode: ${args.execute ? "EXECUTE" : args.rehearse ? "REHEARSE (rolled back)" : "dry run"}`);
  for (const { spec, plan } of plans) {
    const key = targetKey(spec);
    console.log(`\n== ${spec.displayName}  key="${key}"  -> ${plan.action.toUpperCase()}`);
    console.log(`   checks: existingKey=${existing.has(key)} existingAlias=${checks.aliasKeys.has(key)} person.company_key rows=${checks.personCounts.get(key) ?? 0} domain=not set (company_domain_idx untouched)`);
    if (plan.action === "blocked") console.log(`   BLOCKED: ${plan.reason}`);
    if (plan.action === "insert") console.log(`   row: ${JSON.stringify({ ...plan.row, ownerBdId: "<--owner>", createdByBdId: "<--owner>", updatedByBdId: "<--owner>" })}`);
    if (plan.action === "update") console.log(`   set: ${JSON.stringify({ ...plan.set, ownerBdId: plan.set.ownerBdId ? "<--owner>" : undefined, updatedByBdId: "<--owner>" })}`);
  }
  for (const d of DEFERRED) console.log(`\n== ${d.displayName}  DEFERRED: ${d.reason}`);

  const count = (list: typeof plans, a: TargetPlan["action"]) => list.filter((p) => p.plan.action === a).length;
  console.log(`\nsummary: ${count(plans, "insert")} inserts / ${count(plans, "update")} updates / ${count(plans, "noop")} noop / ${count(plans, "blocked")} blocked / ${DEFERRED.length} deferred`);
  if (!args.execute && !args.rehearse) return;
  if (count(plans, "blocked") > 0) console.log("note: blocked rows are skipped, the rest is written");
  if (count(plans, "insert") + count(plans, "update") === 0) return console.log("nothing to write");

  const outcome = await runLoadTransaction<Parameters<Parameters<typeof db.transaction>[0]>[0]>(
    (fn) => db.transaction(fn).then(() => undefined),
    args.rehearse,
    async (tx) => {
      // Re-read WITH row locks and re-plan: what is written below is computed from
      // the locked state, so "fill only NULL" cannot be defeated by a concurrent edit.
      const locked = planAll(await readState(tx, keys, true), args.owner);
      if (JSON.stringify(locked.map((p) => p.plan)) !== JSON.stringify(plans.map((p) => p.plan))) {
        console.log("note: state changed since the dry-run read; writing the plan computed from the locked state");
      }
      const inserts = locked.flatMap((p) => (p.plan.action === "insert" ? [p.plan.row] : []));
      const updates = locked.flatMap((p) => (p.plan.action === "update" ? [p.plan as UpdatePlan] : []));
      if (inserts.length) await tx.insert(company).values(inserts);
      for (const u of updates) {
        await tx.update(company).set({ ...u.set, updatedAt: new Date() }).where(eq(company.companyKey, u.key));
      }
      const historyValues = buildHistoryRows(updates, args.owner);
      const historyRows = historyValues.length
        ? await tx.insert(companyPropertyHistory).values(historyValues).returning({ id: companyPropertyHistory.id, companyKey: companyPropertyHistory.companyKey })
        : [];
      await tx.insert(auditLog).values({
        actorBdId: args.owner,
        action: LOAD_AUDIT_ACTION,
        metadata: buildAuditMetadata({
          insertedKeys: inserts.map((r) => r.companyKey),
          updates,
          historyRows,
          deferred: DEFERRED.map((d) => d.displayName),
          blocked: locked.filter((p) => p.plan.action === "blocked").map((p) => p.spec.displayName),
        }),
      });
      const back = await readState(tx, keys);
      const ok = inserts.every((r) => back.existing.has(r.companyKey));
      console.log(`read-back in tx: inserted=${inserts.length} updated=${updates.length} history=${historyRows.length}; inserted rows present=${ok}; total target rows now=${back.existing.size}`);
      const stages = await tx.select({ k: company.companyKey, s: company.relationshipStage }).from(company).where(inArray(company.companyKey, keys));
      console.log(`stages: ${JSON.stringify(stages.map((x) => `${x.k}:${x.s}`))}`);
    },
  );
  console.log(outcome === "committed" ? "COMMITTED" : "rehearsal: transaction ROLLED BACK, nothing persisted");
  if (args.rehearse) {
    const after = await readState(db, keys);
    console.log(`post-rollback check: target keys present=${after.existing.size} (before=${existing.size})`);
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
