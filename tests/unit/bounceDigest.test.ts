/**
 * The bounce block of the 08:30 digest. A bounce is already acted on by Gmail sync (suppressed, sequences discarded, sends
 * cancelled); this block only tells the BD whose mailbox saw it. Fixtures are built by the real metadata producer
 * (buildBounceMetadata), never by hand, so a renamed field breaks here and not in production.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildBounceMetadata, type BounceEvent } from "@/lib/gmail/bouncePlan";
import { buildDigestEmail, type DigestGroups, type DigestTask } from "@/lib/tasks/digest";
import {
  BOUNCE_DEFAULT_WINDOW_MS,
  BOUNCE_MAX_WINDOW_MS,
  BOUNCE_WINDOW_OVERLAP_MS,
  bounceWindowStart,
  earliestBounceWindowStart,
  groupBouncesByAddress,
  renderBounceSection,
  selectBounceRowsByBd,
  type DigestBounce,
  type DigestBounceRow,
  type HardDigestBounce,
} from "@/lib/tasks/digestBounces";
import { buildDigestRecipients } from "@/lib/tasks/digestRecipients";
// Type-only: erased at runtime, so the test does not pull the db module in through digestQueries.
import type { DigestTaskRow } from "@/lib/tasks/digestQueries";

/**
 * Narrows a group to a hard bounce. Only a `HardDigestBounce` has an `effects` field at all, so any test that reads the
 * applied effects has to state that it expects a hard bounce — the union makes "soft bounce with effects" unrepresentable
 * rather than merely untested.
 */
function hardGroup(b: DigestBounce | undefined): HardDigestBounce {
  assert.ok(b, "expected a bounce group");
  assert.equal(b.severity, "hard");
  if (b.severity !== "hard") throw new Error("unreachable: asserted hard above");
  return b;
}

const SITE = "https://crm.example.test";
const RECIPIENT = { name: "Ana Perez", email: "ana@example.test" };
const NO_TASKS: DigestGroups<DigestTask> = { today: [], yesterday: [], overdue: [] };
const NOW = new Date("2026-11-18T11:30:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function event(over: Partial<BounceEvent> = {}): BounceEvent {
  return {
    dsnGmailMessageId: "dsn-1",
    address: "lucia@acme.test",
    severity: "hard",
    statusCode: "5.1.1",
    reasonKey: "mailbox_not_found",
    diagnostic: null,
    originalSubject: "Squads",
    occurredAt: new Date("2026-11-18T10:00:00Z"),
    ...over,
  };
}

interface RowOpts {
  personId?: string;
  firstName?: string | null;
  lastName?: string | null;
  company?: string | null;
  createdAt?: Date;
  event?: Partial<BounceEvent>;
  effects?: { sequenceNames: string[]; scheduledCancelled: number; discarded: number };
}
function row(o: RowOpts = {}): DigestBounceRow {
  const ev = event(o.event);
  return {
    personId: o.personId ?? "p1",
    firstName: o.firstName === undefined ? "Lucia" : o.firstName,
    lastName: o.lastName === undefined ? "Gomez" : o.lastName,
    company: o.company === undefined ? "Acme" : o.company,
    createdAt: o.createdAt ?? new Date(NOW.getTime() - HOUR),
    metadata: buildBounceMetadata(ev, ev.severity === "hard" ? (o.effects ?? { sequenceNames: [], scheduledCancelled: 0, discarded: 0 }) : undefined) as unknown as Record<string, unknown>,
  };
}

// ---- the read window -------------------------------------------------------------------------------------------------

test("window: no prior sent digest reads the last 24 hours", () => {
  assert.equal(bounceWindowStart(NOW, null).getTime(), NOW.getTime() - BOUNCE_DEFAULT_WINDOW_MS);
  assert.equal(BOUNCE_DEFAULT_WINDOW_MS, DAY);
});

test("window: a digest sent 2 hours ago reads from that moment, less the overlap", () => {
  const last = new Date(NOW.getTime() - 2 * HOUR);
  assert.equal(bounceWindowStart(NOW, last).getTime(), last.getTime() - BOUNCE_WINDOW_OVERLAP_MS);
});

