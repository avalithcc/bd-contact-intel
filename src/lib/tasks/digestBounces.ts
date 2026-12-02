/**
 * The bounce block of the 08:30 digest: pure window math, grouping and rendering, no I/O (the reads live in digestQueries.ts).
 * Gmail sync has already acted on a bounce by the time it gets here (see src/lib/gmail/bounceQueries.ts); this block only
 * tells the BD whose mailbox saw the notification, so it states what the metadata carries and nothing else.
 */
import { readBounceMetadata } from "@/lib/gmail/bouncePlan";
import type { BounceReasonKey, BounceSeverity } from "@/lib/gmail/parseBounce";
import { COLORS as C, FONT_STACK, emailPill, escapeHtml, type Tone } from "@/lib/mailer/emailLayout";

const HOUR_MS = 3_600_000;
/** No prior sent digest: the last day. */
export const BOUNCE_DEFAULT_WINDOW_MS = 24 * HOUR_MS;
/** However long ago the last digest went out, a bounce older than this is not reported. */
export const BOUNCE_MAX_WINDOW_MS = 7 * 24 * HOUR_MS;
/**
 * The window reaches back slightly FURTHER than the last send, and that is deliberate.
 *
 * The run reads bounces at T0 and stamps `sent_at` a few seconds later, at T0+d. A window starting exactly at `sent_at`
 * therefore skips everything recorded inside [T0, T0+d]: today's read already happened before it, and tomorrow's window
 * begins after it. That bounce is reported by nobody, ever. The failure directions are not symmetric — a bounce shown
 * twice is a mild annoyance, a bounce silently never shown is the exact class of failure this block exists to end.
 *
 * SIZING IT, because the overlap is not free: everything recorded inside it is reported again the next day. The run
 * reads once and then loops the BDs sequentially with one send each (src/app/api/tasks/digest/route.ts), so the
 * read-to-stamp distance is seconds, and tens of seconds for the whole list at worst. Two minutes covers that with a
 * wide margin while keeping the re-report window small. A first version used fifteen minutes: it closed the same gap and
 * guaranteed a duplicate for every bounce landing in the quarter hour before the send, which review caught.
 */
export const BOUNCE_WINDOW_OVERLAP_MS = 2 * 60_000;

/**
 * Where a BD's bounce window starts: their last `sent` digest minus the overlap above, so a day whose digest failed is
 * covered by the next one, floored at 7 days back, or 24 hours back when they never had one. Never later than `now`.
 */
export function bounceWindowStart(now: Date, lastSentAt: Date | null): Date {
  if (lastSentAt === null) return new Date(now.getTime() - BOUNCE_DEFAULT_WINDOW_MS);
  const floor = now.getTime() - BOUNCE_MAX_WINDOW_MS;
  return new Date(Math.min(now.getTime(), Math.max(floor, lastSentAt.getTime() - BOUNCE_WINDOW_OVERLAP_MS)));
}

/**
 * How far back the single batched read has to reach: the earliest window start across every BD.
 *
 * It starts from the 24-hour default and not from the map, because a BD who has never had a `sent` digest does not
 * appear in `lastSentByBd` at all, and that BD's window is the default one. Taking the minimum of only the map's values
 * would read too little for exactly the BD nobody has ever written to.
 */
export function earliestBounceWindowStart(now: Date, lastSentByBd: ReadonlyMap<string, Date>): Date {
  let earliest = now.getTime() - BOUNCE_DEFAULT_WINDOW_MS;
  for (const lastSentAt of lastSentByBd.values()) earliest = Math.min(earliest, bounceWindowStart(now, lastSentAt).getTime());
  return new Date(earliest);
}

/** One `email_bounced` activity as the query reads it. */
export interface DigestBounceRow {
  personId: string;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  /** When the CRM recorded it (activity.created_at), the clock the window runs on. */
  createdAt: Date;
  metadata: Record<string, unknown> | null;
}

export interface DigestBounceDbRow extends DigestBounceRow {
  bdId: string;
  bdEmail: string;
  bdName: string;
}

