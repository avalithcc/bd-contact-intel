import { and, eq, getTableColumns, inArray, isNull, max, notInArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  jobPosting,
  syncRun,
  targetCompany,
  type TargetCompany,
} from "@/db/schema";
import { runSyncQueue, type SyncAllResult, type SyncQueueOptions } from "./syncQueue";
import { JOB_SOURCES } from "./registry";
import type { AtsKey } from "./registry";
import { isItPosting } from "./classify";
import { classifyMarket, isMiamiArea, isOffshoreHub } from "./markets";

export interface SyncResult {
  companyKey: string;
  status: "ok" | "error";
  fetched: number;
  created: number;
  closed: number;
  error?: string;
}

// Bookkeeping must never abort the run: syncCompany's "never throws" contract
// (which syncAllCompanies relies on) includes this write, on both the success
// and the catch path. Losing one sync_run row is strictly better than losing
// the remaining companies and the truncation report.
async function recordSyncRun(
  companyKey: string,
  startedAt: Date,
  result: Omit<SyncResult, "companyKey">,
): Promise<void> {
  try {
    await db.insert(syncRun).values({
      companyKey,
      startedAt,
      finishedAt: new Date(),
      status: result.status,
      fetched: result.fetched,
      created: result.created,
      closed: result.closed,
      error: result.error ?? null,
    });
  } catch (err) {
    console.error(`sync_run write failed for ${companyKey}`, err);
  }
}

/**
 * Sync one target company: fetch postings from its ATS, classify each into
 * IT/non-IT, a market bucket, the Miami sub-flag and the offshore-hub
 * sub-flag, upsert ALL of them, and close postings no longer seen. Idempotent
 * and safe to re-run — never
 * throws; failures are
 * captured in the returned result and in a sync_run row so one company's
 * failure doesn't affect the others (see syncAllCompanies).
 *
 * Previously this filtered postings by `company.countryFilter` (see
 * countryFilter.ts) and silently DROPPED anything that didn't match — a US
 * opening at an Argentina-flagged company was lost at import and
 * unrecoverable. `country_filter` is now deprecated (see the comment on
 * target_company.countryFilter in src/db/schema.ts) and ignored here: every
 * posting the ATS returns is stored, tagged with its `market` (see
 * src/lib/hiring/markets.ts) so the UI can filter by market instead of the
 * pipeline silently discarding data at import time.
 */
export async function syncCompany(company: TargetCompany): Promise<SyncResult> {
  const startedAt = new Date();
  const source = JOB_SOURCES[company.ats as AtsKey];

  if (!source) {
    const error = `No adapter registered for ats "${company.ats}"`;
    await recordSyncRun(company.companyKey, startedAt, {
      status: "error",
      fetched: 0,
      created: 0,
      closed: 0,
      error,
    });
    return { companyKey: company.companyKey, status: "error", fetched: 0, created: 0, closed: 0, error };
  }

  try {
    const raw = await source.fetchPostings(company.config);
    // Every externalId the ATS returned this run. Closing is keyed off this
    // set (see below) — with no country filter left to drop postings before
    // insert, this is now also exactly the set of postings upserted.
    const seenExternalIds = new Set(raw.map((p) => p.externalId));

    let created = 0;
    if (raw.length) {
      const externalIds = raw.map((p) => p.externalId);
      const existing = await db
        .select({ externalId: jobPosting.externalId })
        .from(jobPosting)
        .where(
          and(
            eq(jobPosting.companyKey, company.companyKey),
            inArray(jobPosting.externalId, externalIds),
          ),
        );
      const existingIds = new Set(existing.map((e) => e.externalId));
      created = raw.filter((p) => !existingIds.has(p.externalId)).length;

      const rows = raw.map((p) => ({
        companyKey: company.companyKey,
        externalId: p.externalId,
        title: p.title,
        location: p.location,
        url: p.url,
        department: p.department ?? null,
        postedAt: p.postedAt ?? null,
        description: p.description ?? null,
        isIt: isItPosting(p.title),
        market: classifyMarket(p.location),
        isMiami: isMiamiArea(p.location),
        isOffshoreHub: isOffshoreHub(p.location),
        lastSeen: startedAt,
      }));

      await db
        .insert(jobPosting)
        .values(rows)
        .onConflictDoUpdate({
          target: [jobPosting.companyKey, jobPosting.externalId],
          set: {
            title: sql`excluded.title`,
            location: sql`excluded.location`,
            url: sql`excluded.url`,
            department: sql`excluded.department`,
            postedAt: sql`excluded.posted_at`,
            // Not plain excluded.*: a transient response that omits the
            // description would otherwise wipe one we already had, and that
            // loss would be silent and undetectable later.
            description: sql`coalesce(excluded.description, job_posting.description)`,
            isIt: sql`excluded.is_it`,
            market: sql`excluded.market`,
            isMiami: sql`excluded.is_miami`,
            isOffshoreHub: sql`excluded.is_offshore_hub`,
            lastSeen: sql`excluded.last_seen`,
            // A posting that reappears after being marked closed is reopened.
            closedAt: sql`null`,
          },
        });
    }

    // Closing is keyed off `seenExternalIds` (the raw ATS response) — an
    // empty raw response is almost always a transient fetch problem on the
    // ATS side rather than "this company closed every posting", so we never
    // close anything in that case — doing so would mass-close every open
    // posting for the company.
    let closedCount = 0;
    let note: string | undefined;
    if (raw.length === 0) {
      note = "empty response — closing skipped";
    } else {
      const closedRows = await db
        .update(jobPosting)
        .set({ closedAt: startedAt })
        .where(
          and(
            eq(jobPosting.companyKey, company.companyKey),
            isNull(jobPosting.closedAt),
            notInArray(jobPosting.externalId, [...seenExternalIds]),
          ),
        )
        .returning({ id: jobPosting.id });
      closedCount = closedRows.length;
    }

    const result: SyncResult = {
      companyKey: company.companyKey,
      status: "ok",
      fetched: raw.length,
      created,
      closed: closedCount,
      ...(note ? { error: note } : {}),
    };
    await recordSyncRun(company.companyKey, startedAt, result);
    return result;
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await recordSyncRun(company.companyKey, startedAt, {
      status: "error",
      fetched: 0,
      created: 0,
      closed: 0,
      error,
    });
    return { companyKey: company.companyKey, status: "error", fetched: 0, created: 0, closed: 0, error };
  }
}

