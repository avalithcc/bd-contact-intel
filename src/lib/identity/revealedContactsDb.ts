/**
 * Thin DB layer for loading revealed contacts (planner: ./revealedContacts.ts). Not unit-tested directly
 * (importing `@/db` throws without DATABASE_URL); every branch worth testing lives in the planner.
 *
 *   dry       one READ ONLY transaction: prefetch + plan, nothing written.
 *   rehearse  the real write path inside a transaction that is ROLLED BACK (RehearsalRollback).
 *   execute   the same path, committed.
 *
 * The write path takes the identity advisory lock FIRST, then re-prefetches and re-plans from the locked state,
 * refuses unless every contact is created or filled (all or nothing), batches the inserts, fills blanks with a
 * SQL guard that re-checks "still blank", and writes ONE audit_log row in the same transaction.
 *
 * REVERT, from audit_log.metadata (action `load_revealed_contacts`) alone:
 *   - createdPersonIds: delete from person where id in (...) -- safe only until a draft or sequence member exists;
 *     after that set email_status = 'none' instead (see scripts/insert-mcp-prospected-leaders.ts).
 *   - fills[]: per person, `previous` holds each column's old value (null = restore NULL; email_status
 *     'none' = restore 'none'); historyRowIds are the person_property_history rows to delete.
 */
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { auditLog, bd, company, person, personPropertyHistory } from "@/db/schema";
import { isIdentityDualWriteEnabled } from "@/lib/identity/resolve";
import { withIdentityLock } from "@/lib/identity/resolveDb";
import { runLoadTransaction } from "@/lib/companies/miamiTargets";
import { chunk, WRITE_BATCH_SIZE } from "@/lib/migration/collapseWriteRows";
import { isMessageLanguage } from "@/lib/outreach/messageLanguage";
import { isUuid } from "@/lib/uuid";
import { buildRevealedPlan, emailKeyOf, type ExistingPerson, type FillColumn, type PlanContext, type RevealedContact, type RevealedPlan } from "./revealedContacts";

export const REVEALED_AUDIT_ACTION = "load_revealed_contacts";
const CANDIDATE_CAP = 500;
const HISTORY_SOURCE = "import";

type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type RevealedMode = "dry" | "rehearse" | "execute";

export interface RevealedRunOptions {
  mode: RevealedMode;
  ownerBdId: string;
  /** NULL leaves the language to resolveProspectLanguage(country); set it only to OVERRIDE that. */
  language: string | null;
  /** Recorded in the audit row: what this off-ledger spend was and where it came from. */
  spend: Record<string, unknown>;
}

export interface RevealedRunResult {
  plan: RevealedPlan;
  outcome: "dry" | "committed" | "rolled-back";
  auditLogId: string | null;
  postconditionCreated: number | null;
}

async function loadContext(tx: DbTransaction, contacts: readonly RevealedContact[], opts: RevealedRunOptions): Promise<PlanContext> {
  const [owner] = await tx.select({ id: bd.id }).from(bd).where(eq(bd.id, opts.ownerBdId)).limit(1);
  if (!owner) throw new Error(`owner bd ${opts.ownerBdId} does not exist: nothing written.`);
  if (opts.language !== null && !isMessageLanguage(opts.language))
    throw new Error(`"${opts.language}" is not a message language: nothing written.`);

  const keys = [...new Set(contacts.map((c) => c.companyKey))];
  const companies = await tx.select({ key: company.companyKey, display: company.displayName }).from(company).where(inArray(company.companyKey, keys));
  const emails = [...new Set(contacts.map((c) => emailKeyOf(c.email)))];
  const nameClauses = contacts.map((c) => sql`(lower(${person.firstName}) = ${c.firstName.toLowerCase()} and lower(${person.lastName}) = ${c.lastName.toLowerCase()})`);
  const existing = await tx
    .select({
      id: person.id, firstName: person.firstName, lastName: person.lastName, email: person.email, emailNormalized: person.emailNormalized,
      emailStatus: person.emailStatus, emailSource: person.emailSource, companyKey: person.companyKey, seniority: person.seniority,
      city: person.city, region: person.region, country: person.country, ownerBdId: person.ownerBdId, preferredLanguage: person.preferredLanguage,
    })
    .from(person)
    .where(and(isNull(person.mergedIntoId), or(inArray(person.emailNormalized, emails), inArray(person.companyKey, keys), ...nameClauses)))
    .limit(CANDIDATE_CAP + 1);
  if (existing.length > CANDIDATE_CAP) throw new Error(`More than ${CANDIDATE_CAP} candidate persons: refusing to plan against a truncated set.`);
  return {
    ownerBdId: opts.ownerBdId,
    language: opts.language,
    companyDisplay: new Map(companies.map((c) => [c.key, c.display])),
    existing: existing as ExistingPerson[],
  };
}

