/**
 * One-off: give the five target companies with UNFILLED LATAM engineering roles
 * someone to write to. Each had an ATS board and no contact at all.
 *
 * WHY THESE FIVE, measured 2026-12-01 by fetching each board through its own
 * JOB_SOURCES adapter and classifying with the app's own `isItPosting` +
 * `classifyMarket` — the same two the sync uses, so this is what the sync will
 * store tomorrow:
 *   Brex              8 IT roles in Sao Paulo
 *   Topsort           5 in Santiago, Chile
 *   Domino Data Lab   2 remote Argentina
 *   Linqia            2 in Bogota and Medellin
 *   Tremendous        1 in Brazil
 * Six more targets had IT roles only in the US (Contentful 9, Orchard Robotics
 * 8, NewForm 2, Clipboard 1, Moxie 1) and Nethermind had none, so none of them
 * is here: the pitch is LATAM nearshore for a team the company cannot staff.
 *
 * THE DECISION MAKER IS NOT IN LATAM, and that is fine. Brex has eight open
 * Sao Paulo roles and not one engineering director in Brazil; the person who
 * buys nearshore capacity is the engineering leader wherever they sit. Only
 * Catalina Vera (Topsort) is local to the hiring.
 *
 * COMPANY ROWS ARE CREATED HERE because `target_company` and `company` are
 * different things and these five had only the former — a monitored ATS board
 * with no CRM record. 24 active targets are in that state, so it is the house
 * pattern rather than damage; the contact flow needs the row for its display
 * name, so the five get one at `prospect` with the domain and the reason.
 *
 * Domains come from the Lusha reveal and every one was checked for LIVE MX
 * before loading, because a Lusha A+ grade is not deliverability (it once
 * graded a dead domain A+). All five answer with Google Workspace MX. NOTE
 * Domino Data Lab: Lusha reports the company domain as `domino.ai` but the
 * email is `@dominodatalab.com`; the company row carries the EMAIL's domain,
 * since that is what the HubSpot import matches on first.
 *
 * Nothing re-derives a rule: `buildNewContactFields` + `runCreateContactFlow`
 * are what the "Nuevo contacto" form uses, `pickEmail` + `planRevealedEmailWrite`
 * carry the email with its provenance, and `classifyPosition` decides the role
 * group. The credits were spent through the Lusha MCP tool, which does NOT
 * write the `lusha_reveal` ledger — so the ledger is left alone rather than
 * forged, and the spend is recorded here instead: Lusha requestId
 * eed519bb-e344-414e-95b1-03efed21fb8a, 2026-12-01, 5 credits for 5 emails,
 * plus 2 for the search that found them.
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/load-unfilled-latam-contacts.ts            # dry run
 *   npx tsx --env-file=.env scripts/load-unfilled-latam-contacts.ts --execute  # writes
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { activity, company, duplicateCandidate, person, personBdConnection, personPropertyHistory } from "@/db/schema";
import { db } from "@/db";
import { withIdentityLock } from "@/lib/identity/resolveDb";
import { buildNewContactFields } from "@/lib/contacts/createContact";
import { runCreateContactFlow, type CreateContactFlowPorts } from "@/lib/contacts/createContactFlow";
import { classifyPosition } from "@/lib/roleGroups";
import { pickEmail } from "@/lib/lusha/parse";
import { planRevealedEmailWrite, type RevealPerson } from "@/lib/lusha/revealPlan";

const OWNER_EMAIL = "cristian@avalith.net";
/** Lusha requestId eed519bb-e344-414e-95b1-03efed21fb8a, 2026-12-01. 5 credits / 5 results. */
const CREDITS_PER_CONTACT = 1;

interface Target {
  firstName: string;
  lastName: string;
  jobTitle: string;
  linkedinUrl: string;
  /** The key ALREADY in target_company — never derived from Lusha's name. */
  companyKey: string;
  companyName: string;
  /** Carries the EMAIL's domain, which is what the HubSpot import matches on. */
  domain: string;
  location: string;
  lushaId: string;
  email: string;
  /** The open roles that make this company worth a message. */
  roles: string;
  /** EU/UK contact: cold outreach is a GDPR question, flagged not decided. */
  euContact: boolean;
}

