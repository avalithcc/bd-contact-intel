/**
 * One-off: load the CEO/co-founder of "The Mobile-First Company" as a Contact,
 * set the company's domain, and record WHY (the hiring signal that surfaced it).
 *
 * Context: the company was already a `prospect` in the base with no domain and
 * a single contact — a developer with no email or phone, whose `role_group`
 * ('developers') sits in NOT_WORTH_PRIORITIZING.noPriorizar and is therefore
 * hidden from the outreach lane by default. The actual buyer was absent.
 *
 * Nothing here re-derives a rule:
 *  - the person is created through `runCreateContactFlow`, the exact flow the
 *    "Nuevo contacto" dialog uses, with the same ports and the same identity
 *    lock — so a match against an existing person is honoured, and a weak
 *    name+company match writes a `duplicateCandidate` instead of a duplicate.
 *  - the Lusha values go through `pickEmail`/`pickPhones` and then
 *    `planRevealedEmailWrite`/`planRevealedPhonesWrite`, the pure planners the
 *    in-app reveal uses. They set emailStatus='probable', emailSource='lusha'
 *    and the 0-100 confidence, and emit the `person_property_history` rows and
 *    the `lusha_reveal` activity. The person is created WITHOUT the email on
 *    purpose: the email planner only fires when the roster guard would refuse
 *    the current address, which is what an empty one does.
 *  - `classifyPosition` derives the role group from the job title.
 *
 * NOT done here, on purpose: no row is written to the `lusha_reveal` credit
 * ledger. That ledger is a reserve/settle cycle around the HTTP call, and the
 * call that produced these values was made outside it. Faking a settled
 * reservation would corrupt the cap accounting it exists to protect. The 7
 * credits it charged are therefore missing from that ledger — a real gap, to be
 * reconciled deliberately, not papered over by this script.
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/load-mobile-first-founder.ts            # dry run
 *   npx tsx --env-file=.env scripts/load-mobile-first-founder.ts --execute  # writes
 */
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { activity, company, duplicateCandidate, person, personBdConnection, personPropertyHistory } from "@/db/schema";
import { withIdentityLock } from "@/lib/identity/resolveDb";
import { buildNewContactFields } from "@/lib/contacts/createContact";
import { runCreateContactFlow, type CreateContactFlowPorts } from "@/lib/contacts/createContactFlow";
import { classifyPosition } from "@/lib/roleGroups";
import { pickEmail, pickPhones } from "@/lib/lusha/parse";
import { planRevealedEmailWrite, planRevealedPhonesWrite, type RevealPerson } from "@/lib/lusha/revealPlan";
import { and, isNull } from "drizzle-orm";

/** Exactly what Lusha's contacts_search returned on 2026-11-30, requestId 7aa64cf2-55c6-4240-a2ae-a64a1b9b45b7. */
const LUSHA = {
  id: "v1.84tfChoALJlLar0t1351wIU7kroFbXP0ww",
  creditsCharged: 7,
  emails: [{ email: "jeremy@themobilefirstcompany.com", type: "work", confidence: "A+", updateDate: "2026-11-30", dataSource: "Lusha" }],
  phones: [{ number: "+33 6 19 41 84 84", type: "mobile", doNotCall: false, countryIso2: "FR", updateDate: "2026-11-30", dataSource: "Lusha" }],
} as const;

const COMPANY_KEY = "the mobile-first company";
const DOMAIN = "themobilefirstcompany.com";
const OWNER_EMAIL = "cristian@avalith.net";

/** The reason this contact exists, recorded as a note on the person. */
const REASON = [
  "Cargado desde señal de contratación (Wellfound, 2026-11-30).",
  "8 búsquedas abiertas, 6 en Buenos Aires y 4 de ingeniería:",
  "Senior/Staff Mobile Engineer y Fullstack Engineer publicadas hace 4 días,",
  "Software Engineer - Agentic Squad hace 14.",
  "Empresa de 1 a 10 personas, USD 3.8M levantados,",
  "marcada Actively Hiring / Early Stage / Growing fast / Top Investors.",
  "El único contacto que teníamos era un developer sin email ni teléfono,",
  "excluido del carril de outreach. Este es el decisor.",
  "Email revelado por Lusha (grado A+); el dominio responde MX de Google Workspace.",
].join(" ");