test("window: a digest that failed yesterday widens the window past 24 hours", () => {
  const last = new Date(NOW.getTime() - 2 * DAY);
  assert.equal(bounceWindowStart(NOW, last).getTime(), last.getTime() - BOUNCE_WINDOW_OVERLAP_MS);
});

/**
 * The gap this overlap exists for. A run reads at T0 and stamps `sent_at` seconds later; without the overlap the next
 * window starts AFTER that stamp, so a bounce recorded between the read and the stamp is reported by no digest, ever.
 * This asserts the window reaches back before the read, not merely before the stamp.
 */
test("window: a bounce recorded between the read and the sent_at stamp is still inside the next window", () => {
  const readAt = new Date(NOW.getTime() - DAY);
  const stampedAt = new Date(readAt.getTime() + 8_000);
  const bounceAt = new Date(readAt.getTime() + 3_000); // after the read, before the stamp
  assert.ok(
    bounceWindowStart(NOW, stampedAt).getTime() < bounceAt.getTime(),
    "a bounce recorded in the read/stamp gap must fall inside the next window",
  );
});

/**
 * The bound on the single batched read. It must never be NEWER than any BD's own window, or that BD's bounces are never
 * fetched in the first place and no per-BD filtering can bring them back.
 */
test("read bound: reaches the earliest window, and never assumes every BD is in the last-sent map", () => {
  const twoDaysAgo = new Date(NOW.getTime() - 2 * DAY);
  const anHourAgo = new Date(NOW.getTime() - HOUR);
  // The widest window wins, even though the other BD only needs an hour.
  assert.equal(
    earliestBounceWindowStart(NOW, new Map([["bd-a", anHourAgo], ["bd-b", twoDaysAgo]])).getTime(),
    bounceWindowStart(NOW, twoDaysAgo).getTime(),
  );
  // Every known BD sent recently, but a BD absent from the map reads 24h, so the bound may not shrink below that.
  assert.equal(earliestBounceWindowStart(NOW, new Map([["bd-a", anHourAgo]])).getTime(), NOW.getTime() - BOUNCE_DEFAULT_WINDOW_MS);
  assert.equal(earliestBounceWindowStart(NOW, new Map()).getTime(), NOW.getTime() - BOUNCE_DEFAULT_WINDOW_MS);
});

test("window: a prior sent digest 30 days ago is clamped to 7 days", () => {
  const last = new Date(NOW.getTime() - 30 * DAY);
  assert.equal(bounceWindowStart(NOW, last).getTime(), NOW.getTime() - BOUNCE_MAX_WINDOW_MS);
  assert.equal(BOUNCE_MAX_WINDOW_MS, 7 * DAY);
});

test("window: the 7-day floor outranks the overlap, and a timestamp in the future never reaches past now", () => {
  // `edge - overlap` sits below the floor, so the floor wins: the overlap can never widen the window past 7 days.
  const edge = new Date(NOW.getTime() - 7 * DAY);
  assert.equal(bounceWindowStart(NOW, edge).getTime(), edge.getTime());
  assert.equal(bounceWindowStart(NOW, new Date(NOW.getTime() + HOUR)).getTime(), NOW.getTime());
});

// ---- per-BD selection ------------------------------------------------------------------------------------------------

test("selection: each BD gets only the rows inside their own window, and never another BD's", () => {
  const ana = { bdId: "bd-ana", bdEmail: "ana@example.test", bdName: "Ana" };
  const luis = { bdId: "bd-luis", bdEmail: "luis@example.test", bdName: "Luis" };
  const rows = [
    { ...ana, ...row({ personId: "a-new", createdAt: new Date(NOW.getTime() - HOUR) }) },
    { ...ana, ...row({ personId: "a-old", createdAt: new Date(NOW.getTime() - 5 * HOUR) }) },
    { ...luis, ...row({ personId: "l-1", createdAt: new Date(NOW.getTime() - 5 * HOUR) }) },
  ];
  // Ana's last digest went out 2h ago, so her 5h-old bounce was already reported; Luis never got one (24h default).
  const byBd = selectBounceRowsByBd(rows, new Map([["bd-ana", new Date(NOW.getTime() - 2 * HOUR)]]), NOW);
  assert.deepEqual(byBd.get("bd-ana")!.map((r) => r.personId), ["a-new"]);
  assert.deepEqual(byBd.get("bd-luis")!.map((r) => r.personId), ["l-1"]);
});

