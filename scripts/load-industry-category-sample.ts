/**
 * Gated write: give a `company_category` row to a SAMPLE of the unclassified companies that hold a mailable leader,
 * where the company's stored LinkedIn industry maps cleanly to an ELIGIBLE category (src/lib/companies/industryCategory.ts).
 *
 * Frame: a company_key with NO `company_category` row, at least one live person who is a leader (LEADERSHIP_ROLE_GROUPS)
 * with a verified or probable email, key length >= 3, whose industry resolves to a `category` outcome that is not in
 * EXCLUDED_CATEGORIES. `ambiguous` and `unmapped` industries are never written; excluded-category mappings are not part
 * of this sample either.
 *
 * Sample: the first SAMPLE_SIZE (150) frame keys ordered by md5(company_key), then key. Reproducible, not random().
 * The industry mix of the sample is printed next to the frame's so a skew is visible.
 *
 * Refusal: only a missing row or an `unclassified` one is writable. If a sampled key GAINED a real category since the
 * frame was read, it is skipped, counted and printed, never overwritten (planSampleWrites, plus a `where category =
 * 'unclassified'` guard on the upsert itself; if the guard drops a row the plan wanted, the transaction throws and
 * nothing is written).
 *
 * DROPPED, DISAGREES: a key with ANY person/contact copy already holding a real category is removed from the writes
 * before the upsert (planSampleWrites, `blocked`). The probe-pool gate is `not bool_and(coalesce(category,
 * 'unclassified') in (<excluded>))` over a company's copies: a company holding `software_services` x1 and NULL x3 is
 * outside the pool, and writing an eligible category onto the 3 free copies would flip it into the pool, a competitor
 * silently probe-able. Whatever the blocked category is, the data is inconsistent; a human looks. Printed on its own
 * line and recorded in the audit metadata as `droppedDisagreeing`.
 *
 * THE DENORMALISED COPIES ARE THE MECHANISM. getCandidateCompanies (src/lib/hiring/discovery.ts) builds its pool from
 * person and contact and their own company_category columns; it never reads the company_category table. A lookup row
 * whose copies were not updated changes nothing for discovery. So the dry run reports, per sampled key, how many
 * person/contact rows the update would touch; a key with none is UNTOUCHABLE, and after --execute a key whose lookup
 * row was written but whose update touched 0 rows is printed as WRITTEN BUT INVISIBLE (and recorded in the audit row).
 * A copy already holding a real category is never overwritten (see DROPPED above). Target companies
 * (never probed whatever their category) are dropped from the frame, so the yield denominator is honest.
 *
 * Execute: ONE transaction. Upsert company_category on its PK `key`, then the denormalised copies person.company_category
 * and contact.company_category (null/unclassified only), then ONE audit_log row (action `load_industry_category_sample`).
 * Each table is ONE statement that locks (`for update`), captures the prior value, updates and returns both, so the
 * rows recorded are exactly the rows touched, even under a concurrent writer. The audit metadata holds `changes`
 * [{key, from, to}], `copiesTouched` {person: [{id, was}], contact: [{id, was}]} (row ids only, no names), the skips,
 * the drops, the mix and the copy counts.
 *
 * Revert (row-exact), with <audit id> from the script output:
 *   -- rows the run INSERTED (from is null):
 *   delete from company_category cc
 *   using audit_log a, jsonb_to_recordset(a.metadata->'changes') as c(key text, "from" text, "to" text)
 *   where a.id = '<audit id>' and cc.key = c.key and c."from" is null and cc.category = c."to";
 *   -- rows the run UPDATED from 'unclassified':
 *   update company_category cc set category = c."from", updated_at = now()
 *   from audit_log a, jsonb_to_recordset(a.metadata->'changes') as c(key text, "from" text, "to" text)
 *   where a.id = '<audit id>' and cc.key = c.key and c."from" is not null and cc.category = c."to";
 *   -- denormalised copies: restore each recorded row id to its recorded `was` (NULL or 'unclassified', which are not
 *   -- interchangeable), but only while the row still holds the category THIS run wrote for its key. A row someone
 *   -- reclassified after the run keeps its newer value. The statements are independent of each other.
 *   update person p set company_category = r.was
 *   from audit_log a,
 *        jsonb_to_recordset(a.metadata->'copiesTouched'->'person') as r(id uuid, was text),
 *        jsonb_to_recordset(a.metadata->'changes') as c(key text, "from" text, "to" text)
 *   where a.id = '<audit id>' and p.id = r.id and p.company_key = c.key and p.company_category = c."to";
 *   -- Same for `contact` with `copiesTouched'->'contact'`. No `merged_into_id` clause: the ids are exact, and a
 *   -- person merged after the run should still be restored (contact has no such column anyway).
 *
 * Usage (dry run is the default and opens a READ ONLY transaction):
 *   npx tsx --env-file=.env scripts/load-industry-category-sample.ts
 *   npx tsx --env-file=.env scripts/load-industry-category-sample.ts --execute --actor=<bd uuid> [--precedent-only]
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { auditLog, companyCategory } from "@/db/schema";
import { EXCLUDED_CATEGORIES } from "@/lib/hiring/discovery";
import { LEADERSHIP_ROLE_GROUPS } from "@/lib/hiring/leadership";
import { planIndustryMapping, resolveIndustry } from "@/lib/companies/industryCategory";
import { SAMPLE_SIZE, industryMix, planCopies, planSampleWrites, selectSample, writtenButInvisible, type CopyCounts } from "@/lib/companies/industryCategorySample";

const AUDIT_ACTION = "load_industry_category_sample";

function parseArgs(argv: string[]) {
  let execute = false;
  let actor: string | null = null;
  let list = false;
  let precedentOnly = false;
  for (const arg of argv) {
    if (arg === "--execute") execute = true;
    else if (arg === "--list") list = true;
    else if (arg === "--precedent-only") precedentOnly = true;
    else if (arg.startsWith("--actor=")) actor = arg.slice("--actor=".length);
    else throw new Error(`Unknown argument: ${arg}. Valid: --execute, --actor=<bd id>, --list, --precedent-only`);
  }
  if (execute && !actor) throw new Error("--execute requires --actor=<bd id> for the audit log");
  if (actor !== null && !UUID.test(actor)) throw new Error(`--actor must be a uuid, got "${actor}"`);
  return { execute, actor, list, precedentOnly };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function readFrame(tx: Tx) {
  const roles = sql.join(LEADERSHIP_ROLE_GROUPS.map((g) => sql`${g}`), sql`, `);
  const rows = Array.from(
    await tx.execute<{ company_key: string; industry: string | null; is_target: boolean }>(sql`
      select p.company_key, max(c.industry) as industry,
             bool_or(exists (select 1 from target_company tc where tc.company_key = p.company_key)) as is_target
      from person p
      left join company_category cc on cc.key = p.company_key
      left join company c on c.company_key = p.company_key
      where p.merged_into_id is null and cc.key is null
        and p.email_status in ('verified', 'probable')
        and p.role_group in (${roles})
        and length(p.company_key) >= 3
      group by p.company_key
    `),
  );
  return rows.map((r) => ({ companyKey: r.company_key, industry: r.industry, isTarget: r.is_target === true }));
}

async function currentCategories(tx: Tx, keys: string[]): Promise<Map<string, string>> {
  if (keys.length === 0) return new Map();
  const rows = Array.from(
    await tx.execute<{ key: string; category: string }>(sql`
      select key, category from company_category where key in (${sql.join(keys.map((k) => sql`${k}`), sql`, `)})
    `),
  );
  return new Map(rows.map((r) => [r.key, r.category]));
}

const FREE = (col: ReturnType<typeof sql.raw>) => sql`(${col} is null or ${col} = 'unclassified')`;

/** One grouped read per table over the sampled keys: how many copies discovery would see as free vs already decided. */
async function copyCounts(tx: Tx, keys: string[]): Promise<Map<string, CopyCounts>> {
  const out = new Map<string, CopyCounts>();
  if (keys.length === 0) return out;
  const list = sql.join(keys.map((k) => sql`${k}`), sql`, `);
  const col = sql.raw("t.company_category");
  for (const table of ["person", "contact"] as const) {
    // person: the pool reads non-merged rows only (getCandidateCompanies); contact has no such filter.
    const live = table === "person" ? sql`and t.merged_into_id is null` : sql``;
    const rows = Array.from(
      await tx.execute<{ k: string; free: number | string; blocked: number | string }>(sql`
        select t.company_key as k,
               count(*) filter (where ${FREE(col)}) as free,
               count(*) filter (where not ${FREE(col)}) as blocked
        from ${sql.raw(table)} t
        where t.company_key in (${list}) ${live}
        group by 1
      `),
    );
    for (const r of rows) {
      const c = out.get(r.k) ?? { personFree: 0, personBlocked: 0, contactFree: 0, contactBlocked: 0 };
      if (table === "person") { c.personFree = Number(r.free); c.personBlocked = Number(r.blocked); }
      else { c.contactFree = Number(r.free); c.contactBlocked = Number(r.blocked); }
      out.set(r.k, c);
    }
  }
  return out;
}

