/**
 * One-off: load one engineering decision maker at each of five of the eight
 * Wellfound-sourced prospect companies (loaded 2026-11-30), so those companies
 * stop being contactless rows.
 *
 * Why only five of eight: a Lusha prospecting search over the eight domains,
 * filtered to seniority founder/c-suite/VP/director AND departments
 * "Engineering & Technical" + "Information Technology", returned 74 people —
 * none of them at LawnStarter, Robotica AI or IDEA Y LOTE MX INMOBILIARIA.
 * Lusha simply has no technical decision maker on file for those three.
 *
 * Why engineering and not the loudest title: an unfiltered search of the same
 * eight domains returned 610 people, overwhelmingly sales and marketing. The
 * buyer for development capacity sits in engineering, so the department filter
 * is what made the list usable rather than expensive.
 *
 * Credits: 2 (unfiltered search) + 2 (filtered search) + 5 (email reveals) = 9.
 * Phones were deliberately NOT revealed — `reveal: ["emails"]` costs 1 credit
 * per contact where a phone costs 5. These 9 credits are NOT in the
 * `lusha_reveal` ledger: the MCP call happens outside its reserve/settle cycle,
 * so the daily and cycle caps understate spend by 9 for 2026-11-30.
 *
 * Nothing re-derives a rule. The person goes through `runCreateContactFlow`
 * with the same ports and the same `withIdentityLock` the "Nuevo contacto"
 * dialog uses. The Lusha values go through `pickEmail` and
 * `planRevealedEmailWrite`, which set emailStatus='probable',
 * emailSource='lusha' and the 0-100 confidence and emit the history row and
 * the `lusha_reveal` activity. Each person is created WITHOUT the email on
 * purpose: that planner returns nothing once the roster guard would accept the
 * address, so seeding it would cost the provenance.
 *
 * COMPANY KEY TRAP: Lusha's own company names differ from the ones these rows
 * were loaded under — it calls Smartly.io "Smartly" (key `smartly`, not
 * `smartly io`) and Checkr "Checkr, Inc.". Each entry therefore carries the
 * key ALREADY in the base, which `buildNewContactFields` trusts over deriving
 * one from the name. Passing Lusha's name would have created a second company.
 *
 * Every email domain was checked for live MX before loading, because a Lusha
 * A+ grade is not deliverability. Note `vojta@paystand.mx` is on a DIFFERENT
 * domain than the company row's `paystand.com` — paystand.mx has Google
 * Workspace MX and no website, the shape of a country mail entity.
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/load-wellfound-prospect-contacts.ts            # dry run
 *   npx tsx --env-file=.env scripts/load-wellfound-prospect-contacts.ts --execute  # writes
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
/** Lusha requestId 16780363-28aa-4609-b9c4-18f0550da1ff, 2026-11-30. 5 credits / 5 results. */
const CREDITS_PER_CONTACT = 1;

interface Target {
  firstName: string;
  lastName: string;
  jobTitle: string;
  linkedinUrl: string;
  /** The key ALREADY in the base — never derived from Lusha's company name. */
  companyKey: string;
  location: string;
  lushaId: string;
  email: string;
  /** Why this person, for the note. */
  why: string;
}

