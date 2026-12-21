import assert from "node:assert/strict";
import { test } from "node:test";
import { buildRevealedPlan, looksLikeSamePerson, type ExistingPerson, type PlanContext, type RevealedContact } from "@/lib/identity/revealedContacts";

const OWNER = "11111111-1111-4111-8111-111111111111";
const HELD = "33333333-3333-4333-8333-333333333333";
const contact = (over: Partial<RevealedContact> = {}): RevealedContact => ({
  firstName: "Ada", lastName: "Lovelace", email: "ada@example-mail.test", companyKey: "acme co", jobTitle: "Chief Information Officer",
  seniority: "CLevel", city: "Miami", region: "Florida", country: "United States", ...over,
});
const existing = (over: Partial<ExistingPerson> = {}): ExistingPerson => ({
  id: "22222222-2222-4222-8222-222222222222", firstName: "Other", lastName: "Person", email: null, emailNormalized: null, emailStatus: "none",
  emailSource: null, companyKey: "acme co", seniority: null, city: null, region: null, country: null, ownerBdId: null, preferredLanguage: null, ...over,
});
const ctx = (persons: ExistingPerson[] = [], language: string | null = "en"): PlanContext => ({
  ownerBdId: OWNER, language, companyDisplay: new Map([["acme co", "Acme Co"]]), existing: persons,
});
let n = 0;
const genId = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

test("a created row is unverified, traceable, owned, has no profile key and a derived role group", () => {
  const [d] = buildRevealedPlan([contact()], ctx(), genId).decisions;
  assert.equal(d!.kind, "create");
  if (d!.kind !== "create") return;
  assert.equal(d.row.emailStatus, "probable");
  assert.equal(d.row.emailSource, "lusha_mcp");
  assert.equal(d.row.sourceKey, "lusha_mcp");
  assert.equal(d.row.ownerBdId, OWNER);
  assert.equal(d.row.status, "new");
  assert.equal(d.row.company, "Acme Co");
  assert.equal(d.row.companyKey, "acme co");
  assert.equal(d.row.roleGroup, "c_level_tech");
  assert.equal(d.row.preferredLanguage, "en");
  assert.equal(d.row.profileKey ?? null, null);
});

test("city and region stay NULL when the reveal gave none", () => {
  const [d] = buildRevealedPlan([contact({ city: null, region: null })], ctx(), genId).decisions;
  assert.equal(d!.kind, "create");
  if (d!.kind === "create") assert.deepEqual([d.row.city, d.row.region], [null, null]);
});

test("planning twice from the same frozen input gives the same plan", () => {
  const contacts = Object.freeze([Object.freeze(contact()), Object.freeze(contact({ email: "b@example-mail.test", firstName: "Bo" }))]);
  const persons = Object.freeze([Object.freeze(existing({ firstName: "Bo", lastName: "Lovelace-King" }))]);
  const context: PlanContext = { ...ctx(), existing: persons };
  const fixedId = () => "00000000-0000-4000-8000-000000000001";
  const first = buildRevealedPlan(contacts, context, fixedId);
  assert.deepEqual(buildRevealedPlan(contacts, context, fixedId), first);
});

test("an address already held refuses, whatever its status or company", () => {
  const held = existing({ id: HELD, email: "ADA@example-mail.test", emailNormalized: "ada@example-mail.test", emailStatus: "bounced", companyKey: "elsewhere" });
  const [d] = buildRevealedPlan([contact()], ctx([held]), genId).decisions;
  assert.equal(d!.kind, "refuse");
  if (d!.kind === "refuse") assert.match(d.reason, new RegExp(HELD));
});

test("the same name at the same company refuses, accents and case ignored", () => {
  const [d] = buildRevealedPlan([contact({ firstName: "Adá" })], ctx([existing({ firstName: "ada", lastName: "LOVELACE" })]), genId).decisions;
  assert.equal(d!.kind, "refuse");
  if (d!.kind === "refuse") assert.match(d.reason, /name_company/);
});