async function main() {
  const { execute, actor, list, precedentOnly } = parseArgs(process.argv.slice(2));
  if (execute) {
    // Fail before any write: a missing bd row would otherwise surface at the audit_log insert, after the upsert.
    const known = Array.from(await db.execute<{ one: number }>(sql`select 1 as one from bd where id = ${actor}::uuid`));
    if (known.length === 0) throw new Error(`--actor ${actor} is not a bd row. Nothing written.`);
  }

  const result = await db.transaction(async (tx) => {
    if (!execute) await tx.execute(sql`set transaction read only`);

    const rows = await readFrame(tx);
    const outcomes = planIndustryMapping(rows, EXCLUDED_CATEGORIES);
    const targetKeys = new Set(rows.filter((r) => r.isTarget).map((r) => r.companyKey));
    const tally = { eligible: 0, eligibleTarget: 0, excluded: 0, ambiguous: 0, noIndustry: 0, unknown: 0 };
    for (const o of outcomes) {
      if (o.outcome === "write") {
        if (o.excluded) tally.excluded += 1;
        else if (targetKeys.has(o.companyKey)) tally.eligibleTarget += 1;
        else tally.eligible += 1;
      } else if (o.outcome === "needs_decision") tally.ambiguous += 1;
      else tally[o.reason === "no_industry" ? "noIndustry" : "unknown"] += 1;
    }
    const { frame, sample } = selectSample(rows, EXCLUDED_CATEGORIES, SAMPLE_SIZE);
    const current = await currentCategories(tx, sample.map((s) => s.companyKey));
    const counts = await copyCounts(tx, sample.map((s) => s.companyKey));
    const { writes, skipped, blocked, heldJudgement } = planSampleWrites(sample, current, counts, precedentOnly);
    const mix = industryMix(sample, frame);
    const copies = planCopies(writes, counts);
    // `planSampleWrites` drops every key with a blocked copy, so this is structurally empty. Assert it HERE, inside
    // the transaction and before any write: a planner regression that let a disagreeing key through would otherwise
    // write an eligible category onto that company's free copies, flip the probe-pool `bool_and` and expose a
    // competitor the `software_services` screen was hiding. Throwing here rolls back; throwing after the commit
    // would only report the exposure that already landed.
    if (copies.disagreeing.length > 0) {
      throw new Error(`BUG: ${copies.disagreeing.length} planned writes still have a blocked copy. Nothing written.`);
    }

    let audited: string | null = null;
    let invisible: string[] = [];
    const touchedTotals = { person: 0, contact: 0 };
    const copiesTouched: Record<"person" | "contact", { id: string; was: string | null }[]> = { person: [], contact: [] };
    if (execute && writes.length > 0) {
      const written = await tx
        .insert(companyCategory)
        .values(writes.map((w) => ({ key: w.key, category: w.to })))
        .onConflictDoUpdate({
          target: companyCategory.key,
          set: { category: sql`excluded.category`, updatedAt: sql`now()` },
          setWhere: sql`${companyCategory.category} = 'unclassified'`,
        })
        .returning({ key: companyCategory.key });
      if (written.length !== writes.length) {
        throw new Error(`upsert wrote ${written.length} rows but the plan had ${writes.length}: a key changed mid-run. Nothing written.`);
      }

      // The denormalized copies are what getCandidateCompanies reads (it never reads the lookup table), so this update
      // IS the mechanism. Only null/'unclassified' copies are written; one already holding a real category is left
      // alone and counted. `is distinct from` is the convention of scripts/load-target-company-categories.ts.
      const tuples = sql.join(writes.map((w) => sql`(${w.key}::text, ${w.to}::text)`), sql`, `);
      const keyList = sql.join(writes.map((w) => sql`${w.key}`), sql`, `);
      const touched = new Map<string, number>();
      // Per table ONE statement: lock the free copies (`for update`), capture what they held, update exactly those
      // rows and return both. NULL (never classified) and 'unclassified' are not the same fact and Postgres 17 has
      // no `RETURNING OLD`, so the prior value is read from the locked `prior_copy` CTE. The captured set and the
      // updated set are the same rows: a concurrent writer waits on the lock instead of drifting between statements.
      // The CTE is NOT named `old`: that is a reserved word in Postgres 18, which would break this on an upgrade.
      for (const table of ["person", "contact"] as const) {
        const live = table === "person" ? sql`and t.merged_into_id is null` : sql``;
        const col = sql.raw("t.company_category");
        const rowsTouched = Array.from(
          await tx.execute<{ k: string; id: string; was: string | null }>(sql`
            with prior_copy as (
              select t.id, t.company_category as was
              from ${sql.raw(table)} t
              where t.company_key in (${keyList}) and ${FREE(col)} ${live}
              for update
            ), upd_copy as (
              update ${sql.raw(table)} t set company_category = v.category
              from prior_copy, (values ${tuples}) as v(key, category)
              where t.id = prior_copy.id and t.company_key = v.key and t.company_category is distinct from v.category
              returning t.id, t.company_key as k
            )
            select upd_copy.k, upd_copy.id::text as id, prior_copy.was
            from upd_copy join prior_copy on prior_copy.id = upd_copy.id
          `),
        );
        for (const u of rowsTouched) {
          touched.set(u.k, (touched.get(u.k) ?? 0) + 1);
          copiesTouched[table].push({ id: u.id, was: u.was });
        }
        touchedTotals[table] = rowsTouched.length;
      }

      // `copyCounts` read the copies WITHOUT a lock and the statements above lock only the FREE rows, so a copy that
      // became non-free in between was neither checked nor locked. That is a live window, not a theoretical one:
      // src/lib/queries.ts upserts `excluded.company_category` onto contact and src/lib/identity/merge.ts carries a
      // category across a merge. Re-read every copy of every written key here, after the writes and inside the
      // transaction: a non-free copy that disagrees with what this run wrote for its key means an eligible category
      // just landed beside an excluded one, which is precisely what flips the probe pool's `bool_and` and exposes a
      // competitor the `software_services` screen was hiding. Throwing rolls the whole run back, writes included.
      // A writer that commits AFTER this select is a reclassification after the run, not a hazard this script made.
      const disagreeingNow = Array.from(
        await tx.execute<{ key: string; cat: string; wanted: string }>(sql`
          with want as (select * from (values ${tuples}) as v(key, category)),
          copies as (
            select company_key as key, company_category as cat
            from person where company_key in (${keyList}) and merged_into_id is null
            union all
            select company_key as key, company_category as cat
            from contact where company_key in (${keyList})
          )
          select c.key, c.cat, w.category as wanted
          from copies c join want w on w.key = c.key
          where not ${FREE(sql.raw("c.cat"))} and c.cat is distinct from w.category
        `),
      );
      if (disagreeingNow.length > 0) {
        const first = disagreeingNow[0];
        throw new Error(
          `RACE: ${disagreeingNow.length} copy(ies) of a written key hold a category this run did not write ` +
            `(one holds ${first.cat} where the run wrote ${first.wanted}). Rolled back, nothing written.`,
        );
      }

      invisible = writtenButInvisible(writes, touched);

      const [row] = await tx
        .insert(auditLog)
        .values({
          actorBdId: actor!,
          action: AUDIT_ACTION,
          metadata: {
            sampleSize: SAMPLE_SIZE,
            frame: frame.length,
            written: writes.length,
            skippedGainedCategory: skipped,
            droppedDisagreeing: blocked,
            precedentOnly,
            heldJudgement: heldJudgement.map((h) => ({ key: h.key, wanted: h.wanted })),
            copiesUpdated: touchedTotals,
            writtenButInvisible: invisible,
            copiesHoldingARealCategory: copies.disagreeing,
            // Exactly the rows the run updated and what each held before (NULL or 'unclassified'); the revert SQL
            // in the header restores by these ids.
            copiesTouched,
            industryMix: mix.map((m) => ({ industry: m.industry, frame: m.frame, sample: m.sample })),
            changes: writes.map((w) => ({ key: w.key, from: w.from, to: w.to })),
          },
        })
        .returning({ id: auditLog.id });
      audited = row.id;
    }
    return { rows: rows.length, tally, frame, sample, writes, skipped, blocked, heldJudgement, mix, copies, invisible, touchedTotals, audited };
  });

  const r = result;
  console.log(`unclassified companies with a mailable leader: ${r.rows}`);
  console.log(`  category, eligible, not a target company (the frame): ${r.tally.eligible}`);
  console.log(`  category, eligible but a target company (dropped):    ${r.tally.eligibleTarget}`);
  console.log(`  category, EXCLUDED (not sampled):                     ${r.tally.excluded}`);
  console.log(`  ambiguous (never written):                            ${r.tally.ambiguous}`);
  console.log(`  unmapped, no industry:                                ${r.tally.noIndustry}`);
  console.log(`  unmapped, unknown industry:                           ${r.tally.unknown}`);
  console.log(`\nsample: first ${r.sample.length} of ${r.frame.length} by md5(company_key)`);
  const perCategory = new Map<string, number>();
  for (const w of r.writes) perCategory.set(w.to, (perCategory.get(w.to) ?? 0) + 1);
  console.log("sample by category: " + [...perCategory].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c}=${n}`).join(", "));
  console.log(`writable now: ${r.writes.length} (${r.writes.filter((w) => w.from === null).length} inserts, ${r.writes.filter((w) => w.from !== null).length} updates from unclassified)`);
  console.log(`skipped, gained a real category since the frame was read: ${r.skipped.length}`);
  for (const s of r.skipped) console.log(`  SKIPPED "${s.key}": has ${s.current}, sample wanted ${s.wanted}`);
  console.log(`DROPPED, a person/contact copy already holds a real category (inconsistent data, a human looks): ${r.blocked.length}`);
  if (precedentOnly) {
    console.log(`HELD BACK, --precedent-only: the category came from judgement, not precedent: ${r.heldJudgement.length}`);
  }
  for (const b of r.blocked) console.log(`  DISAGREES "${b.key}": ${b.blockedCopies} copy(ies) held, sample wanted ${b.wanted}`);
  console.log(`\ndenormalised copies ${execute ? "(planned)" : "that would be written"}: person ${r.copies.personTouch}, contact ${r.copies.contactTouch}`);
  console.log(`keys with NO touchable person/contact row (lookup row would never reach the probe pool): ${r.copies.untouchable.length}`);
  for (const k of r.copies.untouchable) console.log(`  UNTOUCHABLE "${k}"`);
  if (execute) {
    console.log(`copies actually updated: person ${r.touchedTotals.person}, contact ${r.touchedTotals.contact}`);
    console.log(`WRITTEN BUT INVISIBLE (lookup row written, 0 copies updated): ${r.invisible.length}`);
    for (const k of r.invisible) console.log(`  INVISIBLE "${k}"`);
  }
  if (list) {
    // stdout only. Never redirect to a file or commit: the repo is public and these are real company names.
    console.log("\nsampled companies: key | stored industry | assigned category | basis | outcome");
    const writing = new Set(r.writes.map((w) => w.key));
    const dropped = new Set(r.blocked.map((b) => b.key));
    for (const s of r.sample) {
      const res = resolveIndustry(s.industry);
      const basis = res.kind === "category" ? res.basis : "?";
      const outcome = writing.has(s.companyKey) ? "write" : dropped.has(s.companyKey) ? "DROPPED(disagrees)" : "skipped";
      console.log(`${s.companyKey} | ${s.industry} | ${s.category} | ${basis} | ${outcome}`);
    }
  }
  console.log("\nindustry mix: frame | sample | expected | z   (* = |z| >= 2.5)");
  for (const m of r.mix) {
    console.log(`${String(m.frame).padStart(4)} ${String(m.sample).padStart(4)} ${m.expected.toFixed(1).padStart(6)} ${m.z.toFixed(2).padStart(6)}${m.flagged ? " *" : "  "} ${m.industry}`);
  }
  console.log(`  flagged industries: ${r.mix.filter((m) => m.flagged).length} of ${r.mix.length}`);
  if (!execute) console.log("\nDRY RUN: nothing written (read only transaction). Re-run with --execute --actor=<bd id>.");
  else console.log(r.audited ? `\nWROTE ${r.writes.length} company_category rows and 1 audit_log row ${r.audited}.` : "\nNothing to write.");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
