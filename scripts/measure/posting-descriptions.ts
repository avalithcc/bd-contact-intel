/**
 * Fetches (and optionally stores) the descriptions of one company's live IT
 * postings, so the real text can be inspected before anything reaches a prompt.
 *
 * Dry run by default: it fetches from the ATS and prints, but writes nothing.
 * `--execute` stores the fetched text in `job_posting.description`, the only
 * column this touches. Revert: `update job_posting set description = null
 * where company_key = '<key>'` (the column is null everywhere before this).
 *
 * Usage: npx tsx --env-file=.env scripts/measure/posting-descriptions.ts --company=<company_key> [--execute]
 */
import { fillCompanyPostingDescriptions } from "@/lib/hiring/postingDescriptionFill";

async function main() {
  const args = process.argv.slice(2);
  const companyArg = args.find((a) => a.startsWith("--company="));
  if (!companyArg) throw new Error("Usage: --company=<company_key> [--execute]");
  const companyKey = companyArg.slice("--company=".length);
  const execute = args.includes("--execute");

  const postings = await fillCompanyPostingDescriptions(companyKey, { persist: execute });
  console.log(`mode: ${execute ? "EXECUTE (stored)" : "dry run (nothing written)"}`);
  console.log(`live IT postings considered: ${postings.length}`);
  for (const p of postings) {
    const state = p.description === null ? "no description" : p.fetched ? "fetched" : "already stored";
    console.log(`- ${p.title} [${state}] ${p.description?.length ?? 0} chars`);
  }
  const fetched = postings.filter((p) => p.fetched);
  console.log(
    `${execute ? "stored" : "would store"}: ${fetched.length} rows, ${fetched.reduce((n, p) => n + (p.description?.length ?? 0), 0)} chars`,
  );
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
