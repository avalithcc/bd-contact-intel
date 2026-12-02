/**
 * Auto-prospecting against a scratch database: the producer (idempotent, verified decision-makers only), the consumer (switch,
 * gate 2 refusal recorded, in-play skips, a signal worked once) and the screen read. The model is a fake: no call leaves the process.
 *
 * Opt-in and fail-closed like the other files here: `npm run test:db`, DATABASE_URL pointing at a database whose name ends in `_e2e`.
 * Every row is created under a per-run token and removed afterwards.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { assertScratchDatabaseUrl } from "../launch-readiness/scratchDbGuard";

assertScratchDatabaseUrl(process.env.DATABASE_URL);

const run = randomUUID().slice(0, 8);
const key = (name: string) => `zz-${run}-${name}`;
const companyKeys: string[] = [];
const bdIds: string[] = [];
const sequenceIds: string[] = [];

type Seed = { ck: string; personId: string; bdId: string };

async function seed(name: string, o: { emailStatus?: string; enabled?: boolean; closed?: boolean; bdId?: string; roleGroup?: string; mailbox?: boolean; country?: string | null; companyCountry?: string } = {}): Promise<Seed> {
  const { db } = await import("@/db");
  const { bd, company, emailAccount, jobPosting, person, targetCompany } = await import("@/db/schema");
  const ck = key(name);
  companyKeys.push(ck);
  let bdId = o.bdId;
  if (!bdId) {
    const [b] = await db.insert(bd).values({ email: `${ck}@example.test`, name: "Bea Tester", autoProspectingEnabled: o.enabled ?? true }).returning();
    bdId = b!.id;
    bdIds.push(bdId);
    // The dedicated Sequence sends from the BD's own connected mailbox; a BD without one is deferred, never drafted for.
    if (o.mailbox !== false) await db.insert(emailAccount).values({ bdId, emailAddress: `${ck}-mbx@example.test` });
  }
  await db.insert(company).values({ companyKey: ck, displayName: `Acme ${name}`, country: o.companyCountry ?? null });
  await db.insert(targetCompany).values({ companyKey: ck, displayName: `Acme ${name}`, ats: "lever", config: {} });
  await db.insert(jobPosting).values({
    companyKey: ck, externalId: "1", title: "Senior Backend Engineer", location: "Austin, TX", url: "https://example.test/1",
    isIt: true, market: "us", postedAt: new Date(), firstSeen: new Date(), closedAt: o.closed ? new Date() : null,
  });
  const email = `${ck}@example.test`;
  const [p] = await db
    .insert(person)
    .values({ firstName: name, lastName: run, email, emailNormalized: email, emailStatus: o.emailStatus ?? "verified", emailSource: "apollo", company: `Acme ${name}`, companyKey: ck, roleGroup: o.roleGroup ?? "c_level_tech", jobTitle: "CTO", ownerBdId: bdId, country: o.country === undefined ? "Argentina" : o.country })
    .returning();
  return { ck, personId: p!.id, bdId };
}

after(async () => {
  const { db } = await import("@/db");
  const { auditLog, bd, company, emailAccount, jobPosting, person, sequence, signal, targetCompany, task } = await import("@/db/schema");
  const { inArray } = await import("drizzle-orm");
  if (sequenceIds.length) await db.delete(sequence).where(inArray(sequence.id, sequenceIds));
  // The dedicated Sequences the consumer created (members cascade).
  if (bdIds.length) await db.delete(sequence).where(inArray(sequence.ownerBdId, bdIds));
  if (companyKeys.length) {
    await db.delete(signal).where(inArray(signal.companyKey, companyKeys));
    await db.delete(task).where(inArray(task.companyKey, companyKeys));
    await db.delete(person).where(inArray(person.companyKey, companyKeys));
    await db.delete(jobPosting).where(inArray(jobPosting.companyKey, companyKeys));
    await db.delete(targetCompany).where(inArray(targetCompany.companyKey, companyKeys));
    await db.delete(company).where(inArray(company.companyKey, companyKeys));
  }
  if (bdIds.length) {
    await db.delete(auditLog).where(inArray(auditLog.actorBdId, bdIds));
    await db.delete(emailAccount).where(inArray(emailAccount.bdId, bdIds));
    await db.delete(bd).where(inArray(bd.id, bdIds));
  }
  await db.$client.end();
});

const signalsOf = async (ck: string) => {
  const { db } = await import("@/db");
  const { signal } = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  return db.select().from(signal).where(eq(signal.companyKey, ck));
};
const draftsOf = async (signalId: string) => {
  const { db } = await import("@/db");
  const { prospectDraft } = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  return db.select().from(prospectDraft).where(eq(prospectDraft.signalId, signalId));
};

const memberDraft = async (memberId: string) => {
  const { db } = await import("@/db");
  const { sequenceDraft } = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  const [d] = await db.select().from(sequenceDraft).where(eq(sequenceDraft.sequenceMemberId, memberId));
  return d!;
};

/** A model that never has to be right: it only records that it was called. */
function fakeModel(body = "Hola Ana,\n\nVi que Acme busca un backend senior.\n\nTendrás 15 minutos la semana próxima?") {
  const calls: string[] = [];
  const generate = (async (args: { prompt: string }) => {
    calls.push(args.prompt);
    return { text: JSON.stringify({ subject: "Backend senior en Acme", body }), finishReason: "stop" };
  }) as never;
  return { generate, calls };
}

