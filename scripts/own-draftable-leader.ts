/**
 * Makes ONE imported leader draftable by the auto-prospecting consumer: writes the person's own country (so a draft
 * language resolves) and then gives them an owner (so the consumer can see them at all).
 *
 * WHY A WRONG WRITE HERE IS SILENT AND EXPENSIVE. `recordOutcome` (src/lib/prospecting/consumer.ts) stamps
 * `consumed_at` in the claim UPDATE BEFORE it branches on drafted-vs-refused, so an OWNED row that is then refused
 * permanently spends its company's hiring signal and gets nothing for it. The producer will not mint a replacement
 * while a signal under 30 days old exists. An ownerless row is merely invisible and costs nothing. So the failure mode
 * is not an exception - it is a sales opportunity quietly destroyed, and the three preconditions (a resolvable
 * language, the planner's gate 2, an owner) must be satisfied IN THAT ORDER, owner last.
 *
 * WHY THE DRY RUN RUNS THE REAL WRITE AND ROLLS IT BACK. A hand-written list of the things that can refuse is a copy
 * that goes stale the first time a rule is added, and this path has rules in three different modules: the planner's
 * `blocker`, gate 2, and the Sequence roster (`unreachable`, `client`, `suppressed`, `unmapped_market`, `duplicate`,
 * `company_limit`). An adversarial review of the first version of this file found FOUR refusals its hand-rolled guards
 * missed, every one of which would have spent the signal. So guard 6 below applies the country inside a transaction,
 * runs `planProspectRun` AND the real `addMembersInTx` over the resulting state, and throws the whole transaction
 * away. `produceHiringSignals` in src/lib/prospecting/producer.ts uses the same device for the same reason: "runs the
 * real statement and rolls it back, so the count is exactly what an execute would write."
 *
 * WHAT IT STILL CANNOT PROMISE. `invalid_model_output` and `banned_vocabulary` are decided by the model AFTER the
 * signal is claimed, so no guard can rule them out. Nor can the rehearsal see the future: roster state at 07:30 ART
 * (the company member limit, a contact gone live in another Sequence) may differ from now. And `resolveCountry` is
 * built from the RUNTIME's ICU data, so a borderline country name could in principle resolve here and not on the
 * server that writes the draft - pass a canonical English display name, not a local or abbreviated one. A clean dry
 * run means every rule that can be checked in advance passes, not that a draft is certain.
 *
 * WHY `updateContactProperty` (SINGULAR) AND NOT AN UPDATE OR THE LOCATION BATCH. It is the same writer the contact
 * record's property rows use: it writes `person_property_history` beside the value in one transaction, and this value
 * decides which language a stranger is cold-emailed in. The three-field `planLocationEdit` batch is deliberately NOT
 * used: it TRIMS each new value and compares it to the untrimmed stored one, so passing city and region back
 * "unchanged" rewrites a stored " Madrid " to "Madrid" and writes a history row for a field this script never learned.
 *
 * WHY `bulkAssignOwner` AND NOT AN UPDATE. `person.owner_bd_id` is recomputed nightly at 03:00 under the last-worked
 * rule (src/app/api/owners/recompute/route.ts), which skips only a person carrying a MANUAL owner marker: a
 * `person_property_history` row with property 'ownerBdId' and source 'edit'. A bare UPDATE is handed back tonight,
 * silently.
 *
 * KNOWN RACE, ACCEPTED. The guards and the two writes are several round trips apart, and `bulkAssignOwner` does not
 * re-assert that the owner is still null. If a human claimed the contact in that window this would overwrite them.
 * The window is seconds on a one-off run and the alternative is reimplementing the owner write.
 *
 * RE-RUN. Safe: guard 2 accepts a stored country EQUAL to the requested one, so a run that wrote the country and then
 * failed before the owner can simply be repeated.
 *
 * WHY THE ID IS AN ARGUMENT. This repository is PUBLIC, and git history survives deletion. Nothing identifying is in
 * this file; the target arrives on the command line and the durable record is the `audit_log` row at the end.
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/own-draftable-leader.ts --person=<uuid> --country="..." --reason="..."
 *   npx tsx --env-file=.env scripts/own-draftable-leader.ts --person=<uuid> --country="..." --reason="..." --execute
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { auditLog } from "@/db/schema";
import { bulkAssignOwner } from "@/lib/contacts/bulkOwnerDb";
import { updateContactProperty } from "@/lib/contacts/propertyEditDb";
import { getCompanyPostingsForKey } from "@/lib/hiring/queries";
import { lastContactAtSql } from "@/lib/outreach/lastContact";
import { openCycleRowSql } from "@/lib/followUp/openCycle";
import { activeMemberStateSql } from "@/lib/sequences/activeMembership";
import { addMembersInTx } from "@/lib/sequences/rosterQueries";
import { listSuppressionRules } from "@/lib/sequences/suppressionQueries";
import { ensureAutoSequence } from "@/lib/prospecting/autoSequence";
import { verifiedLeaderAtSql } from "@/lib/prospecting/producer";
import { resolveProspectLanguage } from "@/lib/prospecting/language";
import { candidateFromRow, companyFactRefusal, planProspectRun, type CandidateRawRow } from "@/lib/prospecting/plan";

const OWNER_BD_ID = "c4e4270c-91d2-4785-9375-e6436f676403";
const ACTION = "own_draftable_leader";
/** Provenance for a value learned through the Lusha MCP tool, whose credits leave no `lusha_reveal` ledger row.
 * Never 'lusha': that would claim a ledger entry that does not exist. */
