/**
 * Proves the starvation fix: the sync queue loads never-synced companies first, then the least recently synced,
 * with company_key as a deterministic tiebreaker. Opt-in and fail-closed: `npm run test:db`, DATABASE_URL pointing at a
 * database whose name ends in `_e2e`. Rows are created under a per-run token and removed afterwards.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { assertScratchDatabaseUrl } from "../launch-readiness/scratchDbGuard";

assertScratchDatabaseUrl(process.env.DATABASE_URL);

const run = randomUUID().slice(0, 8);
const key = (n: string) => `zz-${run}-${n}`;

before(async () => {
  const { db } = await import("@/db");
  const { targetCompany, syncRun } = await import("@/db/schema");
  // tie-b is inserted before tie-a on purpose: heap order is then adversarial to the company_key tiebreaker.
  const names = ["never", "old", "recent", "tie-b", "tie-a", "failed-recent", "inactive-never"];
  await db.insert(targetCompany).values(
    names.map((n) => ({ companyKey: key(n), displayName: key(n), ats: "lever", config: {}, active: n !== "inactive-never" })),
  );
  const at = (iso: string) => new Date(iso);
  await db.insert(syncRun).values([
    { companyKey: key("old"), startedAt: at("2020-01-01T00:00:00Z"), status: "ok" },
    // an older run must not beat the newer one: the ordering uses max(started_at)
    { companyKey: key("recent"), startedAt: at("2019-01-01T00:00:00Z"), status: "ok" },
    { companyKey: key("recent"), startedAt: at("2030-01-01T00:00:00Z"), status: "ok" },
    { companyKey: key("tie-b"), startedAt: at("2025-06-01T00:00:00Z"), status: "ok" },
    { companyKey: key("tie-a"), startedAt: at("2025-06-01T00:00:00Z"), status: "ok" },
    // only ever failed, but attempted recently: must sort as attempted, not as never-synced
    { companyKey: key("failed-recent"), startedAt: at("2031-01-01T00:00:00Z"), status: "error", error: "boom" },
  ]);
});

after(async () => {
  const { db } = await import("@/db");
  const { targetCompany } = await import("@/db/schema");
  const { like } = await import("drizzle-orm");
  await db.delete(targetCompany).where(like(targetCompany.companyKey, `zz-${run}-%`)); // sync_run cascades
});

test("loads never-synced first, then oldest, then newest, with equal timestamps in company_key order, excluding inactive", async () => {
  const { loadActiveCompaniesStalestFirst } = await import("@/lib/hiring/sync");
  const mine = (await loadActiveCompaniesStalestFirst()).map((c) => c.companyKey).filter((k) => k.startsWith(`zz-${run}-`));
  assert.deepEqual(mine, [key("never"), key("old"), key("tie-a"), key("tie-b"), key("recent"), key("failed-recent")]);
});

// The ids below are the same order, but reached through the live wiring: swapping liveSyncAllPorts.load for an
// unordered query must fail here even though the loader itself is still correct.
test("syncAllCompanies with no overrides feeds companies to the sync in stalest-first order", async () => {
  const { syncAllCompanies } = await import("@/lib/hiring/sync");
  const seen: string[] = [];
  const out = await syncAllCompanies({
    deadlineMs: Date.now() + 600_000,
    delayMs: 0,
    syncOne: async (c) => {
      seen.push(c.companyKey);
      return { companyKey: c.companyKey, status: "ok", fetched: 0, created: 0, closed: 0 };
    },
  });
  assert.equal(out.truncated, false);
  assert.deepEqual(
    seen.filter((k) => k.startsWith(`zz-${run}-`)),
    [key("never"), key("old"), key("tie-a"), key("tie-b"), key("recent"), key("failed-recent")],
  );
});

// A sync_run write that fails (here: FK violation, the company row does not exist) must not escape syncCompany.
test("syncCompany does not throw when the sync_run write fails, on the success path and on the catch path", async () => {
  const { syncCompany } = await import("@/lib/hiring/sync");
  const { JOB_SOURCES } = await import("@/lib/hiring/registry");
  const lever = JOB_SOURCES.lever!;
  const original = lever.fetchPostings;
  const ghost = { companyKey: key("ghost"), displayName: "ghost", ats: "lever", config: {}, countryFilter: null, active: true } as never;
  const origError = console.error;
  const logged: string[] = [];
  console.error = (...a: unknown[]) => void logged.push(String(a[0]));
  try {
    lever.fetchPostings = async () => [];
    const ok = await syncCompany(ghost);
    assert.equal(ok.status, "ok");
    lever.fetchPostings = async () => {
      throw new Error("ats down");
    };
    const failed = await syncCompany(ghost);
    assert.equal(failed.status, "error");
    assert.equal(failed.error, "ats down");
    assert.equal(logged.filter((l) => l.startsWith("sync_run write failed")).length, 2);
  } finally {
    lever.fetchPostings = original;
    console.error = origError;
  }
});
