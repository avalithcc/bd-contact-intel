// Read-only, counts only: how many companies carry a banned VENDOR TERM inside their own name, and how many live
// people work at one. For those contacts the generator can never finish: the prompt orders the body to name the
// company, and bannedTermsInBody reads the whole body with no exemption for the recipient's own name, so every retry
// is rejected for a word the BD cannot change. Uses the SAME check the generation loop runs, not a re-implementation.
//   npx tsx --env-file=.env scripts/measure/banned-vocabulary-in-company-names.ts
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { bannedTermsInBody } from "@/lib/outreach/subjectRules";

type Row = { company: string; people: number; reachable: number };

async function main() {
  await db.execute(sql`set session characteristics as transaction read only`);
  const guard = await db.execute(sql`show transaction_read_only`);
  console.log(`read_only: ${JSON.stringify(guard[0] ?? guard)}\n`);

  // Live rows only (a merged row is not written to) and a company name to inspect. `reachable` is the subset the
  // outreach path could actually pick up: an address it would send to.
  const rows = (await db.execute(sql`
    select p.company as company,
           count(*)::int as people,
           count(*) filter (where p.email_status in ('verified', 'probable'))::int as reachable
      from person p
     where p.merged_into_id is null
       and p.company is not null
       and btrim(p.company) <> ''
     group by p.company
  `)) as unknown as Row[];

  const hits = rows
    .map((r) => ({ ...r, terms: bannedTermsInBody(r.company) }))
    .filter((r) => r.terms.length > 0)
    .sort((a, b) => b.reachable - a.reachable || b.people - a.people);

  const people = hits.reduce((a, r) => a + r.people, 0);
  const reachable = hits.reduce((a, r) => a + r.reachable, 0);
  console.log(`company names inspected      : ${rows.length}`);
  console.log(`names carrying a banned term : ${hits.length}`);
  console.log(`live people at one           : ${people}`);
  console.log(`of those, reachable by email : ${reachable}\n`);

  const byTerm = new Map<string, { names: number; reachable: number }>();
  for (const h of hits) {
    for (const t of h.terms) {
      const e = byTerm.get(t) ?? { names: 0, reachable: 0 };
      byTerm.set(t, { names: e.names + 1, reachable: e.reachable + h.reachable });
    }
  }
  console.log("by term:");
  for (const [term, e] of [...byTerm].sort((a, b) => b[1].reachable - a[1].reachable)) {
    console.log(`  ${term.padEnd(20)} ${String(e.names).padStart(4)} name(s)  ${String(e.reachable).padStart(4)} reachable`);
  }

  // Company names are not personal data, but they identify a prospect, so only the count-by-term goes to stdout by
  // default. --names prints them for a one-off look and is never piped anywhere.
  if (process.argv.includes("--names")) {
    console.log("\nnames:");
    for (const h of hits) console.log(`  ${String(h.reachable).padStart(3)} reachable  ${JSON.stringify(h.terms)}  ${h.company}`);
  }
  process.exit(0);
}

void main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
