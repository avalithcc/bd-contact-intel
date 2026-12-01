/**
 * DB-backed proof that a discovery run always writes its own bookkeeping.
 *
 * THE BUG. `runDiscovery` checked its deadline only BETWEEN companies, and one
 * company can legitimately take 45s (3 slug rounds, each fetch carrying
 * `AbortSignal.timeout(15_000)`). A company that started just under the 50s
 * deadline therefore outlived the route's `maxDuration` of 60, Vercel
 * hard-killed the function, and neither the success nor the error path ever ran
 * — so the `discovery_run` row kept its insert-time values, "0 probed, 0 hits",
 * `finished_at` null, forever, while the probes it had already written were
 * real. Observed 2026-12-01: the 12:00 run probed 9 companies and found Lean
 * Tech's board, and Vercel logged "Task timed out after 60 seconds" at
 * 12:01:02.977Z. 9 of 173 runs all-time were stuck the same way, every one of
 * them a run that had real work to do.
 *
 * WHAT IS AND IS NOT COVERED HERE. The hard kill arrives from outside the
 * process, so no in-process test can reproduce it; what is testable is the
 * bound that keeps the process from reaching it. This file covers the run's
 * side of that bound — an exhausted budget still finalizes, counts honestly and
 * records nothing it did not finish. tests/unit/discoveryWithBudget.test.ts
 * covers the helper that enforces it.
 *
 * NOTHING HERE REACHES THE NETWORK, and the exact values matter for that.
 * `maxDurationMs` is 0, never 1: `deadline` is computed BEFORE the run-row
 * insert and the candidate query, so with a budget of 1ms the gate only fires
 * if at least a millisecond passes across those two round trips — and if both
 * land inside the same millisecond, `probeCompany` really fetches six ATS hosts.
 * At 0, `deadline - Date.now() <= 0` always holds, because the clock never runs
 * backwards. The other run uses `limit: 0`, which is `limit 0` in SQL and
 * returns nothing.
 *
 * SHARED-STATE CONSTRAINT: `probeCount()` counts the whole `company_probe`
 * table and the first test asserts exactly one `discovery_run` row since the
 * file started. `npm run test:db` runs files in parallel processes, so this
 * holds only while no other DB test writes `company_probe` or calls
 * `runDiscovery` — true today (nothing else touches either). A second file that
 * does will need both assertions scoped to its own key.
 *
 * Opt-in and fail-closed like the other files here (`npm run test:db`,
 * DATABASE_URL must name a `_e2e` database). Every row is created under a
 * per-run token and removed after.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { assertScratchDatabaseUrl } from "../launch-readiness/scratchDbGuard";

assertScratchDatabaseUrl(process.env.DATABASE_URL);

const token = randomUUID().slice(0, 8);
const companyKey = `zz-${token}-finalize`;
const personIds: string[] = [];
const startedAfter = new Date();

/** One eligible candidate, so the loop has something in hand to stop on. */
async function seedCandidate() {
  const { db } = await import("@/db");
  const { person } = await import("@/db/schema");
  const id = randomUUID();
  personIds.push(id);
  await db.insert(person).values({
    id,
    firstName: "P",
    lastName: "Finalize",
    company: companyKey,
    companyKey,
    companyCategory: "product_saas",
  });
}

async function runRows() {
  const { db } = await import("@/db");
  const { sql } = await import("drizzle-orm");
  return [
    ...(await db.execute<{
      finished_at: string | null;
      companies_probed: number;
      hits: number;
      status: string;
    }>(sql`
      select finished_at, companies_probed, hits, status
      from discovery_run where started_at >= ${startedAfter.toISOString()}::timestamptz
      order by started_at`)),
  ];
}

async function probeCount() {
  const { db } = await import("@/db");
  const { sql } = await import("drizzle-orm");
  const [row] = [...(await db.execute<{ n: number }>(sql`select count(*)::int as n from company_probe`))];
  return row?.n ?? 0;
}

after(async () => {
  const { db } = await import("@/db");
  const { person, discoveryRun, companyProbe } = await import("@/db/schema");
  const { inArray, gte, eq } = await import("drizzle-orm");
  if (personIds.length) await db.delete(person).where(inArray(person.id, personIds));
  await db.delete(companyProbe).where(eq(companyProbe.companyKey, companyKey));
  await db.delete(discoveryRun).where(gte(discoveryRun.startedAt, startedAfter));
  await db.$client.end();
});

test("a run whose budget is already gone still finalizes, and records nothing", async () => {
  const { runDiscovery } = await import("@/lib/hiring/discovery");
  await seedCandidate();
  const probesBefore = await probeCount();

  // 0, not 1 — see the SHARED-STATE / network note in the file header.
  const result = await runDiscovery({ limit: 1, maxDurationMs: 0 });

  assert.equal(result.outOfTime, true, "it stopped on the clock, with a candidate in hand");
  assert.equal(result.companiesProbed, 0, "a company it never probed must not be counted");
  assert.equal(result.hits, 0);
  assert.equal(result.status, "ok", "running out of time is not an error");

  const rows = await runRows();
  assert.equal(rows.length, 1);
  // THE REGRESSION: this was null, and stayed null forever.
  assert.notEqual(rows[0]?.finished_at, null, "the run must write finished_at even when the clock beat it");
  assert.equal(rows[0]?.companies_probed, 0);
  assert.equal(rows[0]?.hits, 0);

  assert.equal(
    await probeCount(),
    probesBefore,
    "an unprobed company must get no company_probe row, so the next run looks at it again",
  );
});

test("a run that ends because it had nothing left does not claim it ran out of time", async () => {
  const { runDiscovery } = await import("@/lib/hiring/discovery");
  // `limit: 0` makes the candidate query return nothing, so the loop never
  // starts — the natural ending, which must NOT be reported as a timeout.
  const result = await runDiscovery({ limit: 0, maxDurationMs: 50_000 });

  assert.equal(result.outOfTime, false);
  assert.equal(result.companiesProbed, 0);
  const rows = await runRows();
  assert.notEqual(rows[rows.length - 1]?.finished_at, null);
  assert.equal(rows[rows.length - 1]?.status, "ok");
});
