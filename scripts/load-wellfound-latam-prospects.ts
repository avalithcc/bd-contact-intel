/**
 * One-off: load the Latin American companies that Wellfound shows hiring IT
 * roles right now, and that the base did not already hold, as `prospect`
 * companies with their domain and the reason on file.
 *
 * How the list narrowed, measured 2026-11-30 (scripts/measure/wellfound-latam-overlap.ts):
 * Wellfound's 14 LATAM location pages carry 94 companies and 181 vacancies.
 * 11 companies were already in the base. Of the remaining 83, only 14 have an
 * IT vacancy under 30 days — 27 listing rows that are 23 distinct roles, since
 * LawnStarter posts two roles to two region pairs and Paystand posts one role
 * in three cities. Classification uses Wellfound's own `primaryRoleTitle`
 * taxonomy, not a regex over free-text titles.
 *
 * Three of those 14 are EXCLUDED as direct competitors, by their own
 * self-description: Niuro ("connects senior tech professionals in Latin
 * America with US companies for 100% remote roles"), iDelsoft ("a global
 * hiring platform, matching companies with on-demand technical talent") and
 * Qvitek ("custom software and industrial process-management solutions").
 * Three more are EXCLUDED as unclear pending a human read — Sierra Studio,
 * Arktika and Makai Labs all describe themselves vaguely enough to be either
 * a product company or a consultancy. That leaves the 8 below.
 *
 * Nothing re-derives a rule: the key comes from `normalizeCompanyKey` and the
 * insert from `createCompany`, the same two the "Nueva empresa" form uses, and
 * the same `getCompanyByKey` duplicate guard runs first. `domain` is set even
 * though that form does not collect it, because the HubSpot import matches on
 * domain BEFORE falling back to the name key — a prospect without one invites
 * the duplicate it would otherwise prevent. It carries a partial unique index,
 * so a collision is checked before writing rather than caught as an error.
 *
 * Domains: Wellfound published paystand.com, sardine.ai, roboticaxai.com and
 * ideaylote.com. It published none for the other four, so those were inferred
 * from the company name and then VERIFIED — live MX, HTTP 200, and a page
 * title naming the company.
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/load-wellfound-latam-prospects.ts            # dry run
 *   npx tsx --env-file=.env scripts/load-wellfound-latam-prospects.ts --execute  # writes
 */
import { eq, sql } from "drizzle-orm";
import { activity, company } from "@/db/schema";
import { db } from "@/db";
import { normalizeCompanyKey } from "@/lib/companyCategories";

const OWNER_EMAIL = "cristian@avalith.net";

interface Target {
  name: string;
  domain: string;
  /** Verified how: published by Wellfound, or inferred from the name and confirmed live. */
  domainSource: "wellfound" | "inferred+verified";
  what: string;
  roles: string;
}

const TARGETS: Target[] = [
  {
    name: "LawnStarter",
    domain: "lawnstarter.com",
    domainSource: "inferred+verified",
    what: "Servicios para el hogar / jardineria on-demand (Techstars 2014).",
    roles:
      "Staff Software Engineer, Product (13d, Bogota/Mexico City); Analytics Engineering Manager, Data Platform & Governance (13d, Brasil/Bogota/Mexico City); Software Engineering Manager (13d, Brasil/Bogota/Mexico City); Lead Analytics Engineer, Data Governance & Platform (13d, Brasil)",
  },
  {
    name: "Checkr",
    domain: "checkr.com",
    domainSource: "inferred+verified",
    what: "Background checks con machine learning.",
    roles: "Support Engineer (DevOps, 4d, Santiago); Senior Software Engineer - Data Acquisition team (27d, Santiago)",
  },
  {
    name: "Paystand",
    domain: "paystand.com",
    domainSource: "wellfound",
    what: "Red de pagos B2B (SaaS + blockchain).",
    roles: "Junior Fullstack Engineer (20d, Ciudad de Mexico/Guadalajara/Hermosillo)",
  },
  {
    name: "Sardine",
    domain: "sardine.ai",
    domainSource: "wellfound",
    what: "Pagos y gestion de riesgo/fraude.",
    roles: "Support Engineer (DevOps, 18d, Mexico)",
  },
  {
    name: "Braze",
    domain: "braze.com",
    domainSource: "inferred+verified",
    what: "Customer engagement platform.",
    roles: "Incident Manager II (DevOps, 25d, Sao Paulo)",
  },
  {
    name: "Smartly.io",
    domain: "smartly.io",
    domainSource: "inferred+verified",
    what: "Automatizacion de publicidad en redes sociales.",
    roles: "Solutions Engineer (10d, Mexico City)",
  },
  {
    name: "Robotica AI",
    domain: "roboticaxai.com",
    domainSource: "wellfound",
    what: "AI de video para broadcasters y organizaciones deportivas.",
    roles: "Desarrollador iOS, ARKit y RoomPlan (26d, Colombia)",
  },
  {
    name: "IDEA Y LOTE MX INMOBILIARIA",
    domain: "ideaylote.com",
    domainSource: "wellfound",
    what: "Desarrollo inmobiliario en Mexico.",
    roles: "Senior Marketing Data Engineer (3d, Puebla)",
  },
];