const VALUE_SOURCE = "lusha_mcp";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLLBACK = Symbol("rehearsal");

type Target = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  job_title: string | null;
  role_group: string | null;
  company: string | null;
  company_key: string | null;
  country: string | null;
  preferred_language: string | null;
  email: string | null;
  email_status: string | null;
  owner_bd_id: string | null;
  merged: boolean;
};

function arg(name: string): string {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3).trim() ?? "";
}

/** The candidate row for one person, as `readCandidates` builds it: the same imported expressions, no second copy. */
function candidateSql(personId: string, bdId: string, enabled: boolean, mailbox: boolean) {
  return sql`
    select 'rehearsal'::text as signal_id, p.company_key, '{}'::jsonb as signal_data,
      p.id::text as person_id, p.first_name, p.last_name, p.job_title, p.role_group, p.company,
      p.preferred_language, p.country, p.email_status,
      ${bdId}::text as bd_id, 'owner'::text as bd_name, null::text as bd_signature_html,
      ${enabled} as bd_enabled, ${mailbox} as bd_has_mailbox,
      exists (select 1 from sequence_member sm where sm.person_id = p.id and ${activeMemberStateSql("sm")}) as in_active_sequence,
      (exists (select 1 from task t2 where t2.person_id = p.id and t2.status = 'open')
        or exists (select 1 from follow_up_queue_item where follow_up_queue_item.person_id = p.id and follow_up_queue_item.cycle_started_on is not null and ${openCycleRowSql()})
      ) as open_follow_up,
      exists (select 1 from prospect_draft pd where pd.person_id = p.id and pd.outcome = 'drafted') as already_drafted,
      ${lastContactAtSql(sql`p.id`, sql`(select max(pbc.last_message_at) from person_bd_connection pbc where pbc.person_id = p.id)`)} as last_touch_at
    from person p where p.id = ${personId}::uuid
  `;
}

