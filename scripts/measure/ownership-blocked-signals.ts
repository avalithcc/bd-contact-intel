/**
 * READ-ONLY. For every unconsumed `hiring` signal, answers: if the OWNERSHIP blocker were removed, would a draft
 * actually be written - or would the signal be spent on a refusal?
 *
 * WHY THIS IS NOT THE SAME AS `consumeSignals({ execute: false })`. That plans only what the consumer can SEE, and
 * `readCandidates` hides a signal entirely unless some verified leader there is owned by an auto-enabled BD. A signal
 * whose leaders are all ownerless, or all owned by a BD with the switch off, is INVISIBLE - not deferred, not refused,
 * just absent. Its own planner never reports it, so the dry run says "0 deferred" about rows it never looked at.
 *
 * WHY IT MATTERS BEFORE FLIPPING ANYTHING. `recordOutcome` stamps `consumed_at` in the claim UPDATE BEFORE it branches
 * on drafted-vs-refused, so a signal that becomes VISIBLE and then refuses is permanently spent and gets nothing for
 * it. While it stays invisible it is merely idle, and the producer will not mint a replacement for 30 days. So
 * "give it an owner" / "turn on the switch" is only safe where gate 1 and gate 2 both pass TODAY.
 *
 * The two relaxations below are the whole experiment, and they are the ONLY differences from the production read:
 *   A  the signal's `exists (... auto_prospecting_enabled = true ...)` clause is dropped, so invisible signals appear.
 *   B  the lateral's `p1.owner_bd_id is not null` is dropped and `bd` is LEFT joined, so ownerless leaders appear.
 * Everything else - verifiedLeaderAtSql, the role_group ranking, the in-play subqueries, lastContactAtSql - is the
 * same expression the consumer uses, imported, never retyped.
 *
 * The verdicts come from the REAL gates: `candidateFromRow` + `planProspectRun` for gate 1 and the cap,
 * `getCompanyPostingsForKey` + `companyFactRefusal` for gate 2. Nothing here re-implements a rule.
 *
 * Usage: npx tsx --env-file=.env scripts/measure/ownership-blocked-signals.ts
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { LEADERSHIP_ROLE_GROUPS } from "@/lib/hiring/leadership";
import { getCompanyPostingsForKey } from "@/lib/hiring/queries";
import { lastContactAtSql } from "@/lib/outreach/lastContact";
import { openCycleRowSql } from "@/lib/followUp/openCycle";
import { activeMemberStateSql } from "@/lib/sequences/activeMembership";
import { verifiedLeaderAtSql } from "@/lib/prospecting/producer";
import {
  candidateFromRow,
  companyFactRefusal,
  planProspectRun,
  AUTO_PROSPECTING_DAILY_CAP,
  type CandidateRawRow,
  type ProspectCandidate,
} from "@/lib/prospecting/plan";

/** Same per-signal fan-out the consumer uses. */
const CANDIDATES_PER_SIGNAL = 5;
const NO_OWNER = "00000000-0000-0000-0000-000000000000";

type Row = CandidateRawRow & { created_at: string; owner_name: string | null };

async function readAll(): Promise<Row[]> {
  const rank = sql.join(LEADERSHIP_ROLE_GROUPS.map((g) => sql`${g}`), sql`, `);
  const rows = await db.execute<Row>(sql`
    select s.id::text as signal_id, s.company_key, s.data as signal_data, s.created_at::text as created_at,
      p.id::text as person_id, p.first_name, p.last_name, p.job_title, p.role_group, p.company,
      p.preferred_language, p.country, p.email_status,
      coalesce(b.id::text, ${NO_OWNER}) as bd_id,
      coalesce(b.name, 'NONE') as bd_name,
      b.name as owner_name,
      b.signature_html as bd_signature_html,
      coalesce(b.auto_prospecting_enabled, false) as bd_enabled,
      exists (select 1 from email_account ea where ea.bd_id = b.id and ea.status = 'connected') as bd_has_mailbox,
      exists (select 1 from sequence_member sm where sm.person_id = p.id and ${activeMemberStateSql("sm")}) as in_active_sequence,
      (exists (select 1 from task t where t.person_id = p.id and t.status = 'open')
        or exists (select 1 from follow_up_queue_item where follow_up_queue_item.person_id = p.id and follow_up_queue_item.cycle_started_on is not null and ${openCycleRowSql()})
      ) as open_follow_up,
      exists (select 1 from prospect_draft pd where pd.person_id = p.id and pd.outcome = 'drafted') as already_drafted,
      ${lastContactAtSql(sql`p.id`, sql`(select max(pbc.last_message_at) from person_bd_connection pbc where pbc.person_id = p.id)`)} as last_touch_at
    from (
      select s0.* from signal s0
      where s0.source = 'hiring' and s0.consumed_at is null
      order by s0.created_at, s0.id
    ) s
    cross join lateral (
      select p1.* from person p1
      where ${verifiedLeaderAtSql("p1", "s.company_key")}
      order by array_position(array[${rank}]::text[], p1.role_group), p1.id
      limit ${CANDIDATES_PER_SIGNAL}
    ) p
    left join bd b on b.id = p.owner_bd_id
    order by s.created_at, s.id, array_position(array[${rank}]::text[], p.role_group), p.id
  `);
  return Array.from(rows);
}