async function produce(actor: string) {
  const { produceHiringSignals } = await import("@/lib/prospecting/producer");
  return produceHiringSignals(actor, { execute: true });
}

test("the producer writes one signal for a verified decision-maker and never a second for the same posting", async () => {
  const a = await seed("verified");
  const first = await produce(a.bdId);
  assert.equal((await signalsOf(a.ck)).length, 1);
  assert.ok(first.length >= 1);
  const [sig] = await signalsOf(a.ck);
  assert.equal(sig!.source, "hiring");
  assert.equal((sig!.data as { title?: string }).title, "Senior Backend Engineer");

  await produce(a.bdId);
  assert.equal((await signalsOf(a.ck)).length, 1, "a second run must not duplicate");

  // The arbiter is the database, not the producer's own SELECT: a hand-written duplicate of the same posting is refused too.
  const { db } = await import("@/db");
  const { signal } = await import("@/db/schema");
  await assert.rejects(() => db.insert(signal).values({ companyKey: a.ck, source: "hiring", data: sig!.data as object }), /signal_hiring_posting_unique|duplicate key/);
});

// Changed with gate 1 on 2026-11-19: a probable email now DOES produce a signal, because the draft it leads to
// lands in a Sequence unapproved. The producer and the planner must accept the same statuses - a signal produced
// for someone the planner refuses is wasted work, and the reverse hides opportunities with no trace.
test("a probable email produces a signal, and an unusable status does not", async () => {
  const ok = await seed("probable", { emailStatus: "probable" });
  await produce(ok.bdId);
  assert.equal((await signalsOf(ok.ck)).length, 1, "probable is draftable");

  const no = await seed("bounced", { emailStatus: "bounced" });
  await produce(no.bdId);
  assert.equal((await signalsOf(no.ck)).length, 0, "an unusable status stays out");
});

test("a verified email that is not a decision-maker produces no signal", async () => {
  const a = await seed("developer", { roleGroup: "developers" });
  await produce(a.bdId);
  assert.equal((await signalsOf(a.ck)).length, 0);
});

test("nothing is drafted for a BD who has not enabled it, and the signal stays unconsumed", async () => {
  const { consumeSignals } = await import("@/lib/prospecting/consumer");
  const a = await seed("off", { enabled: false });
  await produce(a.bdId);
  const m = fakeModel();
  await consumeSignals({ execute: true, generate: m.generate });
  const [sig] = await signalsOf(a.ck);
  assert.equal(sig!.consumedAt, null);
  assert.equal((await draftsOf(sig!.id)).length, 0);
  assert.equal(m.calls.filter((c) => c.includes("Acme off")).length, 0, "the model must never be asked to write for a BD who is off");
});

