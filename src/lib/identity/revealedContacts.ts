/**
 * Pure planner for loading contacts revealed outside the app (Lusha MCP) at companies that already exist.
 * No DB access and NO payload: the names and emails live in an untracked script, because the repo is public.
 * Never mutates its inputs; ids come from an injected generator.
 *
 * Decisions go through the shared matcher (./matcher.ts, source `manual_create`) fed by an index built here from
 * the prefetched persons, so an address already held, or the same name at the same company, REFUSES instead of
 * inserting a duplicate. One more rule the matcher cannot express: the same person filed under a longer surname
 * ("Lovelace-King" for "King") at the same company with NO email yet is FILLED, never duplicated, and only
 * into columns that are blank today.
 *
 * Every created row is `probable` (a Lusha grade is confidence, not deliverability) and sourced `lusha_mcp`
 * (an MCP reveal writes no lusha_reveal ledger row, so the source tag is the only trace).
 */
import { randomUUID } from "node:crypto";
import type { NewPerson } from "@/db/schema";
import { normalizeNameKey } from "@/lib/leads/csv";
import { buildNameCompanyKey, matchIdentity, type IdentityIndex } from "@/lib/identity/matcher";
import { classifyPosition } from "@/lib/roleGroups";

export const REVEALED_EMAIL_SOURCE = "lusha_mcp";
export const REVEALED_EMAIL_STATUS = "probable";

export interface RevealedContact {
  firstName: string;
  lastName: string;
  email: string;
  companyKey: string;
  jobTitle: string;
  /** Already in the stored vocabulary (CLevel, VP, Director, Manager, ...). */
  seniority: string | null;
  city: string | null;
  region: string | null;
  country: string;
}

export interface ExistingPerson {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  emailNormalized: string | null;
  emailStatus: string;
  emailSource: string | null;
  companyKey: string | null;
  seniority: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
  ownerBdId: string | null;
  preferredLanguage: string | null;
}

export interface PlanContext {
  ownerBdId: string;
  /** NULL leaves the language to resolveProspectLanguage(country); set it only to OVERRIDE that. */
  language: string | null;
  /** company_key -> display name, for every key the contacts name. A missing key refuses. */
  companyDisplay: ReadonlyMap<string, string>;
  /** Live persons that share an email, a company_key or a first+last name with the contacts. */
  existing: readonly ExistingPerson[];
}

/** Columns a fill may write, camelCase as in the schema. */
export type FillColumn = "email" | "emailNormalized" | "emailStatus" | "emailSource" | "seniority" | "city" | "region" | "country" | "ownerBdId" | "preferredLanguage";

export type Decision =
  | { kind: "create"; row: NewPerson; notes: string[] }
  | { kind: "fill"; personId: string; evidence: string; set: Partial<Record<FillColumn, string>>; previous: Partial<Record<FillColumn, string | null>> }
  | { kind: "refuse"; reason: string };

export interface RevealedPlan {
  /** One per input contact, same order. */
  decisions: Decision[];
  creates: NewPerson[];
  fills: Extract<Decision, { kind: "fill" }>[];
}

export const emailKeyOf = (email: string) => email.trim().toLowerCase();
const isBlank = (v: string | null | undefined) => !v || v.trim() === "";

/** The ONE key builder for the name+company map: written by the index below and read by the matcher through it. */
export function personNameCompanyKey(p: { firstName: string | null; lastName: string | null; companyKey: string | null }): string | null {
  return buildNameCompanyKey({ firstName: p.firstName, lastName: p.lastName, companyKey: p.companyKey });
}

function surnameTokens(lastName: string | null): string[] {
  return normalizeNameKey(lastName ?? "").split(/[\s-]+/).filter(Boolean);
}

/** Same first name, and the contact's whole surname is one token of the existing, longer surname. */
export function looksLikeSamePerson(c: Pick<RevealedContact, "firstName" | "lastName">, p: Pick<ExistingPerson, "firstName" | "lastName">): boolean {
  const mine = normalizeNameKey(c.lastName);
  const theirs = surnameTokens(p.lastName);
  return normalizeNameKey(c.firstName) === normalizeNameKey(p.firstName ?? "") && theirs.length > 1 && theirs.includes(mine);
}