/** Keeps each BD's rows recorded after their own window start; the query already bounded the read at the 7-day floor. Pure. */
export function selectBounceRowsByBd(rows: readonly DigestBounceDbRow[], lastSentByBd: ReadonlyMap<string, Date>, now: Date): Map<string, DigestBounceDbRow[]> {
  const byBd = new Map<string, DigestBounceDbRow[]>();
  for (const r of rows) {
    if (r.createdAt.getTime() <= bounceWindowStart(now, lastSentByBd.get(r.bdId) ?? null).getTime()) continue;
    const list = byBd.get(r.bdId);
    if (list) list.push(r);
    else byBd.set(r.bdId, [r]);
  }
  return byBd;
}

export interface DigestBounceContact {
  personId: string;
  name: string;
  company: string | null;
}

/** Hard only: what src/lib/gmail/bounceQueries.ts already applied, exactly as the metadata recorded it. */
export interface DigestBounceEffects {
  sequenceNames: string[];
  scheduledCancelled: number;
  suppressed: boolean;
}

interface DigestBounceBase {
  /** Lowercased: the grouping key. */
  address: string;
  reasonKey: BounceReasonKey;
  contacts: DigestBounceContact[];
}

/**
 * THE invariant of this block, carried by the SHAPE instead of by a runtime check: a soft bounce has no `effects` field
 * at all, so "a soft bounce claiming the address was suppressed" cannot be built, mistyped, or regressed into. Telling a
 * BD the system blocked an address and discarded their sequences when it did nothing of the kind is the one lie this
 * block must never tell.
 *
 * The first version guarded that three separate times — in the grouping, in `appliedEffects`, and again in the render —
 * and the redundancy is what made it UNTESTABLE: each guard produced the right output on its own, so deleting any two
 * of them left every test green. A mutation proved it. One rule, in one place, enforced by tsc instead of by a test
 * that cannot fail.
 */
export type HardDigestBounce = DigestBounceBase & { severity: "hard"; effects: DigestBounceEffects };
/**
 * `effects?: never` is doing real work here, and simply OMITTING the field does not replace it. Against a union target
 * TypeScript distributes an object literal over the discriminant and then permits any property that exists in some
 * member, so `{ severity: aUnionValue, effects }` compiled cleanly while the soft branch merely lacked the field. The
 * mutation that proved it: replacing the emit below with `{ ...base, severity: acc.severity, effects: acc.effects }`
 * passed `tsc` with the field absent, and is rejected with `never`.
 */
export type SoftDigestBounce = DigestBounceBase & { severity: "soft"; effects?: never };
export type DigestBounce = HardDigestBounce | SoftDigestBounce;

export const bounceCount = (b: readonly DigestBounce[]): number => b.length;

/**
 * One entry per address: bounceQueries writes one activity per Contact holding the address, so a single notification can
 * produce several rows. Effects are counted once per notification (every row of one DSN carries the same ones). Hard beats
 * soft; the reason comes from the latest row. Hard first, then newest. Pure: never mutates `rows`.
 */