test("selection: calling it twice with the same input gives the same result and leaves the input alone", () => {
  const rows = [{ bdId: "b", bdEmail: "b@example.test", bdName: "B", ...row() }];
  const snapshot = JSON.stringify(rows);
  const last = new Map<string, Date>();
  const first = selectBounceRowsByBd(rows, last, NOW);
  const second = selectBounceRowsByBd(rows, last, NOW);
  assert.deepEqual([...first], [...second]);
  assert.equal(JSON.stringify(rows), snapshot);
});

// ---- grouping by address ---------------------------------------------------------------------------------------------

test("grouping: one DSN that touched two contacts sharing an address is ONE bounce listing both contacts", () => {
  const fx = { sequenceNames: ["Outreach CTO"], scheduledCancelled: 1, discarded: 1 };
  const rows = [
    row({ personId: "p1", firstName: "Lucia", effects: fx }),
    row({ personId: "p2", firstName: "Marta", effects: fx }),
  ];
  const groups = groupBouncesByAddress(rows);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0]!.contacts.map((c) => c.personId).sort(), ["p1", "p2"]);
  // The same DSN wrote the same effects on both rows; counting them twice would claim 2 cancelled sends.
  const g = hardGroup(groups[0]);
  assert.equal(g.effects.scheduledCancelled, 1);
  assert.deepEqual(g.effects.sequenceNames, ["Outreach CTO"]);
});

test("grouping: addresses differing only by case are the same bounce; different addresses stay apart", () => {
  const groups = groupBouncesByAddress([
    row({ personId: "p1", event: { address: "Lucia@Acme.test" } }),
    row({ personId: "p2", event: { address: "lucia@acme.test", dsnGmailMessageId: "dsn-2" } }),
    row({ personId: "p3", event: { address: "other@acme.test", dsnGmailMessageId: "dsn-3" } }),
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups.find((g) => g.address === "lucia@acme.test")!.contacts.length, 2);
});

test("grouping: distinct DSNs for one address add their effects, hard wins over soft, rows without readable metadata are skipped", () => {
  const groups = groupBouncesByAddress([
    row({ event: { severity: "soft", reasonKey: "mailbox_full", dsnGmailMessageId: "d0" }, createdAt: new Date(NOW.getTime() - 3 * HOUR) }),
    row({ event: { dsnGmailMessageId: "d1" }, effects: { sequenceNames: ["A"], scheduledCancelled: 2, discarded: 1 } }),
    row({ event: { dsnGmailMessageId: "d2" }, effects: { sequenceNames: ["A", "B"], scheduledCancelled: 1, discarded: 2 } }),
    { ...row(), metadata: { nonsense: true } },
    { ...row(), metadata: null },
  ]);
  assert.equal(groups.length, 1);
  const g = hardGroup(groups[0]);
  assert.equal(g.effects.scheduledCancelled, 3);
  assert.deepEqual([...g.effects.sequenceNames].sort(), ["A", "B"]);
});

test("grouping: hard bounces come first, and calling it twice gives the same result without touching the input", () => {
  const rows = [
    row({ personId: "s", event: { address: "soft@x.test", severity: "soft", reasonKey: "mailbox_full", dsnGmailMessageId: "d-s" } }),
    row({ personId: "h", event: { address: "hard@x.test", dsnGmailMessageId: "d-h" } }),
  ];
  const snapshot = JSON.stringify(rows);
  const a = groupBouncesByAddress(rows);
  const b = groupBouncesByAddress(rows);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(rows), snapshot);
  assert.deepEqual(a.map((g) => g.address), ["hard@x.test", "soft@x.test"]);
});

// ---- rendering -------------------------------------------------------------------------------------------------------