test("the same name under another company creates, with a note", () => {
  const [d] = buildRevealedPlan([contact()], ctx([existing({ firstName: "Ada", lastName: "Lovelace", companyKey: "elsewhere" })]), genId).decisions;
  assert.equal(d!.kind, "create");
  if (d!.kind === "create") assert.match(d.notes.join(), /elsewhere/);
});

test("a repeated address in the payload and a company with no row both refuse", () => {
  const plan = buildRevealedPlan([contact(), contact({ firstName: "Bo" }), contact({ email: "x@y.test", companyKey: "ghost" })], ctx(), genId);
  assert.deepEqual(plan.decisions.map((d) => d.kind), ["create", "refuse", "refuse"]);
});

test("the same person under a longer surname is filled in its blank columns only, with previous values recorded", () => {
  const held = existing({ firstName: "Ada", lastName: "Lovelace-King", seniority: "Director", city: "Tampa" });
  const plan = buildRevealedPlan([contact()], ctx([held]), genId);
  assert.equal(plan.creates.length, 0);
  const [f] = plan.fills;
  assert.equal(f!.personId, held.id);
  assert.equal(f!.set.email, "ada@example-mail.test");
  assert.equal(f!.set.emailStatus, "probable");
  assert.equal(f!.set.emailSource, "lusha_mcp");
  assert.equal(f!.set.region, "Florida");
  assert.equal(f!.set.ownerBdId, OWNER);
  assert.equal("seniority" in f!.set, false);
  assert.equal("city" in f!.set, false);
  assert.equal(f!.previous.emailStatus, "none");
  assert.equal(f!.previous.email, null);
});

test("a longer-surname match that already holds a different address refuses", () => {
  const held = existing({ firstName: "Ada", lastName: "Lovelace-King", email: "old@x.test", emailNormalized: "old@x.test" });
  assert.equal(buildRevealedPlan([contact()], ctx([held]), genId).decisions[0]!.kind, "refuse");
});

test("two candidates for one person refuse instead of picking one", () => {
  const a = existing({ firstName: "Ada", lastName: "Lovelace-King" });
  const b = existing({ id: "44444444-4444-4444-8444-444444444444", firstName: "Ada", lastName: "Lovelace King" });
  assert.equal(buildRevealedPlan([contact()], ctx([a, b]), genId).decisions[0]!.kind, "refuse");
});

test("looksLikeSamePerson needs the same first name and the whole surname as one token of a longer surname", () => {
  assert.equal(looksLikeSamePerson({ firstName: "Ada", lastName: "King" }, { firstName: "Ada", lastName: "Lovelace" }), false);
  assert.equal(looksLikeSamePerson({ firstName: "Ada", lastName: "Love" }, { firstName: "Ada", lastName: "Lovelace-King" }), false);
  assert.equal(looksLikeSamePerson({ firstName: "Bo", lastName: "King" }, { firstName: "Ada", lastName: "Lovelace-King" }), false);
  assert.equal(looksLikeSamePerson({ firstName: "Ada", lastName: "King" }, { firstName: "Ada", lastName: "Lovelace-King" }), true);
});

test("a null language is carried through, so resolveProspectLanguage(country) stays the single source", () => {
  // preferred_language exists to OVERRIDE the derivation from country, not to cache it.
  // Pinning a value freezes these rows while the rest of the base follows the current rule.
  const [created] = buildRevealedPlan([contact()], ctx([], null), genId).decisions;
  if (created!.kind !== "create") throw new Error("expected create");
  assert.equal(created!.row.preferredLanguage, null);

  // Same shape as the real duplicate: same first name, surname a token of the filed one.
  const already = existing({ firstName: "Ada", lastName: "Lovelace-King", email: null, preferredLanguage: null });
  const [filled] = buildRevealedPlan([contact()], ctx([already], null), genId).decisions;
  if (filled!.kind !== "fill") throw new Error("expected fill");
  // Not merely null: the column is absent from the fill, so the UPDATE never names it.
  assert.ok(!("preferredLanguage" in filled!.set));
});
