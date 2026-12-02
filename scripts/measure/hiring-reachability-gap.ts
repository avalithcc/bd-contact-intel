/**
 * Read-only: the companies that are hiring right now, where we KNOW people, and cannot email a single
 * decision-maker. That gap — not the number of vacancies — is what limits hiring-signal outreach today.
 *
 * Why this list exists: the owner asked whether giving a LinkedIn session to read open positions would grow the
 * funnel. Measured on 2026-12-02, `job_posting` already holds 26,539 vacancies across 240 companies, so the posting
 * side is saturated; what is missing is a usable address at companies whose vacancies we already have. This script
 * ranks exactly those companies so the owner can decide who is worth a Lusha reveal (1 credit for
 * `reveal:["emails"]`), instead of buying more postings.
 *
 * THE VERDICT IS THE PRODUCER'S, NOT A RE-DERIVATION (README rule 2). "Can we act on this company?" comes from
 * `verifiedLeaderAtSql` in src/lib/prospecting/producer.ts — the same predicate the auto-prospecting producer uses
 * to decide whether a posting becomes a signal, alias-aware. If this script said a company was actionable and the
 * producer disagreed, the list would send the owner to spend credits on companies the CRM then refuses to draft for.
 * Note that predicate accepts email_status in ('verified','probable'); producer.ts's FILE HEADER still says
 * "VERIFIED email (never probable)", which is stale — the predicate's own comment and the code agree on both.
 *
 * The posting side comes from `resolveHiringCompanies` (src/lib/hiring/queries.ts), so "live vacancy" means what the
 * Vacantes screen means: open, IT, and inside FRESH_POSTING_WINDOW_DAYS by `least(posted_at, first_seen)`. A req
 * published in 2022 and never closed is NOT a live vacancy, and ranking by it would point the owner at dead companies.
 *
 * TWO POPULATIONS, BOTH PRINTED. The ranked list is the LIVE one (open + fresh + IT). The 240/148 figures already
 * given to the owner counted every open posting with no freshness window at all, so the reconciliation block at the
 * end prints that wider population too. Quietly swapping the denominator would make the list look smaller than the
 * gap he was told about, with no way to see why.
 *
 * GUARD SCOPE (README rule 1): the guard covers the one connection it is set on, not the pool; every read here is
 * sequential, and `resolveHiringCompanies` issues no write.
 *
 * Prints company names: local only, never into a PR body or any shared artifact (README rule 4).
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/measure/hiring-reachability-gap.ts
 *   npx tsx --env-file=.env scripts/measure/hiring-reachability-gap.ts --top=20 --min-latam=3
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { LEADERSHIP_ROLE_GROUPS } from "@/lib/hiring/leadership";
import { openPostingSql } from "@/lib/hiring/openPosting";
import { resolveHiringCompanies } from "@/lib/hiring/queries";
import { verifiedLeaderAtSql } from "@/lib/prospecting/producer";

/** Lusha `reveal:["emails"]` — the cheap reveal. The default reveal costs 6. */
const CREDITS_PER_EMAIL_REVEAL = 1;

const numberArg = (name: string, fallback: number) => {
  const raw = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  if (!raw) return fallback;
  const value = Number(raw.slice(name.length + 3));
  if (!Number.isFinite(value)) throw new Error(`--${name} must be a number`);
  return value;
};

const leadershipList = () => sql.join(LEADERSHIP_ROLE_GROUPS.map((g) => sql`${g}`), sql`, `);
const keyList = (keys: string[]) => sql.join(keys.map((k) => sql`${k}`), sql`, `);

type PeopleRow = {
  key: string;
  people: number;
  mailable: number;
  leaders: number;
  reachable_leaders: number;
  recruiters: number;
  category: string | null;
}

type VerdictRow = {
  company_key: string;
  can_act: boolean;
}

type WideRow = {
  companies: number;
  postings: number;
  no_reachable_leader: number;
  people_known_no_leader_reachable: number;
  nobody_known: number;
}

interface Company {
  companyKey: string;
  displayName: string;
  latam: number;
  us: number;
  total: number;
  offshoreHeavy: boolean;
  people: number;
  mailable: number;
  leaders: number;
  reachableLeaders: number;
  recruiters: number;
  category: string | null;
  canAct: boolean;
}

const pad = (text: string, width: number) =>
  text.length > width ? `${text.slice(0, width - 1)}…` : text.padEnd(width);
const num = (value: number, width: number) => String(value).padStart(width);