test("a draft is written once; a consumed signal is never reworked", async () => {
  const { consumeSignals } = await import("@/lib/prospecting/consumer");
  const a = await seed("drafted");
  await produce(a.bdId);
  const m = fakeModel();
  await consumeSignals({ execute: true, generate: m.generate });
  const [sig] = await signalsOf(a.ck);
  assert.ok(sig!.consumedAt);
  const drafts = await draftsOf(sig!.id);
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0]!.outcome, "drafted");
  assert.equal(drafts[0]!.personId, a.personId);
  assert.equal(drafts[0]!.body, null, "the text lives in the Sequence draft, not here");
  assert.match((await memberDraft(drafts[0]!.sequenceMemberId!)).body, /Acme/);
  const callsAfterFirst = m.calls.length;

  await consumeSignals({ execute: true, generate: m.generate });
  assert.equal((await draftsOf(sig!.id)).length, 1);
  assert.equal(m.calls.length, callsAfterFirst, "the model must not be called again for a consumed signal");
});

test("gate 2: with no concrete company fact the generator refuses, records why, and the model is never called", async () => {
  const { consumeSignals } = await import("@/lib/prospecting/consumer");
  const a = await seed("nofact");
  await produce(a.bdId);
  // The posting that justified the signal closes before the draft is written: there is nothing left to write from.
  const { db } = await import("@/db");
  const { jobPosting } = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  await db.update(jobPosting).set({ closedAt: new Date() }).where(eq(jobPosting.companyKey, a.ck));

  const m = fakeModel();
  await consumeSignals({ execute: true, generate: m.generate });
  const [sig] = await signalsOf(a.ck);
  const drafts = await draftsOf(sig!.id);
  assert.deepEqual(drafts.map((d) => [d.outcome, d.reason, d.body]), [["refused", "no_open_posting", null]]);
  assert.ok(sig!.consumedAt, "a refused signal is consumed, with the reason recorded");
  assert.equal(m.calls.length, 0);
});

test("gate 3: an open task, a recent email or an active sequence keeps a contact out, each recorded as a refusal", async () => {
  const { consumeSignals } = await import("@/lib/prospecting/consumer");
  const { db } = await import("@/db");
  const { activity, emailAccount, sequence, sequenceMember, task } = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");

  const withTask = await seed("task");
  await db.insert(task).values({ personId: withTask.personId, companyKey: withTask.ck, assignedToBdId: withTask.bdId, title: "Follow up", status: "open" });

  const withEmail = await seed("email");
  await db.insert(activity).values({ personId: withEmail.personId, actorBdId: withEmail.bdId, type: "email_sent", metadata: {} });

  const withSequence = await seed("sequence");
  const [acct] = await db.select().from(emailAccount).where(eq(emailAccount.bdId, withSequence.bdId));
  const [seq] = await db.insert(sequence).values({ name: "zz", ownerBdId: withSequence.bdId, emailAccountId: acct!.id, schedule: {} }).returning();
  sequenceIds.push(seq!.id);
  await db.insert(sequenceMember).values({ sequenceId: seq!.id, personId: withSequence.personId, state: "drafted" });

  const m = fakeModel();
  for (const s of [withTask, withEmail, withSequence]) await produce(s.bdId);
  await consumeSignals({ execute: true, generate: m.generate });

  const reasons: Record<string, string | null> = {};
  for (const [label, s] of [["task", withTask], ["email", withEmail], ["sequence", withSequence]] as const) {
    const [sig] = await signalsOf(s.ck);
    const [d] = await draftsOf(sig!.id);
    assert.equal(d!.outcome, "refused", label);
    reasons[label] = d!.reason;
  }
  assert.deepEqual(reasons, { task: "open_follow_up", email: "recent_outreach", sequence: "in_active_sequence" });
  assert.equal(m.calls.filter((c) => /Acme (task|email|sequence)/.test(c)).length, 0);
});

