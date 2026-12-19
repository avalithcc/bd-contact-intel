/**
 * Payload and planner for scripts/load-miami-targets.ts.
 *
 * PUBLIC FACTS ONLY: company names, city, industry, headcount and the
 * hiring/buying role titles observed in public job data. No person, no email,
 * no BD id (the owner is a CLI argument), so this file is safe in a public repo.
 *
 * Everything here is pure: planners clone, never mutate their inputs.
 */
import { normalizeCompanyKey } from "@/lib/companyCategories";

export const SIGNAL_OBSERVED_ON = "2026-12-19";
export const SIGNAL_SOURCE = "Monid/LinkedIn job data (estrategias/monid-hiring-signal.md)";
/** Marks an appended signal so a re-run recognises it and appends nothing. */
export const SIGNAL_MARKER = `[Hiring signal ${SIGNAL_OBSERVED_ON}]`;
export const LOAD_COUNTRY = "United States";

export interface TargetSpec {
  displayName: string;
  /** The key the brief expects; a mismatch with normalizeCompanyKey blocks the row. */
  expectedKey: string;
  mode: "create" | "enrich";
  city: string | null;
  industry: string;
  employees: number;
  engineering: readonly string[];
  buying: readonly string[];
}

export const TARGETS: readonly TargetSpec[] = [
  { displayName: "Seminole Hard Rock Support Services", expectedKey: "seminole hard rock support services", mode: "create", city: null, industry: "Juegos de apuestas y casinos", employees: 696, engineering: ["Backend III", "DevOps III", "DevOps II"], buying: ["Workforce Planning Analyst"] },
  { displayName: "Atlas Air", expectedKey: "atlas air", mode: "create", city: null, industry: "Aerolíneas/aviación", employees: 3519, engineering: ["Data Engineer"], buying: ["Manager, Strategic Sourcing & Supplier Management"] },
  { displayName: "AutoNation", expectedKey: "autonation", mode: "create", city: "Fort Lauderdale", industry: "Minoristas", employees: 11379, engineering: [], buying: ["Director of Technology Procurement"] },
  { displayName: "BHG Financial", expectedKey: "bhg financial", mode: "create", city: null, industry: "Servicios financieros", employees: 1245, engineering: [], buying: ["Sourcing and Vendor Manager"] },
  { displayName: "Hotwire Communications", expectedKey: "hotwire communications", mode: "create", city: null, industry: "Telecomunicaciones", employees: 1617, engineering: [], buying: ["Procurement Manager"] },
  { displayName: "Jackson Health System", expectedKey: "jackson health system", mode: "create", city: "Miami", industry: "Ámbito sanitario y hospitalario", employees: 5854, engineering: [], buying: ["Staffing Analyst, JHS Workforce Plus"] },
  { displayName: "Carnival Corporation", expectedKey: "carnival corporation", mode: "create", city: "Miami", industry: "Ocio, viajes y turismo", employees: 3243, engineering: ["Engineer AI/ML"], buying: ["Global Strategic Sourcing IT (x2)"] },
  { displayName: "Royal Caribbean Group", expectedKey: "royal caribbean group", mode: "enrich", city: "Miami", industry: "Ocio, viajes y turismo", employees: 44279, engineering: ["AI Engineer (x2)", "Senior Engineer Platform", "SRE"], buying: ["AVP Technology Procurement (x2)"] },
  { displayName: "Amdocs", expectedKey: "amdocs", mode: "enrich", city: null, industry: "Software de ordenador", employees: 31777, engineering: [], buying: ["Category Manager, Strategic Sourcing Technology"] },
  { displayName: "Palo Alto Networks", expectedKey: "palo alto networks", mode: "enrich", city: null, industry: "Seguridad informática y de red", employees: 24251, engineering: [], buying: ["Sr. Vendor Manager"] },
  { displayName: "Ingram Micro", expectedKey: "ingram micro", mode: "enrich", city: null, industry: "Venta al por mayor", employees: 30122, engineering: [], buying: ["Vendor Business Manager"] },
];

export const DEFERRED = [
  { displayName: "DHL", reason: "group vs. dhl freight subsidiary mapping is unresolved" },
] as const;

export function buildSignalNote(spec: TargetSpec): string {
  const lines = [
    `${SIGNAL_MARKER} Source: ${SIGNAL_SOURCE}. Employees: ${spec.employees}.`,
    `Engineering reqs: ${spec.engineering.length ? spec.engineering.join("; ") : "none observed"}.`,
    `Buying function: ${spec.buying.join("; ")}.`,
  ];
  return lines.join("\n");
}

/** Append the signal to existing notes; unchanged when it is already there. */
export function appendSignal(existing: string | null, signal: string): string {
  if (existing && existing.includes(SIGNAL_MARKER)) return existing;
  return existing && existing.trim() ? `${existing}\n\n${signal}` : signal;
}

export type ExistingCompany = {
  companyKey: string;
  displayName: string;
  city: string | null;
  country: string | null;
  industry: string | null;
  ownerBdId: string | null;
  notes: string | null;
};

export type TargetPlan =
  | { action: "blocked"; displayName: string; key: string; reason: string }
  | { action: "insert"; key: string; row: Record<string, string | null> }
  | { action: "noop"; key: string }
  | {
      action: "update";
      key: string;
      /** Only columns that are NULL today, plus notes. */
      set: Record<string, string>;
      previous: Record<string, string | null>;
    };

/** The one key builder: producer and reader both use this. */
export function targetKey(spec: TargetSpec): string {
  return normalizeCompanyKey(spec.displayName);
}

export function planTarget(spec: TargetSpec, existing: ExistingCompany | null, ownerBdId: string): TargetPlan {
  const key = targetKey(spec);
  if (key !== spec.expectedKey) {
    return { action: "blocked", displayName: spec.displayName, key, reason: `normalizeCompanyKey gives "${key}", brief expects "${spec.expectedKey}"` };
  }
  const signal = buildSignalNote(spec);
  if (!existing) {
    if (spec.mode === "enrich") {
      return { action: "blocked", displayName: spec.displayName, key, reason: "expected an existing row, found none" };
    }
    return {
      action: "insert",
      key,
      row: {
        companyKey: key,
        displayName: spec.displayName,
        city: spec.city,
        country: LOAD_COUNTRY,
        industry: spec.industry,
        ownerBdId,
        notes: signal,
        createdByBdId: ownerBdId,
        updatedByBdId: ownerBdId,
      },
    };
  }
  if (spec.mode === "create") {
    return { action: "blocked", displayName: spec.displayName, key, reason: "row already exists, load would not be a plain insert" };
  }
  const set: Record<string, string> = {};
  const previous: Record<string, string | null> = {};
  const fill = (col: "city" | "country" | "industry" | "ownerBdId", value: string | null) => {
    if (existing[col] === null && value !== null) {
      set[col] = value;
      previous[col] = null;
    }
  };
  fill("city", spec.city);
  fill("country", LOAD_COUNTRY);
  fill("industry", spec.industry);
  fill("ownerBdId", ownerBdId);
  const notes = appendSignal(existing.notes, signal);
  if (notes !== existing.notes) {
    set.notes = notes;
    previous.notes = existing.notes;
  }
  if (Object.keys(set).length === 0) return { action: "noop", key };
  set.updatedByBdId = ownerBdId;
  return { action: "update", key, set, previous };
}
