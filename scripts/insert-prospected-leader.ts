/**
 * WRITES TO PRODUCTION. Dry run by default; pass `--execute` to apply.
 *
 * Inserts ONE decision maker found through the Lusha MCP tools, assigns an owner, and fills the company's domain when
 * we did not hold one.
 *
 * WHY THE PAYLOAD IS ON THE COMMAND LINE AND NOT IN THIS FILE. avalithcc/bd-contact-intel is a PUBLIC repository and
 * git history survives deletion, so a committed one-off must carry no real name, address or phone. Its predecessor,
 * `insert-mcp-prospected-leaders.ts`, hard-coded five real payloads and has to stay untracked forever as a result. This
 * one derives nothing and remembers nothing: the record of the spend is the `audit_log` row it writes.
 *
 * WHY `email_source = 'lusha_mcp'` AND NOT 'lusha'. An MCP reveal writes NO `lusha_reveal` ledger row, so the credit
 * caps computed from that ledger understate the spend. Tagging it `lusha` would create a Contact that looks ledgered
 * and is not.
 *
 * WHY 'probable' AND NOT 'verified'. Lusha's confidence is a letter, not proof of delivery - it has graded a dead
 * domain A+ before. Nothing in this system promotes probable to verified, not even an inbound reply.
 *
 * GUARDS, each of which refuses the whole run:
 *  1. The address parses through the app's own Lusha guard (`pickEmail`) and sits on the company's domain. An earlier
 *     reveal took whichever address arrived first and wrote a former employer's.
 *  2. The `company` row exists. Its domain is filled only when currently null; a different stored domain refuses,
 *     because overwriting one is a decision, not a backfill.
 *  3. No person row holds the LinkedIn profile key - MERGED-AWAY ROWS INCLUDED, since `person_profile_key_unique` is a
 *     plain unique over the whole table and a merged row would turn into a rollback at write time.
 *  4. No live person holds the address, and no live person has the same name at the same company.
 *  5. The owner BD exists. Its `auto_prospecting_enabled` and mailbox state are PRINTED, not asserted: a contact
 *     inserted for a human to write to is useful whether or not the automatic path could act on it. What IS printed
 *     loudly is whether this company has an open posting, because without one the producer emits no signal at all.
 *  6. The rehearsal: every write is applied in a transaction, read back through the same predicates, and rolled back.
 *
 * `bulkAssignOwner` runs AFTER that transaction and owns its own, which is why the owner is also set on the INSERT:
 * the insert makes the row owned, and the bulk call stamps the sticky manual marker that stops the 03:00 recompute
 * from reassigning it. Verified by reading `person_property_history`, never from a return value.
 *
 * REVERT: `update person set email_status = 'none' where id = <the id in the audit row>` neutralises it for the
 * producer's gate. A plain delete is safe only until a draft exists; after that `sequence_member.person_id` has no
 * onDelete and the delete either fails on the FK or erases draft history with it.
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/insert-prospected-leader.ts \
 *     --email=... --first=... --last=... --title=... --country=... [--city=...] \
 *     --company-key=... --company-domain=... --role-group=c_level_business \
 *     --profile-key=... --lusha-id=... --request-id=... --credits=1 [--execute]
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { auditLog, person } from "@/db/schema";
import { bulkAssignOwner } from "@/lib/contacts/bulkOwnerDb";
import { normalizeProfileKey } from "@/lib/csv";
import { normalizeDomain, pickEmail } from "@/lib/lusha/parse";

const ACTOR_BD_ID = "c4e4270c-91d2-4785-9375-e6436f676403";
const SOURCE = "lusha_mcp";
const ACTION = "insert_prospected_leader";
const ROLE_GROUPS = ["c_level_tech", "c_level_business", "eng_leadership", "engineering_manager"] as const;
const ROLLBACK = Symbol("dry run");

const arg = (name: string): string | null => {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3).trim() || null : null;
};
const need = (name: string): string => {
  const v = arg(name);
  if (!v) throw new Error(`--${name}= is required`);
  return v;
};

type Guarded = {
  email: string; emailNormalized: string; first: string; last: string; title: string;
  country: string; city: string | null; companyKey: string; companyDisplay: string; domain: string;
  roleGroup: (typeof ROLE_GROUPS)[number]; profileKey: string;
};

async function guard(): Promise<Guarded> {
  const email = need("email");
  const domain = normalizeDomain(need("company-domain"));
  if (!domain) throw new Error("--company-domain= did not normalise to a domain");

  // GUARD 1 - the app's own Lusha email guard, with the company domain as the only accepted one.
  const pick = pickEmail([{ email, type: "work" }], [domain]);
  if (!pick.ok) throw new Error(`GUARD 1 FAILED: ${email} is not an acceptable work address on ${domain} (${pick.reason})`);
  const chosen = pick.value;

  const roleGroup = need("role-group") as (typeof ROLE_GROUPS)[number];
  if (!ROLE_GROUPS.includes(roleGroup)) throw new Error(`GUARD 1 FAILED: --role-group must be one of ${ROLE_GROUPS.join(", ")}`);
  const profileKey = normalizeProfileKey(need("profile-key"));
  if (!profileKey) throw new Error("GUARD 1 FAILED: --profile-key= did not normalise");

  const companyKey = need("company-key");
  // GUARD 2 - the company must exist; its domain is filled only when null.
  const [co] = await db.execute<{ display_name: string; domain: string | null }>(
    sql`select display_name, domain from company where company_key = ${companyKey}`,
  );
  if (!co) throw new Error(`GUARD 2 FAILED: no company row for '${companyKey}'`);
  if (co.domain !== null && normalizeDomain(co.domain) !== domain) {
    throw new Error(`GUARD 2 FAILED: company '${companyKey}' already holds domain '${co.domain}', not '${domain}'; overwriting one is a decision`);
  }

  const first = need("first");
  const last = need("last");

  // GUARD 3 - the profile key, across EVERY row including merged-away ones.
  const [byKey] = await db.execute<{ n: number }>(sql`select count(*)::int as n from person where profile_key = ${profileKey}`);
  if (Number(byKey!.n) > 0) throw new Error(`GUARD 3 FAILED: ${Number(byKey!.n)} person row(s) already hold this LinkedIn profile key`);

  // GUARD 4 - the address, and the same name at the same company, among LIVE rows.
  const [byEmail] = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from person where merged_into_id is null and lower(email) = ${chosen.toLowerCase()}`,
  );
  if (Number(byEmail!.n) > 0) throw new Error(`GUARD 4 FAILED: a live contact already holds this address`);
  const [byName] = await db.execute<{ n: number }>(sql`
    select count(*)::int as n from person
    where merged_into_id is null and company_key = ${companyKey}
      and lower(coalesce(first_name, '')) = ${first.toLowerCase()} and lower(coalesce(last_name, '')) = ${last.toLowerCase()}
  `);
  if (Number(byName!.n) > 0) throw new Error(`GUARD 4 FAILED: a live contact with this name already exists at '${companyKey}'`);

  return {
    email: chosen, emailNormalized: chosen.toLowerCase(), first, last, title: need("title"),
    country: need("country"), city: arg("city"), companyKey, companyDisplay: co.display_name, domain,
    roleGroup, profileKey,
  };
}

async function context(g: Guarded) {
  const [owner] = await db.execute<{ name: string; auto: boolean; mailbox: number }>(sql`
    select b.name, b.auto_prospecting_enabled as auto,
           (select count(*)::int from email_account ea where ea.bd_id = b.id) as mailbox
    from bd b where b.id = ${ACTOR_BD_ID}::uuid
  `);
  if (!owner) throw new Error(`GUARD 5 FAILED: no bd row for the owner`);
  const [posts] = await db.execute<{ n: number }>(sql`select count(*)::int as n from job_posting where company_key = ${g.companyKey}`);
  const [sig] = await db.execute<{ n: number }>(sql`select count(*)::int as n from signal where company_key = ${g.companyKey} and source = 'hiring' and consumed_at is null`);
  console.log(`\n  owner                 : ${owner.name} (auto_prospecting=${owner.auto}, mailboxes=${owner.mailbox})`);
  console.log(`  company               : ${g.companyDisplay} [${g.companyKey}] domain -> ${g.domain}`);
  console.log(`  job postings on file  : ${Number(posts!.n)}`);
  console.log(`  unconsumed hiring sig : ${Number(sig!.n)}`);
  // Not "nothing will ever fire". The row satisfies `verifiedLeaderAtSql` (leadership role_group + probable email), so
  // the company is ARMED: the first fresh open IT posting makes the producer emit a hiring signal and the consumer
  // pick this contact, provided the owner still has auto_prospecting on. What that produces is an unreviewed,
  // unapproved draft - the bulk approval gate keeps a human in front of any send - but it also SPENDS that signal if a
  // planner gate then refuses it. Said out loud here because the first version of this line claimed the opposite.
  if (Number(posts!.n) === 0) {
    console.log(`  NOTE: no posting today, so the producer emits NO signal yet and this contact is for a human to write to.`);
    console.log(`        It IS armed: the first fresh open IT posting at this company can produce an unreviewed draft,`);
    console.log(`        and a planner refusal at that point spends the signal for 30 days.`);
  }
}

const writes = async (tx: Parameters<Parameters<typeof db.transaction>[0]>[0], g: Guarded) => {
  const dom = await tx.execute(sql`update company set domain = ${g.domain}, updated_at = now() where company_key = ${g.companyKey} and domain is null`);
  // Recorded only when a row actually changed. The statement is a no-op when the domain was already this value, and an
  // audit row claiming `domainFilled` for a write that did nothing is a lie in the one place that remembers the run.
  const domainFilled = Number((dom as unknown as { count?: number }).count ?? 0) > 0 ? g.domain : null;
  const [row] = await tx
    .insert(person)
    .values({
      profileKey: g.profileKey, firstName: g.first, lastName: g.last,
      email: g.email, emailNormalized: g.emailNormalized, emailStatus: "probable", emailSource: SOURCE,
      company: g.companyDisplay, companyKey: g.companyKey, jobTitle: g.title, roleGroup: g.roleGroup,
      city: g.city, country: g.country, ownerBdId: ACTOR_BD_ID, sourceKey: SOURCE, updatedByBdId: ACTOR_BD_ID,
    })
    .returning({ id: person.id });
  // Written INSIDE the transaction and never inside an `if`: the credits were spent whether or not the row lands.
  await tx.insert(auditLog).values({
    actorBdId: ACTOR_BD_ID,
    action: ACTION,
    metadata: {
      personId: row!.id, companyKey: g.companyKey, roleGroup: g.roleGroup, emailSource: SOURCE,
      lushaId: arg("lusha-id"), requestId: arg("request-id"), creditsCharged: Number(arg("credits") ?? 0),
      domainFilled,
    },
  });
  return row!.id;
};

async function main() {
  const execute = process.argv.includes("--execute");
  const g = await guard();
  await context(g);
  console.log(`\n  would insert          : ${g.roleGroup} at ${g.companyKey}, email_status=probable, source=${SOURCE}, owner set`);

  // GUARD 6 - the rehearsal: apply everything, read it back through the same predicates, throw it away.
  await db
    .transaction(async (tx) => {
      const id = await writes(tx, g);
      const [back] = await tx.execute<{ email_status: string; owned: boolean; rg: string; co_domain: string | null }>(sql`
        select p.email_status, p.owner_bd_id is not null as owned, p.role_group as rg,
               (select c.domain from company c where c.company_key = p.company_key) as co_domain
        from person p where p.id = ${id}::uuid
      `);
      if (!back) throw new Error("GUARD 6 FAILED: the inserted row could not be read back");
      if (back.email_status !== "probable" || !back.owned || back.rg !== g.roleGroup) throw new Error(`GUARD 6 FAILED: read back as ${JSON.stringify(back)}`);
      if (normalizeDomain(back.co_domain ?? "") !== g.domain) throw new Error(`GUARD 6 FAILED: the company domain read back as ${back.co_domain}`);
      console.log(`  rehearsal             : row reads back probable + owned + ${g.roleGroup}, company domain ${back.co_domain}`);
      throw ROLLBACK;
    })
    .catch((e: unknown) => { if (e !== ROLLBACK) throw e; });

  if (!execute) {
    console.log(`\nDRY RUN. Rolled back, nothing written. Re-run with --execute.\n`);
    process.exit(0);
  }

  const personId = await db.transaction((tx) => writes(tx, g));
  // Its own transaction by design, which is why it cannot be fused above. This is what stamps the sticky marker.
  const considered = await bulkAssignOwner([personId], ACTOR_BD_ID, ACTOR_BD_ID, { mode: "ids" });

  // Verified by READING, never from a return value.
  const [v] = await db.execute<Record<string, unknown>>(sql`
    select p.email_status, p.owner_bd_id is not null as owner_set, p.role_group, p.country,
           (select c.domain from company c where c.company_key = p.company_key) as company_domain,
           exists (select 1 from person_property_history h where h.person_id = p.id and h.property = 'ownerBdId' and h.source = 'edit') as manual_marker
    from person p where p.id = ${personId}::uuid
  `);
  console.log(`\n  inserted              : ${personId}`);
  console.log(`  bulkAssignOwner       : considered ${considered} row(s)`);
  for (const [k, val] of Object.entries(v ?? {})) console.log(`  ${k.padEnd(21)} : ${String(val)}`);
  if (!v || v.owner_set !== true || v.email_status !== "probable" || v.manual_marker !== true) throw new Error("VERIFY FAILED: read back wrong (manual_marker must be true, or the 03:00 recompute can move the owner)");
  console.log(`  verified.\n`);
  process.exit(0);
}

void main().catch((e) => {
  console.error(`\n${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