function label(c: ProspectCandidate): string {
  return `${(c.firstName ?? "-")} ${(c.lastName ?? "-")}`.slice(0, 26).padEnd(26) + ` ${(c.roleGroup ?? "-").slice(0, 16).padEnd(16)}`;
}

async function main() {
  const rows = await readAll();
  const byRow = new Map(rows.map((r) => [`${r.signal_id}:${r.person_id}`, r]));
  const real = rows.map(candidateFromRow);
  // The counterfactual: ownership solved and a mailbox present, nothing else changed. Everything that still refuses
  // here refuses for a reason an owner cannot fix, and would SPEND the signal.
  const forced: ProspectCandidate[] = real.map((c) => ({ ...c, bdEnabled: true, bdHasMailbox: true }));

  const nowDate = new Date();
  const realPlan = planProspectRun(real, new Map(), nowDate);
  const forcedPlan = planProspectRun(forced, new Map(), nowDate);
  const realBySignal = new Map(realPlan.map((d) => [d.signalId, d]));

  const created = new Map(rows.map((r) => [r.signal_id, r.created_at.slice(0, 10)]));
  const companyOf = new Map(rows.map((r) => [r.signal_id, r.company_key]));

  console.log(`\nunconsumed hiring signals: ${forcedPlan.length}   (candidate rows read: ${rows.length})`);
  console.log(`daily cap per BD: ${AUTO_PROSPECTING_DAILY_CAP}\n`);

  for (const d of forcedPlan) {
    const key = companyOf.get(d.signalId) ?? "?";
    const today = created.get(d.signalId) ?? "?";
    const realKind = realBySignal.get(d.signalId);
    const realStr = realKind === undefined ? "INVISIBLE to the consumer" : realKind.kind === "defer" ? `defer:${realKind.reason}` : realKind.kind === "refuse" ? `refuse:${realKind.reason}` : "draft";
    console.log(`${key.padEnd(34)} ${today}   today: ${realStr}`);

    if (d.kind === "defer") {
      console.log(`    with ownership solved: still defer:${d.reason}`);
      continue;
    }
    if (d.kind === "refuse") {
      const r = byRow.get(`${d.signalId}:${d.personId}`);
      console.log(`    with ownership solved: GATE 1 REFUSES -> ${d.reason}   (would SPEND the signal)`);
      console.log(`      ${r ? `country=${r.country ?? "-"} pref=${r.preferred_language ?? "-"} email_status=${r.email_status}` : ""}`);
      continue;
    }
    const c = d.candidate;
    const postings = await getCompanyPostingsForKey(c.companyKey);
    // EXACTLY what `draftOne` passes: the company table's display name first, the person's own `company` only as a
    // fallback. Passing `c.company` alone reported `no_company_name` for a leader whose person row has no company
    // while the company row has a perfectly good name - a refusal production would never issue.
    const g2 = companyFactRefusal(postings?.displayName ?? c.company, postings);
    const counts = `latam=${postings?.latamCount ?? "-"} us=${postings?.usCount ?? "-"} total=${postings?.totalCount ?? "-"}`;
    const owner = byRow.get(`${d.signalId}:${c.personId}`)?.owner_name ?? "NONE";
    console.log(`    pick: ${label(c)} lang=${c.language ?? "NONE"} email=${c.emailStatus} owner=${owner}`);
    console.log(`    name passed to gate 2: "${postings?.displayName ?? c.company ?? ""}"  (person.company=${c.company === null ? "null" : `"${c.company}"`})`);
    console.log(`    gate 2: ${g2 === null ? "PASSES" : `REFUSES -> ${g2}   (would SPEND the signal)`}   ${counts}`);
    console.log(`    => ${g2 === null ? "A DRAFT WOULD BE WRITTEN" : "no draft, signal spent"}`);
  }
  console.log("");
  process.exit(0);
}

void main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