const TARGETS: Target[] = [
  {
    firstName: "Catalina", lastName: "Vera", jobTitle: "Head of Engineering",
    linkedinUrl: "https://www.linkedin.com/in/cataelzo",
    companyKey: "topsort", companyName: "Topsort", domain: "topsort.com",
    location: "Chile", lushaId: "v1.ns9rE6VFaoCGSsOnsOJO4lJQVeSDrJLAsw",
    email: "catalina@topsort.com", euContact: false,
    roles: "5 vacantes IT abiertas en Santiago: AI Engineer, Data Scientist, Senior AI Engineer, Senior Data Scientist, Software Engineer - Integrations",
  },
  {
    firstName: "Warner", lastName: "Chen", jobTitle: "Vice President of Engineering",
    linkedinUrl: "https://www.linkedin.com/in/warner-chen-7a6b4a21",
    companyKey: "brex", companyName: "Brex", domain: "brex.com",
    location: "United States", lushaId: "v1.cReF3wDC-xlS8X-N5gZh7TIoUD6TFk0ggg",
    email: "warner@brex.com", euContact: false,
    roles: "8 vacantes IT abiertas en Sao Paulo: Data Engineer, Data Scientist II, Senior SWE Frontend, Senior SWE Operational AI, Senior SWE Product, SWE II Identity and Access, SWE II Product, SWE Internship",
  },
  {
    firstName: "Aj", lastName: "Johnson", jobTitle: "Senior Vice President of Engineering",
    linkedinUrl: "https://www.linkedin.com/in/a-j-johnson-b122523",
    companyKey: "domino data lab", companyName: "Domino Data Lab", domain: "dominodatalab.com",
    location: "Portland, United States", lushaId: "v1.XfvRx3X42HbzmHXXMCTVkmWj1esbpSGPhKI",
    email: "aj.johnson@dominodatalab.com", euContact: false,
    roles: "2 vacantes IT abiertas con ubicacion Remote Argentina: Senior SWE Patch Engineering & Vulnerability Remediation, Staff SWE Identity and Authorization",
  },
  {
    firstName: "Hugh", lastName: "Zhang", jobTitle: "Vice President of Engineering",
    linkedinUrl: "https://www.linkedin.com/in/hugh-zhang-9897b510",
    companyKey: "linqia", companyName: "Linqia", domain: "linqia.com",
    location: "Palo Alto, United States", lushaId: "v1.5Ft7liB90clqvQ8czAmtnB4xEOAMuO3wig",
    email: "hugh.zhang@linqia.com", euContact: false,
    roles: "2 vacantes IT abiertas en Colombia: Backend Engineer (Python/SQL) en Bogota, Fullstack Engineer en Medellin. En el cargo desde agosto 2026",
  },
  {
    firstName: "Chloe", lastName: "Isacke", jobTitle: "Director of Engineering",
    linkedinUrl: "https://www.linkedin.com/in/chloe-i-76116089",
    companyKey: "tremendous", companyName: "Tremendous", domain: "tremendous.com",
    location: "London, United Kingdom", lushaId: "v1.hCuWKSEZ3LakXca-d7dtV44pShZjzTS1IQ",
    email: "chloe@tremendous.com", euContact: true,
    roles: "1 vacante IT abierta en Brasil: Senior Software Engineer",
  },
];

const noteFor = (t: Target) =>
  [
    `Contacto cargado desde senal de contratacion verificada (board ATS propio, 2026-12-01).`,
    `${t.roles}.`,
    `Decisor de ingenieria${t.location.includes("Chile") ? " local a la contratacion" : " (no esta en LATAM; decide igual)"}.`,
    t.euContact ? "ATENCION: contacto UK/EU, el outreach en frio es una pregunta de GDPR sin resolver." : "",
  ]
    .filter(Boolean)
    .join(" ");