async function main() {
  const execute = process.argv.includes("--execute");

  const [owner] = await db.execute<{ id: string; name: string }>(
    sql`select id::text, name from bd where lower(email) = ${OWNER_EMAIL} limit 1`,
  );
  if (!owner) throw new Error(`no bd row for ${OWNER_EMAIL}`);

  const [co] = await db
    .select({ key: company.companyKey, name: company.displayName, domain: company.domain })
    .from(company)
    .where(eq(company.companyKey, COMPANY_KEY))
    .limit(1);
  if (!co) throw new Error(`no company row for ${COMPANY_KEY}`);

  const fields = buildNewContactFields({
    firstName: "Jeremy",
    lastName: "Goillot",
    linkedinUrl: "https://www.linkedin.com/in/jeremygoillot",
    email: "", // deliberately empty: the Lusha email planner writes it with its provenance
    company: co.name,
    companyKey: co.key,
    jobTitle: "Chief Executive Officer and Co-Founder",
    location: "Miami, United States",
  });

  const emailPick = pickEmail(LUSHA.emails, [DOMAIN]);
  const phonePicks = pickPhones(LUSHA.phones);

  console.log(`owner           : ${owner.name} (${owner.id})`);
  console.log(`company         : ${co.name} [${co.key}] domain=${co.domain ?? "(null)"} -> ${DOMAIN}`);
  console.log(`derived fields  : ${JSON.stringify(fields)}`);
  console.log(`role group      : ${classifyPosition(fields.jobTitle)}`);
  console.log(`email pick      : ${JSON.stringify(emailPick)}`);
  console.log(`phone picks     : ${JSON.stringify(phonePicks)}`);
  if (!execute) {
    console.log("\nDRY RUN — nothing written. Re-run with --execute.");
    process.exit(0);
  }

  const result = await db.transaction(async (tx) => {
    const ports: CreateContactFlowPorts = {
      withLock: (fn) => withIdentityLock(tx, fn),
      prefetch: async (f) => {
        const emailNormalized = f.email ? f.email.trim().toLowerCase() : null;
        const [byProfile, byCompany, byEmail] = await Promise.all([
          f.profileKey
            ? tx.select().from(person).where(and(eq(person.profileKey, f.profileKey), isNull(person.mergedIntoId)))
            : Promise.resolve([]),
          f.companyKey
            ? tx.select().from(person).where(and(eq(person.companyKey, f.companyKey), isNull(person.mergedIntoId)))
            : Promise.resolve([]),
          emailNormalized
            ? tx.select().from(person).where(and(eq(person.emailNormalized, emailNormalized), isNull(person.mergedIntoId)))
            : Promise.resolve([]),
        ]);
        return { byProfile, byCompany, byEmail };
      },
      insertPerson: async (newId, f) => {
        await tx.insert(person).values({
          id: newId,
          profileKey: f.profileKey,
          firstName: f.firstName,
          lastName: f.lastName,
          email: f.email,
          emailNormalized: f.email ? f.email.trim().toLowerCase() : null,
          emailStatus: f.emailStatus,
          company: f.company,
          companyKey: f.companyKey,
          jobTitle: f.jobTitle,
          city: f.city,
          country: f.country,
          roleGroup: classifyPosition(f.jobTitle),
          ownerBdId: owner.id,
          sourceKey: "manual",
        });
      },
      insertConnection: async (newId) => {
        await tx
          .insert(personBdConnection)
          .values({ personId: newId, bdId: owner.id, connectedOn: new Date().toISOString().slice(0, 10) })
          .onConflictDoNothing();
      },
      insertDuplicateCandidate: async (input) => {
        await tx.insert(duplicateCandidate).values(input).onConflictDoNothing();
      },
    };

    const created = await runCreateContactFlow(fields, false, ports);
    // `CreateContactResult` is a flat interface, not a discriminated union, so
    // `action === "created"` does not narrow `personId`. Guard the id itself.
    const personId = created.action === "created" ? created.personId : undefined;
    if (!personId) return { created };

    const [row] = await tx.select().from(person).where(eq(person.id, personId)).limit(1);
    const subject = row as unknown as RevealPerson;
    const meta = { actorBdId: owner.id, lushaId: LUSHA.id, creditsCharged: LUSHA.creditsCharged };

    const plans = [planRevealedEmailWrite(subject, emailPick, meta), planRevealedPhonesWrite(subject, phonePicks, meta)];
    const applied: string[] = [];
    for (const plan of plans) {
      if (plan.personUpdate) {
        await tx.update(person).set(plan.personUpdate).where(eq(person.id, personId));
        applied.push(`personUpdate ${Object.keys(plan.personUpdate).join(",")}`);
      }
      if (plan.historyRows.length) {
        await tx.insert(personPropertyHistory).values(plan.historyRows);
        applied.push(`history ${plan.historyRows.map((h) => h.property).join(",")}`);
      }
      if (plan.activity) {
        await tx.insert(activity).values(plan.activity);
        applied.push(`activity ${plan.activity.type}/${plan.activity.metadata.field}`);
      }
    }

    await tx.update(company).set({ domain: DOMAIN, updatedByBdId: owner.id, updatedAt: new Date() }).where(eq(company.companyKey, COMPANY_KEY));
    applied.push(`company.domain=${DOMAIN}`);

    await tx.insert(activity).values({
      type: "note",
      personId,
      companyKey: COMPANY_KEY,
      actorBdId: owner.id,
      metadata: { body: REASON, source: "wellfound_hiring_signal" },
    });
    applied.push("activity note (reason)");

    return { created, applied };
  });

  console.log(`\n${JSON.stringify(result, null, 2)}`);
  process.exit(0);
}

void main();