export function buildRevealedPlan(contactsIn: readonly RevealedContact[], ctx: PlanContext, genId: () => string = randomUUID): RevealedPlan {
  const byEmail = new Map<string, string[]>();
  const byNameCompany = new Map<string, string[]>();
  for (const p of ctx.existing) {
    if (p.emailNormalized) byEmail.set(p.emailNormalized, [...(byEmail.get(p.emailNormalized) ?? []), p.id]);
    const key = personNameCompanyKey(p);
    if (key) byNameCompany.set(key, [...(byNameCompany.get(key) ?? []), p.id]);
  }
  const index: IdentityIndex = {
    byProfileKey: () => null,
    byVerifiedEmail: () => null,
    byEmail: (e) => byEmail.get(e) ?? [],
    byNameCompany: (k) => byNameCompany.get(k) ?? [],
  };

  const seen = new Set<string>();
  const decisions: Decision[] = contactsIn.map((c) => {
    const email = emailKeyOf(c.email);
    if (seen.has(email)) return { kind: "refuse", reason: "the same address appears twice in the payload" };
    seen.add(email);
    const display = ctx.companyDisplay.get(c.companyKey);
    if (!display) return { kind: "refuse", reason: `no company row for key "${c.companyKey}"` };

    const match = matchIdentity({ email: c.email, emailStatus: REVEALED_EMAIL_STATUS, firstName: c.firstName, lastName: c.lastName, company: display, companyKey: c.companyKey, source: "manual_create" }, index);
    if (match.kind === "skip_own_company") return { kind: "refuse", reason: `own company (${match.reason})` };
    if (match.kind === "auto") return { kind: "refuse", reason: `address already held by ${match.personId} (${match.key})` };
    if (match.kind === "review") return { kind: "refuse", reason: `${match.reason}: already filed as ${match.personIds.join(", ")}` };

    const sameAtCompany = ctx.existing.filter((p) => p.companyKey === c.companyKey && looksLikeSamePerson(c, p));
    if (sameAtCompany.length > 1) return { kind: "refuse", reason: `ambiguous: ${sameAtCompany.map((p) => p.id).join(", ")} could all be this person` };
    if (sameAtCompany.length === 1) {
      const p = sameAtCompany[0]!;
      if (!isBlank(p.email)) return { kind: "refuse", reason: `${p.id} looks like the same person but already holds a different address` };
      const wanted: Partial<Record<FillColumn, string | null>> = {
        email: c.email.trim(), emailNormalized: email, emailStatus: REVEALED_EMAIL_STATUS, emailSource: REVEALED_EMAIL_SOURCE,
        seniority: c.seniority, city: c.city, region: c.region, country: c.country, ownerBdId: ctx.ownerBdId, preferredLanguage: ctx.language,
      };
      const set: Partial<Record<FillColumn, string>> = {};
      const previous: Partial<Record<FillColumn, string | null>> = {};
      for (const col of Object.keys(wanted) as FillColumn[]) {
        const next = wanted[col];
        // emailStatus is NOT NULL with default 'none': 'none' is the blank state, never a value to keep.
        const current: string | null = col === "emailStatus" ? (p.emailStatus === "none" ? null : p.emailStatus) : p[col];
        if (next && isBlank(current)) {
          set[col] = next;
          previous[col] = col === "emailStatus" ? p.emailStatus : current;
        }
      }
      return { kind: "fill", personId: p.id, evidence: `same first name, surname "${c.lastName}" is a token of "${p.lastName}", same company_key, no address on file`, set, previous };
    }

    const notes = ctx.existing
      .filter((p) => p.companyKey !== c.companyKey && normalizeNameKey(`${p.firstName ?? ""} ${p.lastName ?? ""}`) === normalizeNameKey(`${c.firstName} ${c.lastName}`))
      .map((p) => `same name filed elsewhere: ${p.id} (company_key=${p.companyKey ?? "none"})`);
    const row: NewPerson = {
      id: genId(),
      firstName: c.firstName,
      lastName: c.lastName,
      email: c.email.trim(),
      emailNormalized: email,
      emailStatus: REVEALED_EMAIL_STATUS,
      emailSource: REVEALED_EMAIL_SOURCE,
      company: display,
      companyKey: c.companyKey,
      jobTitle: c.jobTitle,
      roleGroup: classifyPosition(c.jobTitle),
      seniority: c.seniority,
      city: c.city,
      region: c.region,
      country: c.country,
      ownerBdId: ctx.ownerBdId,
      status: "new",
      sourceKey: REVEALED_EMAIL_SOURCE,
      preferredLanguage: ctx.language,
    };
    return { kind: "create", row, notes };
  });

  return {
    decisions,
    creates: decisions.flatMap((d) => (d.kind === "create" ? [d.row] : [])),
    fills: decisions.flatMap((d) => (d.kind === "fill" ? [d] : [])),
  };
}
