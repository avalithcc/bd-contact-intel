/**
 * Proves the description guard in sync.ts's upsert: a sync whose response carries no description (the list adapters
 * leave it undefined; a transient response may omit it) must NOT wipe the text a lazy fetch stored. A new description
 * still replaces the old one. Opt-in and fail-closed: `npm run test:db`, DATABASE_URL must name a local `_e2e` database.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { assertScratchDatabaseUrl } from "../launch-readiness/scratchDbGuard";

assertScratchDatabaseUrl(process.env.DATABASE_URL);

const run = randomUUID().slice(0, 8);
const companyKey = `zz-${run}-syncdesc`;

after(async () => {
  const { db } = await import("@/db");
  const { targetCompany } = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  await db.delete(targetCompany).where(eq(targetCompany.companyKey, companyKey));
});

async function descriptionOf(externalId: string) {
  const { db } = await import("@/db");
  const { jobPosting } = await import("@/db/schema");
  const { and, eq } = await import("drizzle-orm");
  const [row] = await db
    .select({ description: jobPosting.description })
    .from(jobPosting)
    .where(and(eq(jobPosting.companyKey, companyKey), eq(jobPosting.externalId, externalId)));
  return row.description;
}

test("a sync response with no description keeps the stored one; a new description replaces it", async () => {
  const { db } = await import("@/db");
  const { targetCompany } = await import("@/db/schema");
  const { syncCompany } = await import("@/lib/hiring/sync");
  const { JOB_SOURCES } = await import("@/lib/hiring/registry");
  const [company] = await db
    .insert(targetCompany)
    .values({ companyKey, displayName: companyKey, ats: "lever", config: {} })
    .returning();

  const lever = JOB_SOURCES.lever!;
  const original = lever.fetchPostings;
  const posting = (description?: string) => ({
    externalId: "sd-1",
    title: "Backend Engineer",
    location: "Remote",
    url: "https://example.test/sd-1",
    description,
  });
  try {
    lever.fetchPostings = async () => [posting("first text")];
    await syncCompany(company);
    assert.equal(await descriptionOf("sd-1"), "first text");

    lever.fetchPostings = async () => [posting(undefined)];
    await syncCompany(company);
    assert.equal(await descriptionOf("sd-1"), "first text", "an undefined description must not wipe the stored one");

    lever.fetchPostings = async () => [posting("second text")];
    await syncCompany(company);
    assert.equal(await descriptionOf("sd-1"), "second text");
  } finally {
    lever.fetchPostings = original;
  }
});