const TARGETS: Target[] = [
  {
    firstName: "Vojta",
    lastName: "Jína",
    jobTitle: "Chief Technology Officer",
    linkedinUrl: "https://www.linkedin.com/in/vojtajina",
    companyKey: "paystand",
    location: "Santa Cruz, United States",
    lushaId: "v1.TjKD_3sDcW31OLe-222mZ7KU0fDkG4W-lA",
    email: "vojta@paystand.mx",
    why: "CTO desde 2026-09-01, tres meses en el cargo. Paystand tiene 3 busquedas de Junior Fullstack Engineer abiertas hace 20 dias en Ciudad de Mexico, Guadalajara y Hermosillo.",
  },
  {
    firstName: "Chandni",
    lastName: "Jain",
    jobTitle: "Vice President of Engineering",
    linkedinUrl: "https://www.linkedin.com/in/jainchandni",
    companyKey: "checkr",
    location: "United States",
    lushaId: "v1.Zz1sVsGZqKCTJyDLP7fDuDh5vs0UiLx6",
    email: "chandni.jain@checkr.com",
    why: "VP de Ingenieria desde 2023. Checkr tiene un Support Engineer (DevOps) de 4 dias y un Senior Software Engineer de 27 dias, los dos en Santiago.",
  },
  {
    firstName: "Tommi",
    lastName: "Hiltunen",
    jobTitle: "Senior Vice President of Engineering",
    linkedinUrl: "https://www.linkedin.com/in/tommihiltunen",
    companyKey: "smartly io",
    location: "Helsinki, Finland",
    lushaId: "v1.PzrQ2r6pn9WpPcMYtrFhR2B5ZAEq0q-3eg",
    email: "tommi.hiltunen@smartly.io",
    why: "SVP de Ingenieria. Smartly tiene un Solutions Engineer de 10 dias en Ciudad de Mexico. ATENCION: Lusha lo marca isEuContact=true (Finlandia), asi que el contacto en frio cae bajo GDPR.",
  },
  {
    firstName: "Ryan",
    lastName: "Mccormack",
    jobTitle: "Director of Engineering",
    linkedinUrl: "https://www.linkedin.com/in/ryan-mccormack-1750862b",
    companyKey: "sardine",
    location: "Toronto, Canada",
    lushaId: "v1.w6DGovV5U2sxuurcReJzPecwTVBREuzw6A",
    email: "ryan@sardine.ai",
    why: "Director de Ingenieria desde 2024-11. Sardine tiene un Support Engineer (DevOps) de 18 dias en Mexico.",
  },
  {
    firstName: "Salvatore",
    lastName: "Poliandro",
    jobTitle: "Vice President of DevOps Engineering",
    linkedinUrl: "https://www.linkedin.com/in/salvatorepoliandro",
    companyKey: "braze",
    location: "United States",
    lushaId: "v1.6lCuRTFbeeEljKDPsldFV7YUwc7ljguAJQ",
    email: "salvatore.poliandro@braze.com",
    why: "VP de DevOps Engineering desde 2022. Braze tiene un Incident Manager II de 25 dias en Sao Paulo, que cae exactamente en su area.",
  },
];

const noteFor = (t: Target, companyName: string) =>
  [
    `Contacto cargado desde senal de contratacion (Wellfound LATAM, 2026-11-30) para ${companyName}.`,
    t.why,
    "Decisor de ingenieria: la busqueda de Lusha sin filtro de departamento devolvio 610 personas, casi todas de ventas y marketing; con el filtro de ingenieria quedaron 74.",
    "Email revelado por Lusha (grado A+), solo email, sin telefono. Dominio verificado con MX activo antes de cargar.",
  ].join(" ");

async function main() {
  const execute = process.argv.includes("--execute");

  const [owner] = await db.execute<{ id: string; name: string }>(
    sql`select id::text, name from bd where lower(email) = ${OWNER_EMAIL} limit 1`,
  );
  if (!owner) throw new Error(`no bd row for ${OWNER_EMAIL}`);
  console.log(`owner: ${owner.name} (${owner.id})\n`);

  for (const t of TARGETS) {
    const [co] = await db
      .select({ key: company.companyKey, name: company.displayName })
      .from(company)
      .where(eq(company.companyKey, t.companyKey))
      .limit(1);
    if (!co) {
      console.log(`SKIP ${t.firstName} ${t.lastName}: no company row for "${t.companyKey}"`);
      continue;
    }

    const fields = buildNewContactFields({
      firstName: t.firstName,
      lastName: t.lastName,
      linkedinUrl: t.linkedinUrl,
      email: "", // the Lusha planner writes it, with its provenance
      company: co.name,
      companyKey: co.key,
      jobTitle: t.jobTitle,
      location: t.location,
    });
    const emailPick = pickEmail(
      [{ email: t.email, type: "work", confidence: "A+" }],
      [t.email.split("@")[1] ?? ""],
    );

    console.log(`${t.firstName} ${t.lastName} -> ${co.name} [${co.key}]`);
    console.log(`   role group: ${classifyPosition(fields.jobTitle)}   profileKey: ${fields.profileKey}`);
    console.log(`   email pick: ${emailPick.ok ? `${emailPick.value} conf=${emailPick.confidence}` : "NOT OK"}`);

    if (!execute) continue;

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
      const personId = created.action === "created" ? created.personId : undefined;
      if (!personId) return { created };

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
        await tx.insert(activity).values(plan.activity);
        applied.push(`activity ${plan.activity.type}/${plan.activity.metadata.field}`);
      }
      await tx.insert(activity).values({
        type: "note",
        personId,
        companyKey: co.key,
        actorBdId: owner.id,
        metadata: { body: noteFor(t, co.name), source: "wellfound_hiring_signal" },
      });
      applied.push("activity note (reason)");
      return { created, personId, applied };
    });

    console.log(`   ${JSON.stringify(result)}\n`);
  }

  if (!execute) console.log("\nDRY RUN — nothing written. Re-run with --execute.");
  process.exit(0);
}

void main();