export async function runRevealedLoad(contacts: readonly RevealedContact[], opts: RevealedRunOptions): Promise<RevealedRunResult> {
  if (opts.mode === "dry") {
    return db.transaction(async (tx) => {
      await tx.execute(sql`set transaction read only`);
      const plan = buildRevealedPlan(contacts, await loadContext(tx, contacts, opts));
      return { plan, outcome: "dry" as const, auditLogId: null, postconditionCreated: null };
    });
  }
  if (!isIdentityDualWriteEnabled()) throw new Error("IDENTITY_DUAL_WRITE=false: refusing to create persons while the identity layer is switched off.");
  if (!isUuid(opts.ownerBdId)) throw new Error("owner must be a bd uuid.");

  let result: Omit<RevealedRunResult, "outcome"> | null = null;
  const outcome = await runLoadTransaction<DbTransaction>(
    (fn) => db.transaction(fn),
    opts.mode === "rehearse",
    async (tx) =>
      withIdentityLock(tx, async () => {
        const plan = buildRevealedPlan(contacts, await loadContext(tx, contacts, opts));
        const refused = plan.decisions.filter((d) => d.kind === "refuse");
        if (refused.length) throw new Error(`${refused.length} contact(s) refused, all or nothing: nothing written.`);

        // Plan-local refs must never reach a uuid column: fail before writing.
        for (const p of plan.creates) if (!isUuid(p.id ?? "")) throw new Error(`Planned person id is not a uuid: ${String(p.id)}`);
        for (const f of plan.fills) if (!isUuid(f.personId)) throw new Error(`Planned fill target is not a uuid: ${f.personId}`);

        for (const batch of chunk(plan.creates, WRITE_BATCH_SIZE)) await tx.insert(person).values(batch.map((p) => ({ ...p, updatedByBdId: opts.ownerBdId })));

        const historyRowIds: Record<string, string[]> = {};
        for (const batch of chunk(plan.fills, WRITE_BATCH_SIZE)) {
          const text = (f: (typeof batch)[number], col: FillColumn) => sql`${f.set[col] ?? null}::text`;
          const values = batch.map(
            (f) => sql`(${f.personId}::uuid, ${text(f, "email")}, ${text(f, "emailNormalized")}, ${text(f, "emailStatus")}, ${text(f, "emailSource")}, ${text(f, "seniority")}, ${text(f, "city")}, ${text(f, "region")}, ${text(f, "country")}, ${f.set.ownerBdId ?? null}::uuid, ${text(f, "preferredLanguage")})`,
          );
          const blank = (col: string) => sql.raw(`btrim(coalesce(p.${col}, '')) = ''`);
          const updated = (await tx.execute(sql`
            update person as p set
              email = case when ${blank("email")} then coalesce(v.email, p.email) else p.email end,
              email_normalized = case when ${blank("email")} then coalesce(v.email_normalized, p.email_normalized) else p.email_normalized end,
              email_status = case when p.email_status = 'none' then coalesce(v.email_status, p.email_status) else p.email_status end,
              email_source = case when ${blank("email_source")} then coalesce(v.email_source, p.email_source) else p.email_source end,
              seniority = case when ${blank("seniority")} then coalesce(v.seniority, p.seniority) else p.seniority end,
              city = case when ${blank("city")} then coalesce(v.city, p.city) else p.city end,
              region = case when ${blank("region")} then coalesce(v.region, p.region) else p.region end,
              country = case when ${blank("country")} then coalesce(v.country, p.country) else p.country end,
              owner_bd_id = coalesce(p.owner_bd_id, v.owner_bd_id),
              preferred_language = case when ${blank("preferred_language")} then coalesce(v.preferred_language, p.preferred_language) else p.preferred_language end,
              updated_at = now(), updated_by_bd_id = ${opts.ownerBdId}::uuid
            from (values ${sql.join(values, sql`, `)}) as v(id, email, email_normalized, email_status, email_source, seniority, city, region, country, owner_bd_id, preferred_language)
            where p.id = v.id and p.merged_into_id is null and ${blank("email")}
            returning p.id::text as id
          `)) as unknown as { id: string }[];
          if (updated.length !== batch.length) throw new Error(`Expected to fill ${batch.length} contacts, filled ${updated.length}: an address appeared since the plan was built.`);
        }
        const historyRows = plan.fills.flatMap((f) =>
          (Object.keys(f.set) as (keyof typeof f.set)[]).map((col) => ({ personId: f.personId, property: col, oldValue: f.previous[col] ?? null, newValue: f.set[col] ?? null, changedByBdId: null, source: HISTORY_SOURCE })),
        );
        for (const batch of chunk(historyRows, WRITE_BATCH_SIZE)) {
          const rows = await tx.insert(personPropertyHistory).values(batch).returning({ id: personPropertyHistory.id, personId: personPropertyHistory.personId });
          for (const r of rows) (historyRowIds[r.personId] ??= []).push(r.id);
        }

        // Postcondition: every created row is live, unverified, owned and traceable.
        const createdIds = plan.creates.map((p) => p.id!);
        const [{ ok }] = createdIds.length
          ? ((await tx.execute(sql`
              select count(*)::int as ok from person
              where id in (${sql.join(createdIds.map((i) => sql`${i}::uuid`), sql`, `)})
                and merged_into_id is null and email_status = 'probable' and email_source = 'lusha_mcp' and profile_key is null
                and owner_bd_id = ${opts.ownerBdId}::uuid
            `)) as unknown as { ok: number }[])
          : [{ ok: 0 }];
        if (ok !== createdIds.length) throw new Error(`Postcondition failed: ${ok} of ${createdIds.length} created rows are as planned.`);

        const [audit] = await tx
          .insert(auditLog)
          .values({
            actorBdId: opts.ownerBdId,
            action: REVEALED_AUDIT_ACTION,
            metadata: {
              ...opts.spend,
              offLedger: true,
              note: "Revealed through the Lusha MCP tool, which writes no lusha_reveal row; the in-app credit caps understate spend by the credits charged.",
              emailStatus: "probable",
              emailSource: "lusha_mcp",
              createdPersonIds: createdIds,
              fills: plan.fills.map((f) => ({ personId: f.personId, set: f.set, previous: f.previous, historyRowIds: historyRowIds[f.personId] ?? [] })),
            },
          })
          .returning({ id: auditLog.id });
        result = { plan, auditLogId: audit!.id, postconditionCreated: ok };
      }),
  );
  if (!result) throw new Error("write path produced no result");
  return { ...(result as Omit<RevealedRunResult, "outcome">), outcome };
}
