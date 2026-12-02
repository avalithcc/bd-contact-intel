/**
 * DB-backed proof of fillCompanyPostingDescriptions, the only code in the lazy
 * description fetch that writes. The network is stubbed (globalThis.fetch, so the
 * real fetcher runs) and nothing here reaches Greenhouse.
 *
 * Opt-in and fail-closed like the other files here (`npm run test:db`,
 * DATABASE_URL must name a local `_e2e` database). Every row is created under a
 * per-run token and removed after.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, test } from "node:test";
import { assertScratchDatabaseUrl } from "../launch-readiness/scratchDbGuard";

assertScratchDatabaseUrl(process.env.DATABASE_URL);

const run = randomUUID().slice(0, 8);
const key = (n: string) => `zz-${run}-${n}`;
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Stubs the Greenhouse API: returns `desc-<jobId>` as escaped HTML, and records every requested url. */
function stubGreenhouse(onCall?: (jobId: string) => Promise<void>) {
  const calls: string[] = [];
  globalThis.fetch = (async (url: string | URL) => {
    const id = String(url).split("/").pop()!;
    calls.push(String(url));
    if (onCall) await onCall(id);
    return { ok: true, status: 200, json: async () => ({ content: `&lt;p&gt;desc-${id}&lt;/p&gt;` }) };
  }) as unknown as typeof fetch;
  return calls;
}

interface Seed {
  title: string;
  jobId: number;
  postedAt?: Date | null;
  firstSeen?: Date;
  closedAt?: Date | null;
  isIt?: boolean;
  description?: string | null;
}

async function seedCompany(name: string, postings: Seed[]) {
  const { db } = await import("@/db");
  const { jobPosting, targetCompany } = await import("@/db/schema");
  const companyKey = key(name);
  await db.insert(targetCompany).values({ companyKey, displayName: companyKey, ats: "greenhouse", config: {} });
  await db.insert(jobPosting).values(
    postings.map((p) => ({
      companyKey,
      externalId: String(p.jobId),
      title: p.title,
      location: "Remote",
      url: `https://job-boards.greenhouse.io/${name}/jobs/${p.jobId}`,
      postedAt: p.postedAt === undefined ? ago(1) : p.postedAt,
      firstSeen: p.firstSeen ?? new Date(),
      closedAt: p.closedAt ?? null,
      isIt: p.isIt ?? true,
      description: p.description ?? null,
    })),
  );
  return companyKey;
}

async function storedByTitle(companyKey: string) {
  const { db } = await import("@/db");
  const { jobPosting } = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  const rows = await db.select().from(jobPosting).where(eq(jobPosting.companyKey, companyKey));
  return new Map(rows.map((r) => [r.title, r.description]));
}

after(async () => {
  const { db } = await import("@/db");
  const { targetCompany } = await import("@/db/schema");
  const { like } = await import("drizzle-orm");
  await db.delete(targetCompany).where(like(targetCompany.companyKey, `zz-${run}-%`)); // job_posting cascades
});

test("persist:false fetches the text and returns it but leaves the column null", async () => {
  const k = await seedCompany("dry", [{ title: "A", jobId: 11 }]);
  const calls = stubGreenhouse();
  const { fillCompanyPostingDescriptions } = await import("@/lib/hiring/postingDescriptionFill");
  const out = await fillCompanyPostingDescriptions(k, { persist: false });
  assert.equal(calls.length, 1);
  assert.equal(out[0].description, "desc-11");
  assert.equal((await storedByTitle(k)).get("A"), null);
});

test("persist:true stores the text, and a second call makes zero network calls", async () => {
  const k = await seedCompany("store", [
    { title: "A", jobId: 21 },
    { title: "B", jobId: 22 },
  ]);
  const calls = stubGreenhouse();
  const { fillCompanyPostingDescriptions } = await import("@/lib/hiring/postingDescriptionFill");
  await fillCompanyPostingDescriptions(k);
  assert.equal(calls.length, 2);
  const stored = await storedByTitle(k);
  assert.equal(stored.get("A"), "desc-21");
  assert.equal(stored.get("B"), "desc-22");

  const again = await fillCompanyPostingDescriptions(k);
  assert.equal(calls.length, 2, "a repeat fill must not fetch again");
  assert.deepEqual(again.map((p) => p.fetched), [false, false]);
  assert.deepEqual(again.map((p) => p.description).sort(), ["desc-21", "desc-22"]);
});

