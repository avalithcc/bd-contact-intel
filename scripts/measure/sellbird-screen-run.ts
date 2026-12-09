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
import { screenDomain, type ScreenReason } from "@/lib/sellbird/screen";

const path = process.argv[2];
if (!path) {
  console.error("usage: sellbird-screen-run.ts <domains.json>");
  process.exit(1);
}
const domains = JSON.parse(readFileSync(path, "utf8")) as string[];

const passed: string[] = [];
const dropped = new Map<ScreenReason, string[]>();

for (const d of domains) {
  const v = screenDomain(d);
  if (v.pass) passed.push(d);
  else dropped.set(v.reason, [...(dropped.get(v.reason) ?? []), `${d}  (${v.rule})`]);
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
// NOT every rejection belongs on a permanent deny list. `ats_host` holds REAL companies reached under the wrong
// hostname - fanduel.careers, grab.careers, pearson.jobs, career.luxoft.com - and denying those loses a genuine
// target forever, which is the invisible drop this screen exists to prevent. They are emitted separately, to be
// re-pointed at the brand instead. Only the four reasons that describe something that is not a buyer are denied.
const DENY_REASONS: ScreenReason[] = ["job_board", "recruiting_marketplace", "investor", "not_a_company"];
const out = process.argv[3];
if (out) {
  const deny: string[] = [];
  const repoint: string[] = [];
  for (const [reason, list] of dropped.entries()) {
    const domains = list.map((l) => l.split("  (")[0]);
    if (DENY_REASONS.includes(reason)) deny.push(...domains);
    else if (reason === "ats_host") repoint.push(...domains);
  }
  writeFileSync(out, JSON.stringify(deny.sort(), null, 2));
  console.log(`\nwrote ${deny.length} DENY domains to ${out}`);
  console.log(`${repoint.length} to RE-POINT at the brand instead (real companies, wrong hostname):`);
  for (const d of repoint.sort()) console.log(`  ${d}`);
}