test("hard row: danger pill, names the discarded sequences and cancelled sends, links the contact, says nothing is needed", () => {
  const [bounce] = groupBouncesByAddress([row({ effects: { sequenceNames: ["Outreach CTO", "Re-engage"], scheduledCancelled: 2, discarded: 2 } })]);
  const { text, html } = renderBounceSection([bounce!], SITE);
  assert.match(text, /Rebotes de correo \(1\)/);
  assert.ok(text.includes("lucia@acme.test"));
  assert.ok(text.includes("Outreach CTO") && text.includes("Re-engage"));
  assert.match(text, /2 secuencias descartadas/);
  assert.match(text, /2 envíos programados cancelados/);
  assert.match(text, /no hace falta que hagas nada/i);
  assert.ok(text.includes(`${SITE}/contacts/p1`));
  assert.ok(html.includes(`href="${SITE}/contacts/p1"`));
  assert.match(html, /Rebote definitivo/);
  assert.ok(html.includes("#"), "pill has colours");
});

test("hard row with no recorded effects claims only the suppression, never sequences or sends", () => {
  const [bounce] = groupBouncesByAddress([row()]);
  const { text } = renderBounceSection([bounce!], SITE);
  assert.match(text, /bloqueada/i);
  assert.doesNotMatch(text, /secuencia/i);
  assert.doesNotMatch(text, /programado/i);
});

test("soft row: warn pill, informational, claims no effect at all", () => {
  const [bounce] = groupBouncesByAddress([row({ event: { severity: "soft", reasonKey: "mailbox_full", statusCode: "4.2.2" } })]);
  const { text, html } = renderBounceSection([bounce!], SITE);
  assert.match(html, /Rebote temporal/);
  assert.match(text, /casilla llena/);
  assert.doesNotMatch(text, /bloquead|descartad|cancelad|no hace falta/i);
  const hard = renderBounceSection(groupBouncesByAddress([row()]), SITE).html;
  assert.notEqual(html.match(/background[^;"]*;/)?.[0], hard.match(/background[^;"]*;/)?.[0], "soft and hard pills differ in colour");
});

test("soft row never claims effects even if its metadata somehow carried them", () => {
  const soft = row({ event: { severity: "soft", reasonKey: "mailbox_full" } });
  soft.metadata = { ...soft.metadata, sequenceNames: ["Outreach CTO"], scheduledCancelled: 3, suppressed: true };
  const { text } = renderBounceSection(groupBouncesByAddress([soft]), SITE);
  assert.doesNotMatch(text, /Outreach CTO|cancelad|bloquead|descartad/i);
});

test("more than 20 bounces: 20 rows, then 'y N más' pointing at the contacts list filtered to bounced", () => {
  const rows = Array.from({ length: 25 }, (_, i) => row({ personId: `p${i}`, event: { address: `u${i}@x.test`, dsnGmailMessageId: `d${i}` } }));
  const { text, html } = renderBounceSection(groupBouncesByAddress(rows), SITE);
  assert.match(text, /Rebotes de correo \(25\)/);
  assert.equal((text.match(/^- /gm) ?? []).length, 20);
  // The copy must not imply the linked list holds exactly these 5: it is team-wide and undated.
  assert.match(text, /y 5 más — abrir los rebotes del CRM: https:\/\/crm\.example\.test\/contacts\?emailStatus=bounced/);
  assert.doesNotMatch(text, /y 5 más en el CRM/);
  assert.ok(html.includes(`${SITE}/contacts?emailStatus=bounced`));
});

/**
 * `!html.includes("<script>")` on its own passed with every call to escapeHtml deleted, because the raw name still did
 * not contain that exact literal once the address was interpolated. Each hostile value is asserted BOTH ways: the raw
 * form absent and the escaped form present.
 */
test("a hostile name, address and sequence name are escaped in the html", () => {
  const [bounce] = groupBouncesByAddress([
    row({
      firstName: "<script>x</script>",
      event: { address: "a<b>@x.test" },
      effects: { sequenceNames: ["<img onerror=1>"], scheduledCancelled: 0, discarded: 1 },
    }),
  ]);
  const { html } = renderBounceSection([bounce!], SITE);
  for (const raw of ["<script>", "a<b>@", "<img onerror=1>"]) assert.ok(!html.includes(raw), `raw ${raw} must not survive`);
  for (const escaped of ["&lt;script&gt;", "a&lt;b&gt;@", "&lt;img onerror=1&gt;"]) {
    assert.ok(html.includes(escaped), `expected the escaped form ${escaped}`);
  }
});

