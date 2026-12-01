/**
 * DB-backed proof of the pool `getCandidateCompanies` builds. The function
 * read `from contact` alone until 2026-12-01; `contact` stopped growing on
 * 2026-11-05, so a company whose people arrived through "Nuevo contacto"
 * could never be probed. The pool is now the union of `contact` and `person`,
 * which is easy to get wrong in four separate ways — each one is a test here:
 *
 *  1. a company that exists only on `person` IS a candidate (the fix);
 *  2. a company that exists only on `contact` is STILL a candidate (swapping
 *     one table for the other would have traded one blindness for another —
 *     193 keys live only on `contact`);
 *  3. the people count is the per-table MAXIMUM, not the sum: `person` is the
 *     migration of `contact` plus everything since, so 99.5% of contact rows
 *     have a twin, and summing would nearly double every long-standing
 *     company and push it up the ORDER BY;
 *  4. a `person` row that lost a merge does not keep a company in the queue,
 *     the same `merged_into_id is null` filter every other read applies.
 *
 * Plus the category exclusion, which must look at rows from both tables before
 * deciding a company is exclusively low-signal — `having not bool_and(...)`,
 * replacing a `min()` that was alphabetical and therefore dropped a company
 * whose good category happened to sort after an excluded one.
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

const run = randomUUID().slice(0, 8);
const key = (name: string) => `zz-${run}-${name}`;
const companyKeys: string[] = [];
const bdIds: string[] = [];
const personIds: string[] = [];

// getCandidateCompanies orders never-probed companies first and then by
// density, and applies the LIMIT in SQL. These fixtures hold 1-4 people, so
// any realistic limit would sort them below whatever else the scratch
// database happens to contain. The limit is therefore set past any plausible
// row count and the result filtered by this run's prefix.
const ALL = 1_000_000;

async function pool() {
  const { getCandidateCompanies } = await import("@/lib/hiring/discovery");
  const rows = await getCandidateCompanies(ALL);
  // `companyKey`, camelCase: the row shape is mapped out of the snake_case
  // query before it is returned, and matching on `company_key` here would
  // silently find nothing and pass every assertion below.
  return new Map(rows.filter((r) => r.companyKey.startsWith(`zz-${run}-`)).map((r) => [r.companyKey, r]));
}

/** A BD to own `contact` rows, which require one (contact is private per BD). */
async function mkBd() {
  const { db } = await import("@/db");
  const { bd } = await import("@/db/schema");
  const id = randomUUID();
  bdIds.push(id);
  await db.insert(bd).values({ id, name: `zz-${run}`, email: `zz-${run}-${id.slice(0, 8)}@example.test` });
  return id;
}

/** Legacy `contact` rows at `companyKey`. `profileKey` is NOT NULL and unique per BD. */
async function mkContacts(bdId: string, companyKey: string, n: number, category: string | null, spelling?: string) {
  const { db } = await import("@/db");
  const { contact } = await import("@/db/schema");
  if (!companyKeys.includes(companyKey)) companyKeys.push(companyKey);
  await db.insert(contact).values(
    Array.from({ length: n }, (_, i) => ({
      bdId,
      profileKey: `${companyKey}-c${i}`,
      firstName: "C",
      lastName: `${i}`,
      company: spelling ?? companyKey,
      companyKey,
      companyCategory: category,
    })),
  );
}

/** `person` rows at `companyKey`. `mergedAway` models the loser of a merge. */
async function mkPeople(
  companyKey: string,
  n: number,
  category: string | null,
  opts: { spelling?: string; mergedAway?: boolean } = {},
) {
  const { db } = await import("@/db");
  const { person } = await import("@/db/schema");
  if (!companyKeys.includes(companyKey)) companyKeys.push(companyKey);
  const ids = Array.from({ length: n }, () => randomUUID());
  personIds.push(...ids);
  await db.insert(person).values(
    ids.map((id, i) => ({
      id,
      firstName: "P",
      lastName: `${i}`,
      company: opts.spelling ?? companyKey,
      companyKey,
      companyCategory: category,
      // A merge loser points at another row; pointing at itself is enough to
      // make it non-null, and nothing in this query follows the pointer.
      mergedIntoId: opts.mergedAway ? id : null,
    })),
  );
  return ids;
}

after(async () => {
  const { db } = await import("@/db");
  const { bd, person } = await import("@/db/schema");
  const { inArray } = await import("drizzle-orm");
  // person first: it has no FK to bd's cascade path for these rows.
  if (personIds.length) await db.delete(person).where(inArray(person.id, personIds));
  if (bdIds.length) await db.delete(bd).where(inArray(bd.id, bdIds)); // contact rows cascade
  await db.$client.end();
});

test("a company whose people live only in `person` is a candidate", async () => {
  const k = key("person-only");
  await mkPeople(k, 2, "product_saas");

  const found = (await pool()).get(k);
  assert.ok(found, "a person-only company must reach the probe queue — this is the whole point of the union");
  assert.equal(found.contactCount, 2);
  assert.equal(found.displayName, k);
});

test("a company whose people live only in `contact` is still a candidate", async () => {
  const k = key("contact-only");
  await mkContacts(await mkBd(), k, 3, "fintech_payments");

  const found = (await pool()).get(k);
  assert.ok(found, "swapping contact for person would have dropped 193 keys; the union must keep them");
  assert.equal(found.contactCount, 3);
});