export function groupBouncesByAddress(rows: readonly DigestBounceRow[]): DigestBounce[] {
  interface Acc extends DigestBounceBase {
    severity: BounceSeverity;
    /** Accumulated for every row; EMITTED only when the group ends up hard (see the one emit below). */
    effects: DigestBounceEffects;
    latest: number;
    seen: Set<string>;
    people: Set<string>;
  }
  const byAddress = new Map<string, Acc>();
  rows.forEach((r, index) => {
    const meta = readBounceMetadata(r.metadata);
    if (!meta) return;
    const key = meta.address.toLowerCase();
    let acc = byAddress.get(key);
    if (!acc) {
      acc = { address: key, severity: meta.severity, reasonKey: meta.reasonKey, contacts: [], effects: { sequenceNames: [], scheduledCancelled: 0, suppressed: false }, latest: Number.NEGATIVE_INFINITY, seen: new Set(), people: new Set() };
      byAddress.set(key, acc);
    }
    const at = r.createdAt.getTime();
    if (at >= acc.latest) {
      acc.latest = at;
      acc.reasonKey = meta.reasonKey;
    }
    if (meta.severity === "hard") acc.severity = "hard";
    if (!acc.people.has(r.personId)) {
      acc.people.add(r.personId);
      acc.contacts.push({ personId: r.personId, name: [r.firstName, r.lastName].filter(Boolean).join(" ").trim() || "Sin nombre", company: r.company });
    }
    // Accumulated without checking severity on purpose: `buildBounceMetadata` writes the effect fields ONLY for a hard
    // event, so a soft row contributes nothing here, and a group that stays soft drops them at the emit regardless. The
    // severity check that used to sit on this line was the first of the three redundant guards.
    acc.effects.suppressed = acc.effects.suppressed || meta.suppressed === true;
    const notification = meta.dsnGmailMessageId || `row-${index}`;
    if (acc.seen.has(notification)) return;
    acc.seen.add(notification);
    for (const n of meta.sequenceNames ?? []) if (!acc.effects.sequenceNames.includes(n)) acc.effects.sequenceNames.push(n);
    acc.effects.scheduledCancelled += meta.scheduledCancelled ?? 0;
  });
  return [...byAddress.values()]
    .sort((a, b) => Number(b.severity === "hard") - Number(a.severity === "hard") || b.latest - a.latest || a.address.localeCompare(b.address))
    .map((acc): DigestBounce => {
      const base: DigestBounceBase = { address: acc.address, reasonKey: acc.reasonKey, contacts: acc.contacts };
      // The ONE place a bounce is allowed to carry effects. Attaching them to the soft branch is a type error, not a
      // test failure, which is the whole point of the union above.
      return acc.severity === "hard" ? { ...base, severity: "hard", effects: acc.effects } : { ...base, severity: "soft" };
    });
}

const MAX_ROWS = 20;
const MAX_CONTACTS_SHOWN = 3;

const REASON: Record<BounceReasonKey, string> = {
  mailbox_not_found: "casilla inexistente",
  domain_not_found: "dominio inexistente",
  mailbox_full: "casilla llena",
  blocked: "bloqueado por el servidor del destinatario",
  too_large: "mensaje demasiado grande",
  other: "no se pudo entregar",
};

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * What the system already did, from the metadata only. It takes a `HardDigestBounce`, so there is no soft check to
 * forget: a soft bounce cannot reach this function at all.
 */
function appliedEffects(b: HardDigestBounce): string[] {
  const out: string[] = [];
  if (b.effects.suppressed) out.push("dirección bloqueada para futuros envíos");
  if (b.effects.sequenceNames.length > 0) out.push(`${plural(b.effects.sequenceNames.length, "secuencia descartada", "secuencias descartadas")} (${b.effects.sequenceNames.join(", ")})`);
  if (b.effects.scheduledCancelled > 0) out.push(`${plural(b.effects.scheduledCancelled, "envío programado cancelado", "envíos programados cancelados")}`);
  return out;
}

/** The hard-row note. The reassurance is tied to `suppressed`: if the address was not actually blocked, it is not said. */
function hardNote(b: HardDigestBounce): string {
  const effects = appliedEffects(b);
  return `${effects.length > 0 ? `Ya aplicado: ${effects.join("; ")}. ` : ""}${b.effects.suppressed ? "No hace falta que hagas nada con esto." : ""}`.trim();
}

const contactLabel = (c: DigestBounceContact): string => (c.company ? `${c.name} · ${c.company}` : c.name);