async function main() {
  const execute = process.argv.includes("--execute");

  const [owner] = await db.execute<{ id: string; name: string }>(
    sql`select id::text, name from bd where lower(email) = ${OWNER_EMAIL} limit 1`,
  );
  if (!owner) throw new Error(`no bd row for ${OWNER_EMAIL}`);
  console.log(`owner: ${owner.name}\n`);

  for (const t of TARGETS) {
    const [tc] = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from target_company where company_key = ${t.companyKey}`,
    );
    if (!tc?.n) {
      console.log(`SKIP ${t.firstName} ${t.lastName}: "${t.companyKey}" is not a target company`);
      continue;
    }
    const [existingCo] = await db.select().from(company).where(eq(company.companyKey, t.companyKey)).limit(1);
    const [domainTaken] = await db.select().from(company).where(eq(company.domain, t.domain)).limit(1);
    if (domainTaken && domainTaken.companyKey !== t.companyKey) {
      console.log(`SKIP ${t.firstName} ${t.lastName}: domain ${t.domain} already on "${domainTaken.companyKey}"`);
      continue;
    }
    const [existingPerson] = await db
      .select({ id: person.id })
      .from(person)
      .where(and(eq(person.emailNormalized, t.email.toLowerCase()), isNull(person.mergedIntoId)))
      .limit(1);
    if (existingPerson) {
      console.log(`SKIP ${t.firstName} ${t.lastName}: ${t.email} already on person ${existingPerson.id}`);
      continue;
    }

    const fields = buildNewContactFields({
      firstName: t.firstName,
      lastName: t.lastName,
      linkedinUrl: t.linkedinUrl,
      email: "", // the Lusha planner writes it, with its provenance
      company: t.companyName,
      companyKey: t.companyKey,
      jobTitle: t.jobTitle,
      location: t.location,
    });
    const emailPick = pickEmail([{ email: t.email, type: "work", confidence: "A+" }], [t.domain]);

    console.log(`${existingCo ? "CONTACT ONLY" : "COMPANY + CONTACT"}  ${t.firstName} ${t.lastName} -> ${t.companyName} [${t.companyKey}]`);
    console.log(`   role group: ${classifyPosition(fields.jobTitle)}   profileKey: ${fields.profileKey}`);
    console.log(`   email pick: ${emailPick.ok ? `${emailPick.value} conf=${emailPick.confidence}` : "NOT OK"}`);
    if (t.euContact) console.log(`   GDPR: UK/EU contact`);

    if (!execute) continue;

    const outcome = await db.transaction(async (tx) => {
      if (!existingCo) {
        await tx.insert(company).values({
          companyKey: t.companyKey,
          displayName: t.companyName,
          domain: t.domain,
          relationshipStage: "prospect",
          notes: noteFor(t),
          createdByBdId: owner.id,
          updatedByBdId: owner.id,
        });
        await tx.insert(activity).values({
          type: "note",
          companyKey: t.companyKey,
          actorBdId: owner.id,
          metadata: { body: noteFor(t), source: "ats_hiring_signal" },
        });
      }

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
      const personId = created.action === "created" ? created.personId : undefined;
      if (!personId) return { created, applied: [] as string[] };

      const [row] = await tx.select().from(person).where(eq(person.id, personId)).limit(1);
      const meta = { actorBdId: owner.id, lushaId: t.lushaId, creditsCharged: CREDITS_PER_CONTACT };
      const plan = planRevealedEmailWrite(row as unknown as RevealPerson, emailPick, meta);
      const applied: string[] = [];
      if (plan.personUpdate) {
        await tx.update(person).set(plan.personUpdate).where(eq(person.id, personId));
        applied.push(`personUpdate ${Object.keys(plan.personUpdate).join(",")}`);
      }
      if (plan.historyRows.length) {
        await tx.insert(personPropertyHistory).values(plan.historyRows);
        applied.push(`history ${plan.historyRows.map((h) => h.property).join(",")}`);
      }
      if (plan.activity) {
        await tx.insert(activity).values({ ...plan.activity, personId });
        applied.push(`activity ${plan.activity.type}`);
      }
      return { created, applied };
    });

    console.log(`   -> ${JSON.stringify(outcome.created)}  applied: ${outcome.applied.join(" | ") || "nothing"}`);
  }

  if (!execute) console.log("\nDRY RUN — nothing written. Re-run with --execute.");
  process.exit(0);
}

void main();