test("language: the person's own country decides it, not the company's, and no guess is ever written", async () => {
  const { consumeSignals } = await import("@/lib/prospecting/consumer");
  const usAtArgentineCo = await seed("us-person", { country: "United States", companyCountry: "Argentina" });
  const arAtUsCo = await seed("ar-person", { country: "Argentina", companyCountry: "United States" });
  const noCountry = await seed("no-country", { country: null, companyCountry: "United States" });
  const germany = await seed("germany", { country: "Germany", companyCountry: "Argentina" });
  const m = fakeModel();
  for (const s of [usAtArgentineCo, arAtUsCo, noCountry, germany]) await produce(s.bdId);
  await consumeSignals({ execute: true, generate: m.generate });

  const result: Record<string, unknown[]> = {};
  for (const [label, s] of [["us", usAtArgentineCo], ["ar", arAtUsCo], ["none", noCountry], ["germany", germany]] as const) {
    const [sig] = await signalsOf(s.ck);
    const [d] = await draftsOf(sig!.id);
    assert.ok(sig!.consumedAt, label);
    result[label] = [d!.outcome, d!.language, d!.reason, d!.sequenceMemberId === null ? null : (await memberDraft(d!.sequenceMemberId)).language];
  }
  assert.deepEqual(result, {
    us: ["drafted", "en", null, "en"],
    ar: ["drafted", "es", null, "es"],
    none: ["refused", null, "language_unknown", null],
    germany: ["refused", null, "language_unknown", null],
  });
  assert.equal(m.calls.filter((c) => /Acme (no-country|germany)/.test(c)).length, 0, "the model must never be asked to write without a language");
  assert.ok(m.calls.some((c) => c.includes("Acme us-person")), "the US person was drafted");
});

test("the screen read lists the draft with the signal that caused it, and refusals with their reason", async () => {
  const { listProspectDrafts } = await import("@/lib/prospecting/queries");
  const { rows } = await listProspectDrafts(500);
  const mine = rows.filter((r) => r.companyName?.includes(`Acme`) && r.personName.endsWith(run));
  assert.ok(mine.some((r) => r.outcome === "drafted" && r.signalTitle === "Senior Backend Engineer" && r.body && r.sequenceName?.startsWith("Descubrimiento automático")));
  assert.ok(mine.some((r) => r.outcome === "refused" && r.reason === "no_open_posting"));
});

test("an automatic draft lands in the dedicated Sequence, never in a hand-made one, un-reviewed and un-approved", async () => {
  const { consumeSignals } = await import("@/lib/prospecting/consumer");
  const { AUTO_SEQUENCE_PREFIX } = await import("@/lib/prospecting/autoSequence");
  const { db } = await import("@/db");
  const { emailAccount, sequence, sequenceDraft, sequenceMember } = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  const a = await seed("lands");
  const [acct] = await db.select().from(emailAccount).where(eq(emailAccount.bdId, a.bdId));
  const [mine] = await db.insert(sequence).values({ name: "Hand-made", ownerBdId: a.bdId, emailAccountId: acct!.id, schedule: {} }).returning();
  sequenceIds.push(mine!.id);
  await produce(a.bdId);
  await consumeSignals({ execute: true, generate: fakeModel().generate });

  assert.equal((await db.select().from(sequenceMember).where(eq(sequenceMember.sequenceId, mine!.id))).length, 0, "nothing lands in a sequence a BD made");
  const members = await db.select().from(sequenceMember).where(eq(sequenceMember.personId, a.personId));
  assert.equal(members.length, 1);
  const [auto] = await db.select().from(sequence).where(eq(sequence.id, members[0]!.sequenceId));
  assert.ok(auto!.name.startsWith(AUTO_SEQUENCE_PREFIX));
  assert.equal(auto!.ownerBdId, a.bdId);
  assert.equal(auto!.emailAccountId, acct!.id);
  assert.equal(members[0]!.state, "drafted");
  const [d] = await db.select().from(sequenceDraft).where(eq(sequenceDraft.sequenceMemberId, members[0]!.id));
  assert.deepEqual([d!.reviewedAt, d!.approvedAt, d!.scheduledFor, d!.reviewedByBdId, d!.approvedByBdId], [null, null, null, null, null]);
  assert.equal(d!.step, 1);
  assert.match(d!.body, /unsubscribe|darte de baja|Cancelar/i, "the footer the send path requires is attached");

  // The REAL gate (approveBulk re-runs bulkApprovalGate on rows it read itself): refused until a human opens it.
  const { approveBulk } = await import("@/lib/sequences/approvalQueries");
  const refused = await approveBulk(a.bdId, [members[0]!.id]);
  assert.deepEqual(refused, { ok: false, error: "rejected", rejected: [{ memberId: members[0]!.id, reason: "unreviewed" }] });
  const [still] = await db.select().from(sequenceDraft).where(eq(sequenceDraft.id, d!.id));
  assert.equal(still!.approvedAt, null);
  // Opened by a human: the same call now passes, so the refusal above was the gate and nothing else.
  await db.update(sequenceDraft).set({ reviewedAt: new Date(), reviewedByBdId: a.bdId }).where(eq(sequenceDraft.id, d!.id));
  assert.equal((await approveBulk(a.bdId, [members[0]!.id])).ok, true);
});

