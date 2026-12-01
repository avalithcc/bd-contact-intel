/**
 * One-off: load the 17 Wellfound LATAM companies whose ATS board slug was
 * VERIFIED into `target_company`, so the daily hiring sync reads their real
 * vacancies instead of Wellfound's stale snapshot.
 *
 * WHY THIS AND NOT A WELLFOUND SCRAPE. Wellfound's `/location/*` pages are an
 * old SEO set: measured 2026-12-01 across its 181 LATAM postings, the median
 * age is 54 days and the oldest claims 3,919. An age like that cannot tell
 * "open 60 days and failing to fill" — the staff-augmentation signal — from
 * "dead listing nobody removed". What Wellfound IS good for is naming which
 * companies hire in LATAM and on which ATS (`atsSource`), and that turns a
 * one-off scrape into a seed list for the pipeline this CRM already runs.
 *
 * HOW THE SLUGS WERE OBTAINED, and why none is a guess. Wellfound publishes
 * the ATS VENDOR per posting but not the employer's board identifier (its
 * `slug` field is the job's). Knowing the vendor cut the search from 6 ATS x 3
 * slug variants to 1 x 3, and each candidate was fetched through that ATS's own
 * `JOB_SOURCES` adapter — the same code the sync uses, so a slug that resolved
 * there resolves here. A board was accepted ONLY when at least one of its
 * posting titles matched a title Wellfound published for that same company:
 * discovery's first real run approved a board whose slug matched a monitored
 * company's name and belonged to an unrelated foreign company sharing an
 * acronym, so "the slug returns postings" is not evidence of identity.
 *
 * A BETTER CHECK EXISTS FOR GREENHOUSE, found 2026-12-01 while resolving the two
 * boards this script had left unverified. `GET boards-api.greenhouse.io/v1/boards/<slug>`
 * returns the board OWNER'S NAME, which settles identity directly instead of
 * inferring it from whether a role is still open:
 *   greenhouse/checkr   -> name "Checkr"
 *   greenhouse/paystand -> name "Paystand"
 * Both had answered with ZERO title matches — their LATAM roles had simply
 * closed — so the title heuristic was right to withhold and wrong about why.
 * Paystand is independently confirmed twice over: its apply URLs are on its own
 * domain (`paystand.com/job-listing/?gh_jid=...`) and the board still carries
 * Guadalajara, Hermosillo and Ciudad de México, exactly the cities Wellfound
 * published. Ashby has NO equivalent — its posting API returns only
 * `apiVersion` and `jobs` — so an Ashby slug still needs the title match.
 *
 * WHAT WAS DELIBERATELY LEFT OUT:
 *  - AE Studio (greenhouse/aestudio) verified, and is a software development
 *    agency: a competitor, not a prospect. It carries 3 mailable people in the
 *    base, so it reads like a lead and is not one.
 *  - Sierra Studio (ashby/sierra-studio) and Makai Labs (ashby/makai-labs) both
 *    verified and both remain the "unclear pending a human read" cases from
 *    2026-11-30. Makai's board is two Azure/DevOps engineer openings, which is
 *    what a consultancy staffing client projects looks like.
 *  - The Mobile-First Company: Wellfound says Ashby, but no slug resolves —
 *    neither the name variants nor the product name (allo/withallo/alloapp all
 *    404). The discovery cron independently found no board for it on
 *    2026-12-01. Not a data problem to fix here.
 *
 * IDENTITY VERIFIED IS NOT ENGINEERING DEMAND. Several matches are Customer
 * Success or Account Executive roles, and the posting counts are whole global
 * boards (Braze 358, Brex 271). This script only makes the real vacancies
 * visible; `job_posting.is_it` and `.market` (src/lib/hiring/markets.ts) are
 * what turn them into a signal, and the sync already does that.
 *
 * Writes through `approveAsTargetCompany` — the same function the /discovery
 * review screen calls — so the row shape, the `{ slug }` config and the upsert
 * are identical to a human approval. Idempotent by construction.
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/load-wellfound-target-companies.ts            # dry run
 *   npx tsx --env-file=.env scripts/load-wellfound-target-companies.ts --execute  # writes
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { approveAsTargetCompany } from "@/lib/hiring/discovery";
import { JOB_SOURCES, type AtsKey } from "@/lib/hiring/registry";
import { normalizeCompanyKey } from "@/lib/companyCategories";

/** [display name, ats, VERIFIED slug, postings seen on the board, the title that proved identity]. */
const VERIFIED: [string, AtsKey, string, number, string][] = [
  ["Braze", "greenhouse", "braze", 358, "Incident Manager II"],
  ["Brex", "greenhouse", "brex", 271, "Data Engineer"],
  ["Smartly.io", "greenhouse", "smartlyio", 71, "Solutions Engineer"],
  ["Contentful", "greenhouse", "contentful", 48, "Customer Success Manager, LATAM"],
  ["Sardine", "ashby", "sardine", 39, "Support Engineer"],
  ["Clipboard", "ashby", "clipboard", 32, "Technical Support Engineer"],
  ["Orchard Robotics", "ashby", "orchard", 27, "Senior Enterprise Account Executive [Chile]"],
  ["Tremendous", "ashby", "tremendous", 27, "Senior Software Engineer"],
  ["NewForm", "ashby", "newform", 25, "Video Editor (UGC) - Argentina"],
  ["Linqia", "greenhouse", "linqia", 21, "Brand Campaign Coordinator"],
  ["Clipbook", "ashby", "clipbook", 17, "Founding Senior Software Engineer (SF, LATAM, UK & Europe)"],
  ["Wildlife Studios", "greenhouse", "wildlifestudios", 15, "Senior Data Scientist"],
  ["Domino Data Lab", "greenhouse", "dominodatalab", 15, "Senior Software Engineer, Patch Engineering & Vulnerability Remediation"],
  ["Topsort", "greenhouse", "topsort", 12, "Account Executive"],
  ["Alternative Payments", "ashby", "alternativepayments", 10, "Lead Software Engineer - Alti (AI)"],
  ["Moxie", "ashby", "moxie", 6, "Staff Product Engineer, Backend (LATAM)"],
  ["Nethermind", "ashby", "nethermind", 3, "IT Department Lead - Remote, Worldwide"],
  // Added 2026-12-01 through the board-name endpoint above, not a title match.
  ["Checkr", "greenhouse", "checkr", 38, "board name endpoint returns \"Checkr\""],
  ["Paystand", "greenhouse", "paystand", 26, "board name endpoint returns \"Paystand\"; apply URLs on paystand.com"],
];