test("people are counted per table and the maximum wins, never the sum", async () => {
  const k = key("both-tables");
  // The real shape of the data: the same four humans in both tables (person is
  // the migration of contact), plus one person created afterwards.
  await mkContacts(await mkBd(), k, 4, "banking_insurance");
  await mkPeople(k, 5, "banking_insurance");

  const found = (await pool()).get(k);
  assert.ok(found);
  assert.equal(found.contactCount, 5, "max(4, 5) — a sum would report 9 people where there are 5");
});

test("the display name is the most common spelling across both tables", async () => {
  const k = key("spelling");
  // `company_key` is computed from `company` at import and never recomputed on
  // an edit, so one edited row can disagree with the key. It must not win: the
  // reviewer approves a slug built from the KEY.
  //
  // The spellings are chosen so a TIE cannot pass this test by accident.
  // `mode()` breaks a tie toward the first value in its ORDER BY, so the
  // key-derived spelling deliberately sorts LAST ("Zeta…" after "Alpha…") and
  // wins only on a strict majority — which it has only while both tables vote.
  // Drop the contact branch, or prefer `person`, and the vote becomes 1-1 and
  // resolves to "Alpha Renamed Later" instead.
  await mkContacts(await mkBd(), k, 1, "product_saas", "Zeta Keyed Spelling");
  await mkPeople(k, 1, "product_saas", { spelling: "Zeta Keyed Spelling" });
  await mkPeople(k, 1, "product_saas", { spelling: "Alpha Renamed Later" });

  const found = (await pool()).get(k);
  assert.ok(found);
  assert.equal(found.displayName, "Zeta Keyed Spelling");
  assert.equal(found.contactCount, 2, "max(1 contact, 2 people)");
});

test("a person row that lost a merge cannot keep a company in the queue", async () => {
  const alive = key("merge-survivor");
  const dead = key("merge-loser-only");
  await mkPeople(alive, 1, "telecom_media");
  await mkPeople(dead, 2, "telecom_media", { mergedAway: true });

  const found = await pool();
  assert.ok(found.get(alive), "the surviving row still qualifies its company");
  assert.equal(found.get(dead), undefined, "a company known only through merge losers is not a candidate");
});

test("a merge loser is not counted among a company's people", async () => {
  const k = key("merge-mixed");
  await mkPeople(k, 2, "health");
  await mkPeople(k, 3, "health", { mergedAway: true });

  const found = (await pool()).get(k);
  assert.ok(found);
  assert.equal(found.contactCount, 2, "the 3 merged-away rows are invisible to every read, this one included");
});

test("a company category-less in both tables is excluded, and so is a software factory", async () => {
  const unclassified = key("no-category");
  const competitor = key("software-factory");

  await mkContacts(await mkBd(), unclassified, 1, null);
  await mkPeople(unclassified, 1, null);
  await mkPeople(competitor, 4, "software_services");

  const found = await pool();
  assert.equal(found.get(unclassified), undefined);
  assert.equal(found.get(competitor), undefined);
});

test("a `no_company` row cannot rescue an otherwise category-less company", async () => {
  const k = key("no-company-bucket");
  // `no_company` is the synthetic bucket for a blank/null employer, so it is
  // weaker evidence than `unclassified` — which is already excluded. Before it
  // joined EXCLUDED_CATEGORIES one such row was enough to put a company in the
  // probe queue, and it put two real ones there (`cotensur`, `yaguar
  // wholesale`). `bool_and` makes every row's exclusion matter, so this is the
  // assertion that holds the list itself honest.
  await mkContacts(await mkBd(), k, 1, null);
  await mkPeople(k, 2, "no_company");

  assert.equal((await pool()).get(k), undefined);
});

test("one classified row keeps a company, from either table and whatever it sorts like", async () => {
  const viaContact = key("rescued-by-contact");
  const viaPerson = key("rescued-by-person");
  const sortsLast = key("rescued-against-sort-order");

  // Both directions, because the two tables hold independently denormalized
  // copies of the category and either one can be the stale one.
  await mkContacts(await mkBd(), viaContact, 1, "consulting_big4");
  await mkPeople(viaContact, 2, null);
  await mkContacts(await mkBd(), viaPerson, 2, null);
  await mkPeople(viaPerson, 1, "consulting_big4");

  // THE CASE THE OLD HAVING CLAUSE GOT WRONG. `min()` is alphabetical, so a
  // stale 'independent' row beat a good 'product_saas' one ('i' < 'p') and the
  // company was dropped — against the contract EXCLUDED_CATEGORIES states.
  // `bool_and` keeps it, because not every row is low-signal.
  await mkContacts(await mkBd(), sortsLast, 1, "independent");
  await mkPeople(sortsLast, 2, "product_saas");

  const found = await pool();
  assert.ok(found.get(viaContact), "a classified contact row rescues the company");
  assert.ok(found.get(viaPerson), "and so does a classified person row");
  assert.ok(
    found.get(sortsLast),
    "a good category must not lose to an excluded one just because it sorts later",
  );
  assert.equal(found.get(viaContact)?.contactCount, 2);
  assert.equal(found.get(viaPerson)?.contactCount, 2);
});