test("the dedicated Sequence is created once per BD and reused by every later draft", async () => {
  const { consumeSignals } = await import("@/lib/prospecting/consumer");
  const { AUTO_SEQUENCE_PREFIX } = await import("@/lib/prospecting/autoSequence");
  const { db } = await import("@/db");
  const { sequence, sequenceMember } = await import("@/db/schema");
  const { and, eq, like } = await import("drizzle-orm");
  const first = await seed("reuse-a");
  await produce(first.bdId);
  await consumeSignals({ execute: true, generate: fakeModel().generate });
  const mineAuto = () => db.select().from(sequence).where(and(eq(sequence.ownerBdId, first.bdId), like(sequence.name, `${AUTO_SEQUENCE_PREFIX}%`)));
  assert.equal((await mineAuto()).length, 1);
  // A later run, a different signal, the same BD.
  const second = await seed("reuse-b", { bdId: first.bdId });
  await produce(first.bdId);
  await consumeSignals({ execute: true, generate: fakeModel().generate });
  const seqs = await mineAuto();
  assert.equal(seqs.length, 1, "one dedicated Sequence per BD, not one per run");
  const members = await db.select().from(sequenceMember).where(eq(sequenceMember.sequenceId, seqs[0]!.id));
  assert.deepEqual(members.map((m) => m.personId).sort(), [first.personId, second.personId].sort());
});

test("a BD with no connected mailbox is deferred: nothing is written, the model is not called, the signal stays unconsumed", async () => {
  const { consumeSignals } = await import("@/lib/prospecting/consumer");
  const a = await seed("nomailbox", { mailbox: false });
  await produce(a.bdId);
  const m = fakeModel();
  await consumeSignals({ execute: true, generate: m.generate });
  const [sig] = await signalsOf(a.ck);
  assert.equal(sig!.consumedAt, null);
  assert.equal((await draftsOf(sig!.id)).length, 0);
  assert.equal(m.calls.filter((c) => c.includes("Acme nomailbox")).length, 0);
});

test("the signal that caused a draft stays readable from its Sequence member", async () => {
  const { listProspectDrafts } = await import("@/lib/prospecting/queries");
  const { rows } = await listProspectDrafts(500);
  const row = rows.find((r) => r.outcome === "drafted" && r.companyName === "Acme lands");
  assert.ok(row?.sequenceId && row.signalTitle === "Senior Backend Engineer" && row.signalUrl === "https://example.test/1");
});

test("the wall-clock budget stops the run: the rest stays unconsumed, is counted, and no signal is claimed without its draft", async () => {
  const { consumeSignals } = await import("@/lib/prospecting/consumer");
  const seeds = [await seed("budget-a"), await seed("budget-b"), await seed("budget-c")];
  await produce(seeds[0]!.bdId);

  // The injected clock only moves when the model is called: each draft "takes" 10 seconds, the budget is 5.
  let t = 0;
  const m = fakeModel();
  const generate = (async (args: { prompt: string }) => {
    t += 10_000;
    return (m.generate as unknown as (a: { prompt: string }) => Promise<unknown>)(args);
  }) as never;
  const summary = await consumeSignals({ execute: true, generate, clock: () => t, deadlineMs: 5_000 });

  const all = (await Promise.all(seeds.map((s) => signalsOf(s.ck)))).flat();
  assert.equal(all.length, 3);
  const consumed = all.filter((s) => s.consumedAt);
  const untouched = all.filter((s) => !s.consumedAt);
  assert.equal(consumed.length, 1, "one draft fits before the clock passes the deadline");
  assert.equal(untouched.length, 2, "the other two are left for the next run");
  assert.equal(summary.stoppedEarly, true);
  assert.ok(summary.leftForNextRun >= 2, `leftForNextRun counts the signals not worked (${summary.leftForNextRun})`);
  for (const s of all) assert.equal((await draftsOf(s.id)).length, s.consumedAt ? 1 : 0, "claimed iff it has its outcome row");
  assert.equal(m.calls.length, 1, "no model call after the deadline");

  // Resumable: the next run, with budget, picks the rest up.
  t = 0;
  const next = await consumeSignals({ execute: true, generate: fakeModel().generate });
  assert.equal(next.stoppedEarly, false);
  assert.equal((await Promise.all(seeds.map((s) => signalsOf(s.ck)))).flat().filter((s) => !s.consumedAt).length, 0);
});