async function main() {
  const execute = process.argv.includes("--execute");

  const plan: { name: string; key: string; ats: AtsKey; slug: string; existing: string | null }[] = [];
  for (const [name, ats, slug, seen, proof] of VERIFIED) {
    const key = normalizeCompanyKey(name);
    if (!key) throw new Error(`empty normalized key for "${name}"`);
    // An ats with no adapter would be written and then silently never synced.
    if (!JOB_SOURCES[ats]) throw new Error(`no adapter registered for ats "${ats}" (${name})`);

    const [row] = [
      ...(await db.execute<{ ats: string; slug: string | null; active: boolean }>(sql`
        select ats, config->>'slug' as slug, active from target_company where company_key = ${key}`)),
    ];
    plan.push({ name, key, ats, slug, existing: row ? `${row.ats}/${row.slug ?? "?"}${row.active ? "" : " (inactive)"}` : null });
    const verb = !row ? "INSERT" : row.ats === ats && row.slug === slug ? "NO-OP" : `UPDATE from ${row.ats}/${row.slug}`;
    console.log(`${verb.padEnd(28)} ${name.padEnd(22)} ${ats}/${slug.padEnd(20)} ${String(seen).padStart(3)} on board  proof: "${proof.slice(0, 44)}"`);
  }

  const toWrite = plan.filter((p) => p.existing !== `${p.ats}/${p.slug}`);
  console.log(`\n${toWrite.length} of ${plan.length} rows to write.`);
  if (!execute) {
    console.log("DRY RUN — nothing written. Re-run with --execute.");
    process.exit(0);
  }

  for (const p of toWrite) {
    await approveAsTargetCompany(p.key, p.name, p.ats, p.slug);
    console.log(`wrote ${p.key} -> ${p.ats}/${p.slug}`);
  }

  const after = [
    ...(await db.execute<{ n: number }>(sql`
      select count(*)::int as n from target_company where active`)),
  ];
  console.log(`\ndone. active target companies now: ${after[0]?.n}`);
  console.log("The next hiring sync (09:00 UTC, /api/hiring/sync) fetches their real postings.");
  process.exit(0);
}

void main();