const noteFor = (t: Target) =>
  [
    "Prospect cargado desde senal de contratacion (Wellfound LATAM, 2026-11-30).",
    t.what,
    `Busquedas IT abiertas con menos de 30 dias: ${t.roles}.`,
    `Dominio: ${t.domain} (${t.domainSource === "wellfound" ? "publicado por Wellfound" : "inferido del nombre y verificado: MX activo, HTTP 200, titulo de pagina coincidente"}).`,
    "Sin contactos cargados todavia: la senal identifica a la empresa, no a una persona.",
  ].join(" ");

async function main() {
  const execute = process.argv.includes("--execute");

  const [owner] = await db.execute<{ id: string; name: string }>(
    sql`select id::text, name from bd where lower(email) = ${OWNER_EMAIL} limit 1`,
  );
  if (!owner) throw new Error(`no bd row for ${OWNER_EMAIL}`);
  console.log(`owner: ${owner.name} (${owner.id})\n`);

  const plan: { t: Target; key: string }[] = [];
  for (const t of TARGETS) {
    const key = normalizeCompanyKey(t.name);
    if (!key) {
      console.log(`SKIP ${t.name}: empty normalized key`);
      continue;
    }
    // The same guard the "Nueva empresa" form runs, plus the domain's partial
    // unique index, which an insert would otherwise hit as an error.
    const existing = [...(await db.select().from(company).where(eq(company.companyKey, key)).limit(1))];
    const domainTaken = [...(await db.select().from(company).where(eq(company.domain, t.domain)).limit(1))];
    if (existing.length) {
      console.log(`SKIP ${t.name}: company_key "${key}" already exists`);
      continue;
    }
    if (domainTaken.length) {
      console.log(`SKIP ${t.name}: domain ${t.domain} already on "${domainTaken[0]?.companyKey}"`);
      continue;
    }
    plan.push({ t, key });
    console.log(`WILL CREATE  ${t.name.padEnd(30)} key="${key}"  domain=${t.domain}`);
  }

  console.log(`\n${plan.length} of ${TARGETS.length} to create.`);
  if (!execute) {
    console.log("DRY RUN — nothing written. Re-run with --execute.");
    process.exit(0);
  }

  const created: string[] = [];
  await db.transaction(async (tx) => {
    for (const { t, key } of plan) {
      await tx.insert(company).values({
        companyKey: key,
        displayName: t.name,
        domain: t.domain,
        relationshipStage: "prospect",
        notes: noteFor(t),
        createdByBdId: owner.id,
        updatedByBdId: owner.id,
      });
      await tx.insert(activity).values({
        type: "note",
        companyKey: key,
        actorBdId: owner.id,
        metadata: { body: noteFor(t), source: "wellfound_hiring_signal" },
      });
      created.push(key);
    }
  });

  console.log(`\ncreated: ${JSON.stringify(created, null, 2)}`);
  process.exit(0);
}

void main();