test("the run's audit row is written by the real dependency, and the switch query sees a BD who is on", async () => {
  const { AUTO_PROSPECTING_RUN_ACTION } = await import("@/lib/prospecting/cronRun");
  const { realDeps } = await import("@/lib/prospecting/cronRunDeps");
  const a = await seed("audit");
  assert.equal(await realDeps.anyBdEnabled(), true);
  await realDeps.audit(a.bdId, { trigger: "cron", drafted: 1, leftForNextRun: 0 });
  const { db } = await import("@/db");
  const { auditLog } = await import("@/db/schema");
  const { and, eq } = await import("drizzle-orm");
  const rows = await db.select().from(auditLog).where(and(eq(auditLog.actorBdId, a.bdId), eq(auditLog.action, AUTO_PROSPECTING_RUN_ACTION)));
  assert.equal(rows.length, 1);
  assert.equal((rows[0]!.metadata as { trigger: string }).trigger, "cron");
});

// Posting text in the prompt. The fetch is stubbed globally: no request leaves the process, and the count is the assertion.
async function setPosting(ck: string, patch: { url?: string; description?: string | null }) {
  const { db } = await import("@/db");
  const { jobPosting } = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  await db.update(jobPosting).set(patch).where(eq(jobPosting.companyKey, ck));
}
const storedDescription = async (ck: string) => {
  const { db } = await import("@/db");
  const { jobPosting } = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  return (await db.select({ d: jobPosting.description }).from(jobPosting).where(eq(jobPosting.companyKey, ck)))[0]!.d;
};
async function withStubbedFetch<T>(body: string, fn: (urls: string[]) => Promise<T>, status = 200): Promise<T> {
  const real = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    urls.push(String(input));
    return new Response(JSON.stringify({ content: body }), { status });
  }) as typeof fetch;
  try {
    return await fn(urls);
  } finally {
    globalThis.fetch = real;
  }
}
const ROLE = "Own the ledger and reconciliation engine behind our payments platform.";
const gh = (ck: string) => `https://job-boards.greenhouse.io/${ck}/jobs/123`;

test("pre-fill fetches a drafted company's text once, stores it, and the prompt carries it (catches signalBodies: [])", async () => {
  const { consumeSignals } = await import("@/lib/prospecting/consumer");
  const a = await seed("fillme");
  await setPosting(a.ck, { url: gh(a.ck) });
  await produce(a.bdId);
  const m = fakeModel();
  await withStubbedFetch(`<p>${ROLE}</p>`, async (urls) => {
    const summary = await consumeSignals({ execute: true, generate: m.generate });
    assert.equal(urls.filter((u) => u.includes(a.ck)).length, 1, "one fetch, in the pre-fill phase");
    assert.ok(summary.prefill.filled >= 1);
    assert.equal(summary.prefill.skippedForTime, 0);
  });
  assert.ok((await storedDescription(a.ck))?.includes("reconciliation engine"));
  assert.ok(m.calls.some((p) => p.includes("reconciliation engine")), "the role text reached the model prompt");
});

test("the draft path makes no network call when the text is already stored (catches draftOne fetching)", async () => {
  const { consumeSignals } = await import("@/lib/prospecting/consumer");
  const a = await seed("stored");
  await setPosting(a.ck, { url: gh(a.ck), description: ROLE });
  await produce(a.bdId);
  const m = fakeModel();
  await withStubbedFetch("<p>other</p>", async (urls) => {
    await consumeSignals({ execute: true, generate: m.generate });
    assert.equal(urls.filter((u) => u.includes(a.ck)).length, 0);
  });
  assert.ok(m.calls.some((p) => p.includes("reconciliation engine")));
});

