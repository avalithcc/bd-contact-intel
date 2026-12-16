/**
 * What the audience card does with a `MemberAudience`: which "corregir" items it offers and how it quotes the colleagues.
 * Pure and client-safe ON PURPOSE: it imports only the TYPE of `MemberAudience`, because `audienceView.ts` pulls the country
 * resolver and libphonenumber, which must never reach a client bundle (tests/unit/whatsappClientBoundary.test.ts).
 */
import type { MemberAudience } from "./audienceView";
import { formatArgentinaDayMonth } from "@/lib/i18n/format";
import type { DetailMember } from "./detailQueries";
import { resolveDraftLanguage, type ResolvedDraftLanguage } from "./languageChoice";
import { languageMismatch, type LanguageMismatch } from "./languageMismatch";
import type { AudienceLanguage, ComplianceAddress } from "./complianceAudience";
import { registerFor, registerPick, type RegisterDecision } from "./spanishRegister";
import type { SpanishRegister } from "@/lib/outreach/spanishRegisterRule";

/** Who set the preferred language and when, as the card and the dialog quote it. Null when there is no history row: they then say nothing about it rather than "cargado por ?". */
export function preferredStamp(p: { byName: string | null; at: Date | null }): { by: string; when: string } | null {
  return p.at ? { by: p.byName ?? "?", when: formatArgentinaDayMonth(p.at) } : null;
}

/** The language of a member's draft as the card and the dialog show it: the same resolveDraftLanguage the draft is generated with. */
export function memberLanguage(m: { audience?: MemberAudience; languageChoice?: { language: string } | null; preferredLanguage?: { language: string } | null }): ResolvedDraftLanguage | null {
  return resolveDraftLanguage(m.audience?.audience?.language ?? null, { chosen: m.languageChoice?.language, preferred: m.preferredLanguage?.language });
}

/**
 * The register of a member's draft as the card shows it: registerFor over the audience chain's own answer (reason + country) and the
 * member's stored choice, the SAME call the draft is generated with (draftInput.resolveDraftRegister). Null when there is no audience.
 */
export function memberRegister(m: { audience?: MemberAudience; registerChoice?: { register: string } | null }): RegisterDecision | null {
  const a = m.audience;
  if (!a?.audience) return null;
  return registerFor({ reason: a.reason, iso: a.iso, choice: m.registerChoice?.register });
}

/**
 * Whether the register control exists at all: only for a Spanish draft. English is ABSENT, not disabled (approved mockup, state 5): a
 * register on an English message means nothing and an inert control only invites a click. Visibility only; the prompt builder is what
 * turns a non-Spanish language back into neutral.
 */
export function showsRegisterControl(m: Parameters<typeof memberLanguage>[0]): boolean {
  return memberLanguage(m)?.language === "es";
}

/** What a click on the register segmented does, over the member's own decision. */
export function registerClick(m: Parameters<typeof memberRegister>[0], clicked: SpanishRegister): ReturnType<typeof registerPick> {
  const decision = memberRegister(m);
  return decision ? registerPick(decision, clicked) : { kind: "noop" };
}

/** The card and the dialog: an UNAPPROVED step 1 draft against memberLanguage. An approved one is held by the release re-check instead. */
export function memberDraftMismatch(m: Pick<DetailMember, "state" | "draft" | "audience" | "languageChoice" | "preferredLanguage">): LanguageMismatch | null {
  if (m.state !== "drafted" || !m.draft) return null;
  return languageMismatch(m.draft.language, memberLanguage(m)?.language ?? null);
}

/**
 * "This stored draft no longer matches what the audience resolves to now". Built ONLY on what is provable: the draft's stored
 * `language` against the language memberLanguage answers today (the same comparison as memberDraftMismatch), plus the address the
 * audience resolves to now.
 *
 * What it deliberately does NOT carry: the address the draft was composed with. `sequence_draft` stores `language` but not the
 * address, so a draft whose country moved from Argentina to the United States while its language stayed the same drifted in
 * address and this cannot see it. Callers must never word the warning as "the draft has the old address".
 */