/** "Rebotes de correo": hard bounces first (danger), soft ones (warn) informational. Empty input renders nothing. */
export function renderBounceSection(all: readonly DigestBounce[], siteBaseUrl: string): { text: string; html: string } {
  if (all.length === 0) return { text: "", html: "" };
  const shown = all.slice(0, MAX_ROWS);
  const hidden = all.length - shown.length;
  const listUrl = `${siteBaseUrl}/contacts?emailStatus=bounced`;
  const contactUrl = (c: DigestBounceContact) => `${siteBaseUrl}/contacts/${c.personId}`;
  // The address is shown IN FULL, unlike the contact timeline, which masks it (maskAddress in bounceView.ts, a display
  // rule from that mockup rather than a security one). Deliberate: this mail goes only to the BD whose mailbox sent to
  // that address, and the address is the only thing that identifies which bounce this is. Revisit if the digest ever
  // gains recipients beyond the sender.
  const heading = "Rebotes de correo";
  const hint = "Correos que enviaste y volvieron. Lo definitivo ya está resuelto por el sistema; lo temporal es solo informativo.";
  const rows = shown.map((b, i) => {
    const tone: Tone = b.severity === "hard" ? "danger" : "warn";
    const pill = b.severity === "hard" ? "Rebote definitivo" : "Rebote temporal";
    // Narrowing on `b.severity` inline, not through a boolean: the boolean would let the soft branch read `b.effects`.
    const note = b.severity === "hard" ? hardNote(b) : "Informativo: la entrega falló por ahora.";
    const people = b.contacts.slice(0, MAX_CONTACTS_SHOWN);
    const moreContacts = b.contacts.length - people.length;
    const first = b.contacts[0]!;
    const last = i === shown.length - 1 && hidden === 0;
    const text =
      `- [${pill}] ${b.address} — ${REASON[b.reasonKey]}\n` +
      `  ${people.map((c) => `${contactLabel(c)} ${contactUrl(c)}`).join("\n  ")}${moreContacts > 0 ? `\n  y ${moreContacts} más con esa dirección` : ""}\n` +
      `  ${note}`;
    const links = people
      .map((c) => `<a href="${escapeHtml(contactUrl(c))}" style="color:${C.accentStrong};text-decoration:none;">${escapeHtml(contactLabel(c))}</a>`)
      .join(", ");
    const html =
      `<tr><td style="padding:12px 16px;${last ? "" : `border-bottom:1px solid ${C.line};`}">` +
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>` +
      `<td style="font-family:${FONT_STACK};font-size:14px;font-weight:700;color:${C.ink};word-break:break-word;"><a href="${escapeHtml(contactUrl(first))}" style="color:${C.accentStrong};text-decoration:none;">${escapeHtml(b.address)}</a>` +
      `<div style="font-weight:400;font-size:12px;color:${C.soft};">${escapeHtml(REASON[b.reasonKey])}</div>` +
      `<div style="font-weight:400;font-size:13px;color:${C.ink};padding-top:4px;">${links}${moreContacts > 0 ? escapeHtml(` y ${moreContacts} más`) : ""}</div>` +
      `<div style="font-weight:400;font-size:12px;color:${C.soft};padding-top:4px;">${escapeHtml(note)}</div></td>` +
      `<td align="right" valign="top" style="padding-left:12px;white-space:nowrap;">${emailPill(pill, tone)}</td>` +
      `</tr></table></td></tr>`;
    return { text, html };
  });
  // "en el CRM" implied the linked list holds exactly these N. It does not: /contacts?emailStatus=bounced is team-wide
  // and not filtered by date, while this block is scoped to one BD and one window, so the counts cannot agree. The copy
  // promises a destination, not a count.
  const moreText = `y ${hidden} más — abrir los rebotes del CRM`;
  const moreRow = hidden
    ? `<tr><td style="padding:12px 16px;font-family:${FONT_STACK};font-size:13px;"><a href="${escapeHtml(listUrl)}" style="color:${C.accentStrong};text-decoration:none;font-weight:700;">${moreText}</a></td></tr>`
    : "";
  const headTone: Tone = all.some((b) => b.severity === "hard") ? "danger" : "warn";
  const text = `${heading} (${all.length})\n${hint}\n${rows.map((r) => r.text).join("\n")}\n${hidden ? `${moreText}: ${listUrl}\n` : ""}`;
  const html =
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;">` +
    `<tr><td style="padding:0 0 4px;font-family:${FONT_STACK};font-size:15px;font-weight:800;color:${C.ink};">${escapeHtml(heading)} ${emailPill(String(all.length), headTone, "margin-left:4px;padding:2px 8px;")}</td></tr>` +
    `<tr><td style="padding:0 0 10px;font-family:${FONT_STACK};font-size:13px;color:${C.soft};">${escapeHtml(hint)}</td></tr>` +
    `<tr><td><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${C.line};border-radius:8px;border-collapse:separate;">${rows.map((r) => r.html).join("")}${moreRow}</table></td></tr></table>`;
  return { text, html };
}