/**
 * Active companies, least recently synced first, never-synced before that.
 *
 * THE ORDER BY IS THE FIX for a starvation bug: this used to have none, so
 * Postgres returned roughly insertion order and the newest companies were
 * always last. The run is hard-killed at the route's 300s wall, so the same 19
 * companies (brex, checkr, sardine, ...) were never synced, not once. Do not
 * "simplify" it away. The company_key tiebreaker makes the order deterministic
 * so a truncated run resumes predictably instead of reshuffling companies
 * that share a timestamp.
 *
 * The order is by last ATTEMPT (max(started_at) over every sync_run row,
 * whatever its status), deliberately not last success. Filtering to status =
 * 'ok' would sort a permanently failing company first forever and starve
 * everything behind it: the same bug again.
 */
export async function loadActiveCompaniesStalestFirst(): Promise<TargetCompany[]> {
  const last = db
    .select({ s_company_key: syncRun.companyKey, s_last_at: max(syncRun.startedAt).as("s_last_at") })
    .from(syncRun)
    .groupBy(syncRun.companyKey)
    .as("s");
  return db
    .select(getTableColumns(targetCompany))
    .from(targetCompany)
    .leftJoin(last, eq(last.s_company_key, targetCompany.companyKey))
    .where(eq(targetCompany.active, true))
    .orderBy(sql`${last.s_last_at} asc nulls first`, targetCompany.companyKey);
}

export interface SyncAllPorts {
  load: () => Promise<TargetCompany[]>;
  syncOne: (company: TargetCompany) => Promise<SyncResult>;
}

export const liveSyncAllPorts: SyncAllPorts = {
  load: loadActiveCompaniesStalestFirst,
  syncOne: syncCompany,
};

/**
 * Sync active target companies, stalest first, sequentially, stopping before
 * the first company that would START after the deadline. A single company's
 * failure is recorded and skipped (syncCompany never throws).
 */
export async function syncAllCompanies(
  opts: Omit<SyncQueueOptions<TargetCompany, SyncResult>, "load" | "syncOne"> & Partial<SyncAllPorts> = {},
): Promise<SyncAllResult<SyncResult>> {
  return runSyncQueue({ ...liveSyncAllPorts, ...opts });
}

export { ATS_SYNC_BUDGET_MS, SYNC_DELAY_MS } from "./syncQueue";
export type { SyncAllResult } from "./syncQueue";