export interface DraftDrift { readonly draft: AudienceLanguage; readonly now: AudienceLanguage; readonly address: ComplianceAddress }
export function draftDrift(m: Pick<DetailMember, "state" | "draft" | "audience" | "languageChoice" | "preferredLanguage">): DraftDrift | null {
  const mismatch = memberDraftMismatch(m);
  const address = m.audience?.audience?.address;
  return mismatch && address ? { ...mismatch, address } : null;
}

/** What the card shows under the headline: the person's own country (editable) and, only when it decided the audience, the company's (read-only, linked). */
export interface CountryLine { readonly person: string | null; readonly company: { readonly name: string; readonly country: string; readonly key: string } | null }
export function countryLine(m: Pick<DetailMember, "personCountry" | "companyCountry" | "company" | "companyKey" | "audience">): CountryLine {
  const person = m.personCountry?.trim() || null;
  const country = m.companyCountry?.trim();
  const decided = m.audience?.reason === "company_country";
  return { person, company: decided && country && m.company && m.companyKey ? { name: m.company, country, key: m.companyKey } : null };
}

/** What a click on the segmented language control does: nothing (already in force), clear the choice (it is the resolved one), or set it. */
export type LanguagePick = { kind: "none" } | { kind: "reset" } | { kind: "set"; language: AudienceLanguage };
export function languagePick(m: Pick<DetailMember, "audience" | "languageChoice" | "preferredLanguage">, clicked: AudienceLanguage): LanguagePick {
  const current = memberLanguage(m);
  if (!current || current.language === clicked) return { kind: "none" };
  return clicked === current.baseline ? { kind: "reset" } : { kind: "set", language: clicked };
}

/**
 * "Argentina (4) y México (4)"; with three or more, "Argentina (4), México (4) y Chile (3)". Biggest group first, ties by name.
 * `and` is the dictionary's word, so the formatter holds no language. Never reorders the list it is given.
 */
export function formatColleagueBreakdown(entries: readonly { name: string; n: number }[], and: string): string {
  const parts = [...entries].sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map((e) => `${e.name} (${e.n})`);
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} ${and} ${parts[parts.length - 1]}`;
}

export type FixItem = "person" | "company" | "phone" | "colleagues";

/**
 * The items of the card's "corregir" menu, in order. Approved with the mockup (2026-10-27):
 *   - roster consensus: only the person's country and the colleagues; fixing the company country or loading a phone cannot
 *     change that answer, so they are not offered;
 *   - anywhere the roster split (it set the company country aside), the colleagues are offered on top of the shipped items;
 *   - otherwise the shipped menu: the person's country unless it decided, the company when there is one, a phone unless one
 *     decided or is already on file.
 */
export function fixMenuItems(a: MemberAudience, hasCompany: boolean): FixItem[] {
  if (a.reason === "roster_consensus") return hasCompany ? ["person", "colleagues"] : ["person"];
  const items: FixItem[] = [];
  if (a.reason !== "person_country" || !a.audience) items.push("person");
  if (hasCompany) items.push("company");
  if (a.reason !== "phone" && !a.unusedPhone) items.push("phone");
  if (a.colleaguesDisagree && hasCompany) items.push("colleagues");
  return items;
}

export type HoldKind = "noSignal" | "splitRoster" | "sanctioned" | "unrecognised";

/**
 * Which sentence the card's danger alert uses for a HOLD. The split-roster sentence quotes the company by name, so it needs
 * one: without a name it falls back to the generic no-signal copy instead of rendering "colegas en  están".
 */
export function holdKind(a: MemberAudience, company: string | null): HoldKind {
  if (a.reason === null) return a.colleaguesDisagree && company?.trim() ? "splitRoster" : "noSignal";
  return a.iso ? "sanctioned" : "unrecognised";
}