test("no bounces renders nothing", () => {
  assert.deepEqual(renderBounceSection([], SITE), { text: "", html: "" });
});

// ---- the emptiness gate ----------------------------------------------------------------------------------------------

test("a BD with zero tasks, zero follow-ups, zero tenders and ONE bounce still gets the digest", () => {
  const bounces = groupBouncesByAddress([row({ effects: { sequenceNames: ["Outreach CTO"], scheduledCancelled: 0, discarded: 1 } })]);
  const email = buildDigestEmail(RECIPIENT, NO_TASKS, SITE, [], undefined, true, bounces);
  assert.ok(email, "a day whose only news is a bounce must still send");
  assert.match(email.subject, /rebote/i);
  assert.match(email.text, /Tenés 1 rebote de correo/);
  assert.ok(email.text.includes("lucia@acme.test"));
  assert.match(email.html, /Rebotes/);
});

test("the same empty digest with no bounce is still null", () => {
  assert.equal(buildDigestEmail(RECIPIENT, NO_TASKS, SITE, [], undefined, true, []), null);
});

test("with tasks too, the bounce shows in subject, summary and counts strip", () => {
  const task: DigestTask = { id: "t1", title: "Llamar", dueAt: new Date("2026-11-18T00:00:00Z"), personId: null, companyKey: null, subjectPersonFirstName: null, subjectPersonLastName: null, subjectPersonCompany: null, subjectCompanyName: null };
  const groups: DigestGroups<DigestTask> = { today: [task], yesterday: [], overdue: [] };
  const bounces = groupBouncesByAddress([row(), row({ event: { address: "x@y.test", dsnGmailMessageId: "d9" } })]);
  const email = buildDigestEmail(RECIPIENT, groups, SITE, [], undefined, true, bounces);
  assert.ok(email);
  assert.match(email.subject, /1 para hoy, 2 rebotes de correo/);
  assert.match(email.text, /1 tarea para hoy y 2 rebotes de correo/);
  assert.match(email.html, />Rebotes</);
});

// ---- who is told -----------------------------------------------------------------------------------------------------

/** Renamed: it pins that a bounce-only BD is ADDED to the recipient list. Cross-BD isolation is pinned by the db test. */
test("recipients: a BD whose only news is a bounce is added to the list", () => {
  const mine = { bdId: "bd-ana", bdEmail: "ana@example.test", bdName: "Ana", ...row({ personId: "mine" }) };
  const recipients = buildDigestRecipients(new Map(), new Map(), new Map(), new Map([["bd-ana", [mine]]]));
  assert.deepEqual([...recipients.keys()], ["bd-ana"]);
  assert.deepEqual(recipients.get("bd-ana")!.bounces.flatMap((b) => b.contacts.map((c) => c.personId)), ["mine"]);
});

/**
 * The branch nothing covered, and the COMMON case in production: a BD who has tasks AND a bounce. Those two sources are
 * merged by `if (existing) existing.bounces = bounces` in digestRecipients.ts; deleting that line left the whole suite
 * green while every BD with tasks silently lost their bounces — the one BD shape most likely to exist on any given day.
 */
test("recipients: a BD who already has tasks keeps them AND receives their bounces", () => {
  const bdId = "bd-ana";
  const taskRow: DigestTaskRow = {
    bdId,
    bdEmail: "ana@example.test",
    bdName: "Ana",
    id: "t1",
    title: "Llamar a Lucia",
    dueAt: NOW,
    personId: null,
    companyKey: null,
    subjectPersonFirstName: null,
    subjectPersonLastName: null,
    subjectPersonCompany: null,
    subjectCompanyName: null,
  };
  const bounceRow = { bdId, bdEmail: "ana@example.test", bdName: "Ana", ...row({ personId: "mine" }) };
  const recipients = buildDigestRecipients(new Map([[bdId, [taskRow]]]), new Map(), new Map(), new Map([[bdId, [bounceRow]]]));
  const ana = recipients.get(bdId)!;
  assert.equal(ana.tasks.length, 1, "the task must survive the bounce merge");
  assert.equal(ana.bounces.length, 1, "a BD with tasks must still be told about their bounce");
  assert.deepEqual(ana.bounces[0]!.contacts.map((c) => c.personId), ["mine"]);
});