/**
 * What the owner would have to BUY for this company, which is not the same question as "is it blocked".
 *  - `revelar`: a leader is already in the CRM without a usable address. One reveal, 1 credit, nothing else needed.
 *  - `prospectar`: people are known but none of them is a decision-maker. A reveal buys nothing here — it needs a
 *    new contact from a Lusha prospecting search, which is a different (and larger) spend. Collapsing these two into
 *    "no email" would quote the owner a credit budget that cannot do the job.
 *  - `competencia`: a software_services company sells talent the way we do; it is not a prospect at any price.
 */
function action(c: Company): "competencia" | "revelar" | "prospectar" {
  if (c.category === "software_services") return "competencia";
  return c.leaders > c.reachableLeaders ? "revelar" : "prospectar";
}

async function main() {
  await db.execute(sql`set session characteristics as transaction read only`);
  const guard = await db.execute(sql`show transaction_read_only`);
  const top = numberArg("top", 40);
  const minLatam = numberArg("min-latam", 1);
  console.log(`read_only: ${JSON.stringify(guard[0] ?? guard)}\n`);

  // (1) The posting side, from the app's own query: open + fresh + IT, alias-aware match keys.
  const hiring = await resolveHiringCompanies(undefined, undefined, undefined, undefined, false);
  const canonicalByKey = new Map<string, string>();
  for (const entry of hiring.values()) {
    for (const key of entry.matchKeys) canonicalByKey.set(key, entry.companyKey);
  }
  const allKeys = [...canonicalByKey.keys()];
  if (!allKeys.length) throw new Error("no company has a live IT posting — nothing to rank");

  // (2) Who we know at those companies. Grouped by the RAW key, then folded onto the canonical one, because a
  // person's company_key can be an alias of the target company and counting only the canonical key undercounts.
  const peopleRows = [
    ...(await db.execute<PeopleRow>(sql`
      select p.company_key as key,
             count(*)::int as people,
             count(*) filter (where p.email_status in ('verified', 'probable'))::int as mailable,
             count(*) filter (where p.role_group in (${leadershipList()}))::int as leaders,
             count(*) filter (where p.role_group in (${leadershipList()})
                                and p.email_status in ('verified', 'probable'))::int as reachable_leaders,
             count(*) filter (where p.role_group = 'hr_recruiting')::int as recruiters,
             mode() within group (order by nullif(p.company_category, '')) as category
      from person p
      where p.merged_into_id is null
        and p.company_key in (${keyList(allKeys)})
      group by p.company_key
    `)),
  ];

  // (3) The actionable verdict, straight from the producer's gate.
  const verdictRows = [
    ...(await db.execute<VerdictRow>(sql`
      select tc.company_key,
             exists (select 1 from person p where ${verifiedLeaderAtSql("p", "tc.company_key")}) as can_act
      from target_company tc
      where tc.company_key in (${keyList([...hiring.keys()])})
    `)),
  ];
  const canActByKey = new Map(verdictRows.map((r) => [r.company_key, r.can_act === true]));

  const companies: Company[] = [];
  for (const entry of hiring.values()) {
    const rows = peopleRows.filter((r) => canonicalByKey.get(r.key) === entry.companyKey);
    const sum = (pick: (r: PeopleRow) => number) => rows.reduce((acc, r) => acc + Number(pick(r)), 0);
    companies.push({
      companyKey: entry.companyKey,
      displayName: entry.displayName,
      latam: entry.latamItCount,
      us: entry.usItCount,
      total: entry.openItCount,
      offshoreHeavy: entry.offshoreHeavy,
      people: sum((r) => r.people),
      mailable: sum((r) => r.mailable),
      leaders: sum((r) => r.leaders),
      reachableLeaders: sum((r) => r.reachable_leaders),
      recruiters: sum((r) => r.recruiters),
      category: rows.find((r) => r.category)?.category ?? null,
      canAct: canActByKey.get(entry.companyKey) ?? false,
    });
  }

  // The gap: hiring, blocked by the producer's own gate, and we already know somebody there.
  const gap = companies
    .filter((c) => !c.canAct && c.people > 0)
    .sort((a, b) => b.latam - a.latam || b.total - a.total || a.displayName.localeCompare(b.displayName));
  const ranked = gap.filter((c) => c.latam >= minLatam);
  const tail = gap.filter((c) => c.latam < minLatam);
  const empty = companies.filter((c) => !c.canAct && c.people === 0);

  console.log(
    `EMPRESAS CON VACANTE VIVA (abierta, IT, <=30d): ${companies.length}  |  ` +
      `bloqueadas por el gate del producer: ${companies.filter((c) => !c.canAct).length}  |  ` +
      `de ésas, con gente conocida: ${gap.length}  |  sin nadie cargado: ${empty.length}\n`,
  );

  const header =
    `${pad("#", 4)}${pad("Empresa", 32)}` +
    `${"LATAM".padStart(6)}${"US".padStart(5)}${"Tot".padStart(5)}` +
    `${"Gente".padStart(7)}${"Líd".padStart(5)}${"Mail".padStart(6)}${"RRHH".padStart(6)}  ` +
    `${pad("Categoría", 22)}Acción`;

  const printRows = (rows: Company[], offset: number) => {
    console.log(header);
    console.log("-".repeat(header.length));
    rows.forEach((c, i) => {
      console.log(
        `${pad(String(offset + i + 1), 4)}${pad(c.displayName, 32)}` +
          `${num(c.latam, 6)}${num(c.us, 5)}${num(c.total, 5)}` +
          `${num(c.people, 7)}${num(c.leaders, 5)}${num(c.mailable, 6)}${num(c.recruiters, 6)}  ` +
          `${pad(c.category ?? "—", 22)}${action(c)}${c.offshoreHeavy ? " (offshore)" : ""}`,
      );
    });
  };

  console.log(`── PRIORIDAD: >= ${minLatam} vacante(s) LATAM viva(s) (${ranked.length} empresas)\n`);
  printRows(ranked.slice(0, top), 0);
  if (ranked.length > top) console.log(`\n   … ${ranked.length - top} más con vacante LATAM (subir --top para verlas)`);

  // The tail is not a footnote: it holds most of the live vacancies, just none of them in LATAM. Printing only its
  // count would hide where the volume actually is, so it is ranked by total vacancies and shown under the same header.
  const byTotal = [...tail].sort((a, b) => b.total - a.total || a.displayName.localeCompare(b.displayName));
  console.log(
    `\n── SIN VACANTE LATAM VIVA, sí US/otro (${tail.length} empresas, ${tail.reduce((a, c) => a + c.total, 0)} vacantes vivas)\n`,
  );
  printRows(byTotal.slice(0, top), 0);
  if (byTotal.length > top) console.log(`\n   … ${byTotal.length - top} más (subir --top para verlas)`);

  const revelar = gap.filter((c) => action(c) === "revelar");
  const prospectar = gap.filter((c) => action(c) === "prospectar");
  const competencia = gap.filter((c) => action(c) === "competencia");
  const revelarLeaders = revelar.reduce((a, c) => a + (c.leaders - c.reachableLeaders), 0);
  console.log(`\n── QUÉ CUESTA DESTRABARLAS`);
  console.log(
    `   revelar     ${String(revelar.length).padStart(4)} empresas | ${revelarLeaders} líderes sin dirección usable | ` +
      `${revelar.length * CREDITS_PER_EMAIL_REVEAL} créditos a 1 por empresa, ${revelarLeaders * CREDITS_PER_EMAIL_REVEAL} si se revelan todos`,
  );
  console.log(`   prospectar  ${String(prospectar.length).padStart(4)} empresas | gente conocida pero ningún decisor: un reveal no alcanza`);
  console.log(`   competencia ${String(competencia.length).padStart(4)} empresas | software_services: no se gasta un crédito acá`);

  // (4) Reconciliation against the wider population the 240/148 figures came from: every OPEN posting, no freshness.
  const wide = [
    ...(await db.execute<WideRow>(sql`
      with open_company as (
        select jp.company_key, count(*)::int as postings
        from job_posting jp
        where ${openPostingSql("jp")}
        group by jp.company_key
      )
      select count(*)::int as companies,
             sum(oc.postings)::int as postings,
             count(*) filter (
               where not exists (select 1 from person p where ${verifiedLeaderAtSql("p", "oc.company_key")})
             )::int as no_reachable_leader,
             count(*) filter (
               where not exists (select 1 from person p where ${verifiedLeaderAtSql("p", "oc.company_key")})
                 and exists (select 1 from person p2 where p2.merged_into_id is null and p2.company_key = oc.company_key)
             )::int as people_known_no_leader_reachable,
             count(*) filter (
               where not exists (select 1 from person p3 where p3.merged_into_id is null and p3.company_key = oc.company_key)
             )::int as nobody_known
      from open_company oc
    `)),
  ][0];
  console.log(`\n── RECONCILIACIÓN con los números ya informados (TODA vacante abierta, sin ventana de frescura)`);
  console.log(
    `   empresas ${wide?.companies ?? 0} | vacantes ${wide?.postings ?? 0} | sin decisor alcanzable ${wide?.no_reachable_leader ?? 0} | ` +
      `con gente conocida ${wide?.people_known_no_leader_reachable ?? 0} | sin nadie ${wide?.nobody_known ?? 0}`,
  );
  console.log(
    `   La lista de arriba es el subconjunto VIVO (abierta + <=30d + IT). La diferencia son empresas cuya vacante\n` +
      `   más nueva ya envejeció: siguen en el padrón, no son una señal de que estén contratando hoy.`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