test("a company with no fetchable text drafts exactly as before: no research notes block (catches a notes block for nothing)", async () => {
  const { consumeSignals } = await import("@/lib/prospecting/consumer");
  const a = await seed("notext");
  await produce(a.bdId);
  const m = fakeModel();
  await consumeSignals({ execute: true, generate: m.generate });
  const [sig] = await signalsOf(a.ck);
  assert.equal((await draftsOf(sig!.id))[0]?.outcome, "drafted");
  assert.ok(m.calls.every((p) => !p.includes("Research notes about this contact")));
});

test("a deferred company is never filled (catches filling every planned decision)", async () => {
  const { consumeSignals } = await import("@/lib/prospecting/consumer");
  const a = await seed("deferred", { enabled: false });
  await setPosting(a.ck, { url: gh(a.ck) });
  await produce(a.bdId);
  await withStubbedFetch(`<p>${ROLE}</p>`, async (urls) => {
    await consumeSignals({ execute: true, generate: fakeModel().generate });
    assert.equal(urls.filter((u) => u.includes(a.ck)).length, 0);
  });
});

test("an exhausted pre-fill slice still drafts, without notes (catches the slice blocking the draft loop)", async () => {
  const { consumeSignals } = await import("@/lib/prospecting/consumer");
  const { PREFILL_BUDGET_MS } = await import("@/lib/prospecting/prefill");
  const a = await seed("slice");
  await setPosting(a.ck, { url: gh(a.ck) });
  await produce(a.bdId);
  const m = fakeModel();
  // A clock that jumps past the slice right after the first read: the draft loop has no deadline here, so it still runs.
  let reads = 0;
  const clock = () => (reads++ === 0 ? 0 : PREFILL_BUDGET_MS + 1);
  await withStubbedFetch(`<p>${ROLE}</p>`, async (urls) => {
    const summary = await consumeSignals({ execute: true, generate: m.generate, clock });
    assert.equal(urls.filter((u) => u.includes(a.ck)).length, 0, "not filled");
    assert.ok(summary.prefill.skippedForTime >= 1);
  });
  const [sig] = await signalsOf(a.ck);
  assert.equal((await draftsOf(sig!.id))[0]?.outcome, "drafted");
  assert.ok(m.calls.every((p) => !p.includes("reconciliation engine")));
});

test("a dead board (404, text stays null) is never re-fetched by the draft path, even with the slice exhausted (catches draftOne calling the fill)", async () => {
  const { consumeSignals } = await import("@/lib/prospecting/consumer");
  const { PREFILL_BUDGET_MS } = await import("@/lib/prospecting/prefill");
  const a = await seed("deadboard");
  await setPosting(a.ck, { url: gh(a.ck), description: null });
  await produce(a.bdId);
  const m = fakeModel();
  let reads = 0;
  const clock = () => (reads++ === 0 ? 0 : PREFILL_BUDGET_MS + 1);
  await withStubbedFetch("", async (urls) => {
    await consumeSignals({ execute: true, generate: m.generate, clock });
    assert.equal(urls.filter((u) => u.includes(a.ck)).length, 0, "the draft path must not pay a fetch for a dead board");
  }, 404);
  assert.equal(await storedDescription(a.ck), null);
  const [sig] = await signalsOf(a.ck);
  assert.equal((await draftsOf(sig!.id))[0]?.outcome, "drafted");
});

test("a refused company is never filled (catches filling every candidate instead of only the drafted ones)", async () => {
  const { consumeSignals } = await import("@/lib/prospecting/consumer");
  const { db } = await import("@/db");
  const { task } = await import("@/db/schema");
  const a = await seed("refusedfill");
  await db.insert(task).values({ personId: a.personId, companyKey: a.ck, assignedToBdId: a.bdId, title: "Follow up", status: "open" });
  await setPosting(a.ck, { url: gh(a.ck) });
  await produce(a.bdId);
  await withStubbedFetch(`<p>${ROLE}</p>`, async (urls) => {
    await consumeSignals({ execute: true, generate: fakeModel().generate });
    assert.equal(urls.filter((u) => u.includes(a.ck)).length, 0);
  });
  const [sig] = await signalsOf(a.ck);
  assert.equal((await draftsOf(sig!.id))[0]?.outcome, "refused");
});