async function main() {
  const execute = process.argv.includes("--execute");
  const personId = arg("person").toLowerCase();
  const country = arg("country");
  const reason = arg("reason");

  if (!UUID.test(personId)) throw new Error("--person=<uuid> is required");
  if (country.length < 2) throw new Error('--country="..." is required (the PERSON\'s own country, as a display name)');
  if (reason.length < 20) throw new Error('--reason="..." is required and must say where the country came from (at least 20 characters)');

  const [t] = [
    ...(await db.execute<Target>(sql`
      select p.id::text as id, p.first_name, p.last_name, p.job_title, p.role_group, p.company, p.company_key,
             p.country, p.preferred_language, p.email, p.email_status,
             p.owner_bd_id::text as owner_bd_id, p.merged_into_id is not null as merged
      from person p where p.id = ${personId}::uuid
    `)),
  ];

  // GUARD 1 - identity.
  if (!t) throw new Error(`no person ${personId}`);
  if (t.merged) throw new Error(`${personId} is a merge loser; it is hidden everywhere`);
  if (t.owner_bd_id !== null) throw new Error(`${personId} is already owned; a human took this contact, and that outranks this script`);
  if (!t.company_key) throw new Error(`${personId} has no company_key, so no hiring signal can ever match it`);

  console.log(`\n  ${t.first_name ?? ""} ${t.last_name ?? ""} - ${t.job_title ?? "-"}`);
  console.log(`  role_group=${t.role_group ?? "-"}  company_key=${t.company_key}  person.company=${t.company === null ? "null" : `"${t.company}"`}`);
  console.log(`  stored country=${t.country === null ? "null" : `"${t.country}"`}  email=${t.email ? "present" : "MISSING"}  email_status=${t.email_status ?? "-"}`);

  // GUARD 2 - never overwrite a stored country; a different value is a disagreement for a human to settle. An equal
  // value is a re-run of an interrupted attempt and is allowed through.
  const alreadyWritten = (t.country ?? "").trim() !== "";
  if (alreadyWritten && (t.country ?? "").trim() !== country) {
    throw new Error(`${personId} already has country "${t.country}"; refusing to overwrite it with "${country}"`);
  }
  if (alreadyWritten) console.log(`  country already stored and equal; this is a re-run, only the owner is missing`);

  // GUARD 3 - the generator's own resolver, called. A REAL country that resolves to nothing (Canada, Finland,
  // Germany) is a refusal BY DESIGN. The company's country is never consulted: only the person's.
  const language = resolveProspectLanguage(t.preferred_language, country);
  console.log(`  resolveProspectLanguage(${t.preferred_language ?? "null"}, "${country}") = ${language ?? "NONE"}`);
  if (language === null) throw new Error(`"${country}" resolves to no draft language; this row would refuse with language_unknown and SPEND the signal`);
  // `es` or `en`, mirroring `draftOne`'s own predicate (consumer.ts), NOT merely "something resolved". A DECLARED
  // `preferred_language` wins over the country, `MessageLanguage` includes 'pt', and the planner's `blocker` only
  // checks that the language is truthy - so a 'pt' contact passes both the planner and the rehearsal's planner step
  // and is then refused with language_unknown after the signal is already claimed. There is no Portuguese draft.
  if (language !== "es" && language !== "en") {
    throw new Error(`language resolves to "${language}", and the draft path has only es and en; draftOne would refuse with language_unknown and SPEND the signal`);
  }

  // GUARD 4 - gate 2, with the argument `draftOne` passes: the company table's display name first.
  const postings = await getCompanyPostingsForKey(t.company_key);
  const nameForGate = postings?.displayName ?? t.company;
  const refusal = companyFactRefusal(nameForGate, postings);
  console.log(`  gate 2 name="${nameForGate ?? ""}"  latam=${postings?.latamCount ?? "-"} us=${postings?.usCount ?? "-"} total=${postings?.totalCount ?? "-"}  =>  ${refusal ?? "PASSES"}`);
  if (refusal) throw new Error(`the planner would refuse with ${refusal}; owning this row spends the signal for nothing`);

  // GUARD 5 - the owner.
  const [owner] = [
    ...(await db.execute<{ name: string; auto: boolean; mailbox: boolean }>(sql`
      select b.name, b.auto_prospecting_enabled as auto,
             exists (select 1 from email_account ea where ea.bd_id = b.id and ea.status = 'connected') as mailbox
      from bd b where b.id = ${OWNER_BD_ID}::uuid
    `)),
  ];
  if (!owner) throw new Error(`owner bd ${OWNER_BD_ID} not found`);
  if (!owner.auto) throw new Error(`owner ${owner.name} has auto_prospecting_enabled = false; the consumer would never read this row`);
  if (!owner.mailbox) throw new Error(`owner ${owner.name} has no connected mailbox; the planner would defer with no_mailbox`);
  console.log(`  owner: ${owner.name}  auto=${owner.auto} mailbox=${owner.mailbox}`);

  // Alias-aware, because the consumer matches a leader to a signal through `company_alias` too. Counting only the
  // exact key reports "nothing to unlock" for a leader filed under an alias of the signal's company.
  const [signals] = [
    ...(await db.execute<{ n: number }>(sql`
      select count(*)::int as n from signal s
      where s.source = 'hiring' and s.consumed_at is null
        and (s.company_key = ${t.company_key}
             or exists (select 1 from company_alias ca where ca.alias_key = ${t.company_key} and ca.company_key = s.company_key))
    `)),
  ];
  console.log(`  unconsumed hiring signals reachable from ${t.company_key}: ${signals?.n ?? 0}${(signals?.n ?? 0) === 0 ? "   (nothing to unlock today)" : ""}`);

  // GUARD 6 - THE REHEARSAL. The country is applied, every downstream rule is RUN against the resulting state, and
  // the whole transaction is thrown away. This is the only guard that can see the roster's rules.
  let rehearsed = "";
  await db
    .transaction(async (tx) => {
      await tx.execute(sql`update person set country = ${country} where id = ${personId}::uuid`);

      const [row] = [...(await tx.execute<CandidateRawRow>(candidateSql(personId, OWNER_BD_ID, owner.auto, owner.mailbox)))];
      if (!row) throw new Error(`could not build a candidate row for ${personId}`);
      const candidate = candidateFromRow(row);
      console.log(`\n  planner inputs: lang=${candidate.language ?? "NONE"} email=${candidate.emailStatus} in_seq=${candidate.inActiveSequence} follow_up=${candidate.openFollowUp} drafted=${candidate.alreadyDrafted} last_touch=${candidate.lastTouchAt?.toISOString() ?? "never"}`);
      const [decision] = planProspectRun([candidate], new Map(), new Date());
      if (!decision || decision.kind !== "draft") {
        const why = decision && "reason" in decision ? decision.reason : "no decision";
        throw new Error(`the planner would not draft this row (${decision?.kind ?? "none"}: ${why}); owning it only spends the signal`);
      }
      console.log(`  planner gate 1: PASSES`);

      // The roster is where `unreachable`, `client`, `suppressed`, `unmapped_market`, `duplicate` and `company_limit`
      // live, and a rejection there is recorded as `sequence_rejected` with the signal already claimed.
      const sequenceId = await ensureAutoSequence(tx, OWNER_BD_ID, owner.name);
      if (!sequenceId) throw new Error(`no auto Sequence could be resolved for ${owner.name}; recordOutcome would throw NoMailbox`);
      const added = await addMembersInTx(tx, OWNER_BD_ID, sequenceId, [personId], await listSuppressionRules());
      if (!added.ok) throw new Error(`the auto Sequence could not be locked (${added.error}); aborting`);
      if (added.accepted.length !== 1) {
        const r = added.rejected[0]?.reason ?? "unknown";
        throw new Error(`the Sequence roster would reject this contact (${r}), recorded as sequence_rejected with the signal already spent`);
      }
      rehearsed = `roster: ACCEPTS (sequence ${sequenceId})`;
      console.log(`  ${rehearsed}`);
      throw ROLLBACK;
    })
    .catch((e: unknown) => {
      if (e !== ROLLBACK) throw e;
    });
  console.log(`  rehearsal rolled back; nothing above was kept.`);

  if (!execute) {
    console.log(`\nDRY RUN. Nothing written. Repeat with --execute.\n`);
    process.exit(0);
  }

  // WRITE 1 - the country alone. Language before owner, always: this state is still invisible to the consumer.
  if (!alreadyWritten) await updateContactProperty(personId, "country", country, OWNER_BD_ID);

  const [afterCountry] = [
    ...(await db.execute<{ country: string | null; preferred_language: string | null }>(sql`
      select country, preferred_language from person where id = ${personId}::uuid
    `)),
  ];
  const storedLanguage = resolveProspectLanguage(afterCountry?.preferred_language, afterCountry?.country);
  console.log(`\n  write 1 done: stored country="${afterCountry?.country ?? "null"}" -> language ${storedLanguage ?? "NONE"}`);
  if (storedLanguage === null) throw new Error("the STORED country does not resolve; refusing to assign an owner. The row stays invisible, which costs nothing.");

  // WRITE 2 - the owner. The return value is rows CONSIDERED, not rewritten: the read below is the answer.
  const considered = await bulkAssignOwner([personId], OWNER_BD_ID, OWNER_BD_ID, { mode: "ids" });
  console.log(`  write 2 done: bulkAssignOwner considered ${considered} row(s)`);

  // Verified by READING. `draftable_by_consumer` is the real predicate - `verifiedLeaderAtSql` plus an unconsumed
  // signal - not merely "the owner has the switch on", which is what an earlier version of this check claimed.
  const [after] = [
    ...(await db.execute<{ country: string | null; country_history: boolean; owner_set: boolean; manual_marker: boolean; draftable_by_consumer: boolean }>(sql`
      select p.country,
             exists (
               select 1 from person_property_history h
               where h.person_id = p.id and h.property = 'country' and h.new_value = ${country}
             ) as country_history,
             p.owner_bd_id = ${OWNER_BD_ID}::uuid as owner_set,
             exists (select 1 from person_property_history h where h.person_id = p.id and h.property = 'ownerBdId' and h.source = 'edit') as manual_marker,
             exists (
               select 1 from signal s
               where s.source = 'hiring' and s.consumed_at is null and ${verifiedLeaderAtSql("p", "s.company_key")}
                 and exists (select 1 from bd b where b.id = p.owner_bd_id and b.auto_prospecting_enabled = true)
             ) as draftable_by_consumer
      from person p where p.id = ${personId}::uuid
    `)),
  ];
  const verified = after?.owner_set === true && after?.manual_marker === true;
  console.log(`\n  country              : ${after?.country ?? "null"}`);
  // Tied to THIS value, not merely to the existence of some country row: a person who already had a country change
  // on file would otherwise satisfy a bare `property = 'country'` check without this run writing anything.
  console.log(`  country history      : ${after?.country_history}   (informational: a country that arrived with an import has no history row, and a re-run skips write 1)`);
  console.log(`  owner set            : ${after?.owner_set}`);
  console.log(`  manual marker        : ${after?.manual_marker}   (false means tonight's 03:00 recompute undoes this)`);
  console.log(`  consumer can draft it: ${after?.draftable_by_consumer}`);

  // Written whatever happened, and carrying the verdict, so a failed run leaves a record too. Nothing else stores the
  // REASON, and `metadata.verified` keeps this row from claiming a success it did not get.
  await db.insert(auditLog).values({
    actorBdId: OWNER_BD_ID,
    personId,
    action: ACTION,
    metadata: {
      reason,
      country,
      valueSource: VALUE_SOURCE,
      companyKey: t.company_key,
      language: storedLanguage,
      ownerBdId: OWNER_BD_ID,
      verified,
      ownerSet: after?.owner_set ?? false,
      manualMarker: after?.manual_marker ?? false,
      draftableByConsumer: after?.draftable_by_consumer ?? false,
    },
  });

  if (!verified) throw new Error("VERIFICATION FAILED: the owner or its sticky marker is missing (an audit_log row records this)");
  console.log(`\n  verified. Revert: clear person.country, set owner_bd_id back to null, delete the two person_property_history rows.\n`);
  process.exit(0);
}

void main().catch((e) => {
  console.error(`\n${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
