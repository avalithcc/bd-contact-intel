/**
 * Applies src/lib/sellbird/screen.ts to a whole discovery run and prints what it rejects, what survives, and the
 * reason for every drop. No database, no network.
 *
 * This is the honest check on the screen. Its unit tests assert the cases I already knew about, which proves only
 * that the rules I wrote do what I meant. Running it over the full run shows the part that matters: how much noise
 * is left in the population that PASSES, and therefore how much a human still has to read before an import.
 *
 * Usage: npx tsx scripts/measure/sellbird-screen-run.ts <domains.json>
 */
import { readFileSync, writeFileSync } from "node:fs";
import { normalizeDomain, screenDomain, type ScreenReason, type ScreenScope } from "@/lib/sellbird/screen";

const path = process.argv[2];
if (!path) {
  console.error("usage: sellbird-screen-run.ts <domains.json>");
  process.exit(1);
}
const domains = JSON.parse(readFileSync(path, "utf8")) as string[];

const passed: string[] = [];
const dropped = new Map<ScreenReason, string[]>();
/** Normalized domain -> what the rejection was ABOUT. Only `domain` rejections may ever be deny-listed. */
const scopeOf = new Map<string, ScreenScope>();

for (const d of domains) {
  const v = screenDomain(d);
  if (v.pass) {
    passed.push(d);
    continue;
  }
  dropped.set(v.reason, [...(dropped.get(v.reason) ?? []), `${d}  (${v.rule})`]);
  const normalized = normalizeDomain(d);
  if (normalized !== null) scopeOf.set(normalized, v.scope);
}

const totalDropped = [...dropped.values()].reduce((n, l) => n + l.length, 0);
console.log(`${domains.length} domains: ${passed.length} pass, ${totalDropped} dropped\n`);

for (const [reason, list] of [...dropped.entries()].sort((a, b) => b[1].length - a[1].length)) {
  console.log(`${reason} — ${list.length}`);
  for (const l of list) console.log(`  ${l}`);
  console.log();
}

console.log(`SURVIVORS (${passed.length}) — the screen's output is a shortlist for a human, not an import list:`);
for (const d of passed) console.log(`  ${d}`);

// The rejected list is the useful artifact for Sellbird: its own `compliance.do_not_contact` is checked by every
// Scout strategy BEFORE a company site is read, and its docstring gives the same reason this screen exists - "the
// send gate is the wrong place to learn a company is off limits: by then Scout has read its site, found a person
// and spent a verification credit". So the screen generates the list and Sellbird enforces it, natively.
// NOT every rejection belongs on a permanent deny list, and `reason` CANNOT decide which: `job_board` is returned
// both for builtin.com (a listings site, never a buyer) and for `jobs.stripe.com` (Stripe's hiring host, where the
// business is a target). An earlier version of this split on `reason`, so `jobs.<company>` and `blog.<company>` went
// into the permanent deny file - and if Sellbird's `compliance.do_not_contact` matches by parent or suffix, that
// denies the company itself forever. That is the invisible drop the screen exists to prevent, reintroduced by its
// own consumer.
//
// So the split is on `scope`, which the screen reports: `domain` means the registrable name is not a buyer and is
// safe to deny; `hostname` means only this host is unusable and the business behind it must be re-pointed at, never
// denied. The written values are NORMALIZED, so `https://www.X.com/jobs` cannot land in the file as typed.
const out = process.argv[3];
if (out) {
  const deny: string[] = [];
  const repoint: string[] = [];
  for (const list of dropped.values()) {
    for (const line of list) {
      const normalized = normalizeDomain(line.split("  (")[0]);
      if (normalized === null) continue; // malformed: not a domain at all, so it belongs on neither list
      (scopeOf.get(normalized) === "domain" ? deny : repoint).push(normalized);
    }
  }
  const unique = (l: string[]) => [...new Set(l)].sort();
  writeFileSync(out, JSON.stringify(unique(deny), null, 2));
  console.log(`\nwrote ${unique(deny).length} DENY domains to ${out} (scope 'domain': never a buyer)`);
  console.log(`${unique(repoint).length} to RE-POINT at the brand instead (scope 'hostname': real company, wrong host):`);
  for (const d of unique(repoint)) console.log(`  ${d}`);
}