test("an already stored description is returned as is, not refetched and not overwritten", async () => {
  const k = await seedCompany("kept", [
    { title: "Stored", jobId: 31, description: "hand-written", postedAt: ago(1) },
    { title: "Empty", jobId: 32, postedAt: ago(2) },
  ]);
  const calls = stubGreenhouse();
  const { fillCompanyPostingDescriptions } = await import("@/lib/hiring/postingDescriptionFill");
  const out = await fillCompanyPostingDescriptions(k);
  assert.deepEqual(calls.map((c) => c.split("/").pop()), ["32"]);
  assert.equal(out.find((p) => p.title === "Stored")!.description, "hand-written");
  assert.equal((await storedByTitle(k)).get("Stored"), "hand-written");
});

// The UPDATE's `description is null` guard only matters when someone else fills the row between our SELECT and our
// UPDATE; the stub plays that someone, writing during the "network" call.
test("the update never overwrites a description written concurrently", async () => {
  const k = await seedCompany("race", [{ title: "A", jobId: 41 }]);
  const { db } = await import("@/db");
  const { jobPosting } = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  stubGreenhouse(async () => {
    await db.update(jobPosting).set({ description: "written by someone else" }).where(eq(jobPosting.companyKey, k));
  });
  const { fillCompanyPostingDescriptions } = await import("@/lib/hiring/postingDescriptionFill");
  await fillCompanyPostingDescriptions(k);
  assert.equal((await storedByTitle(k)).get("A"), "written by someone else");
});

test("returns at most 5 postings, newest first by coalesce(posted_at, first_seen)", async () => {
  const seeds: Seed[] = [0, 1, 2, 3, 4, 5].map((i) => ({ title: `t${i}`, jobId: 500 + i, postedAt: ago(i + 1) }));
  // No posted_at: ranks by first_seen (1.5 days ago), i.e. between t0 (1 day) and t1 (2 days).
  seeds.push({ title: "nullposted", jobId: 599, postedAt: null, firstSeen: ago(1.5) });
  const k = await seedCompany("cap", seeds);
  stubGreenhouse();
  const { fillCompanyPostingDescriptions } = await import("@/lib/hiring/postingDescriptionFill");
  const out = await fillCompanyPostingDescriptions(k, { persist: false });
  assert.deepEqual(out.map((p) => p.title), ["t0", "nullposted", "t1", "t2", "t3"]);
});

test("closed, past-the-fresh-window and non-IT postings are never selected", async () => {
  const k = await seedCompany("excluded", [
    { title: "live", jobId: 61 },
    { title: "closed", jobId: 62, closedAt: ago(1) },
    { title: "stale", jobId: 63, postedAt: ago(60), firstSeen: ago(60) },
    { title: "not-it", jobId: 64, isIt: false },
  ]);
  const calls = stubGreenhouse();
  const { fillCompanyPostingDescriptions } = await import("@/lib/hiring/postingDescriptionFill");
  const out = await fillCompanyPostingDescriptions(k, { persist: false });
  assert.deepEqual(out.map((p) => p.title), ["live"]);
  assert.equal(calls.length, 1);
});

test("another company's postings are never returned", async () => {
  const mine = await seedCompany("mine", [{ title: "mine", jobId: 71 }]);
  await seedCompany("theirs", [{ title: "theirs", jobId: 72 }]);
  stubGreenhouse();
  const { fillCompanyPostingDescriptions } = await import("@/lib/hiring/postingDescriptionFill");
  const out = await fillCompanyPostingDescriptions(mine, { persist: false });
  assert.deepEqual(out.map((p) => p.title), ["mine"]);
});

test("a failed write is logged and the fetched texts are still returned", async () => {
  const k = await seedCompany("writefail", [{ title: "A", jobId: 81 }]);
  stubGreenhouse();
  const { db } = await import("@/db");
  const { fillCompanyPostingDescriptions } = await import("@/lib/hiring/postingDescriptionFill");
  const realExecute = db.execute;
  const origError = console.error;
  const logged: string[] = [];
  console.error = (...a: unknown[]) => void logged.push(String(a[0]));
  db.execute = (async () => {
    throw new Error("write down");
  }) as unknown as typeof db.execute;
  try {
    const out = await fillCompanyPostingDescriptions(k);
    assert.equal(out[0].description, "desc-81");
    assert.equal(logged.filter((l) => l.startsWith("job_posting description write failed")).length, 1);
  } finally {
    db.execute = realExecute;
    console.error = origError;
  }
});
