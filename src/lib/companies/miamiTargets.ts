/**
 * Payload and planner for scripts/load-miami-targets.ts.
 *
 * PUBLIC FACTS ONLY: company names, city, industry, headcount and the
 * hiring/buying role titles observed in public job data. No person, no email,
 * no BD id (the owner is a CLI argument), so this file is safe in a public repo.
 *
 * Everything here is pure: planners clone, never mutate their inputs.
 */
import type { company } from "@/db/schema";
import { normalizeCompanyKey } from "@/lib/companyCategories";

export const SIGNAL_OBSERVED_ON = "2026-12-19";
/** Marks a signal so a re-run recognises "this load already ran here". Production rows carry it: never change it. */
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
  { displayName: "Carnival Corporation", expectedKey: "carnival", mode: "create", city: "Miami", industry: "Ocio, viajes y turismo", employees: 3243, engineering: ["Engineer AI/ML"], buying: ["Global Strategic Sourcing IT (x2)"] },
  { displayName: "Royal Caribbean Group", expectedKey: "royal caribbean group", mode: "enrich", city: "Miami", industry: "Ocio, viajes y turismo", employees: 44279, engineering: ["AI Engineer (x2)", "Senior Engineer Platform", "SRE"], buying: ["AVP Technology Procurement (x2)"] },
  { displayName: "Amdocs", expectedKey: "amdocs", mode: "enrich", city: null, industry: "Software de ordenador", employees: 31777, engineering: [], buying: ["Category Manager, Strategic Sourcing Technology"] },
  { displayName: "Palo Alto Networks", expectedKey: "palo alto networks", mode: "enrich", city: null, industry: "Seguridad informática y de red", employees: 24251, engineering: [], buying: ["Sr. Vendor Manager"] },
  { displayName: "Ingram Micro", expectedKey: "ingram micro", mode: "enrich", city: null, industry: "Venta al por mayor", employees: 30122, engineering: [], buying: ["Vendor Business Manager"] },
];

export const DEFERRED = [
  { displayName: "DHL", reason: "group vs. dhl freight subsidiary mapping is unresolved" },
] as const;

/** Neutral Spanish: this text is CRM record content a BD reads. Role titles stay as published. */
export function buildSignalNote(spec: TargetSpec): string {
  const lines = [
    `${SIGNAL_MARKER} Fuente: datos de ofertas de empleo de LinkedIn, observados el ${SIGNAL_OBSERVED_ON}. Empleados: ${spec.employees}.`,
    `Vacantes de ingeniería: ${spec.engineering.length ? spec.engineering.join("; ") : "ninguna observada"}.`,
    `Función de compras: ${spec.buying.join("; ")}.`,
  ];
  return lines.join("\n");
}

/**
 * The block as the FIRST load wrote it (English, with a path from another
 * workspace). Kept verbatim only so --repair-notes can find it byte for byte.
 */
export function buildLegacySignalNote(spec: TargetSpec): string {
  const lines = [
    `${SIGNAL_MARKER} Source: Monid/LinkedIn job data (estrategias/monid-hiring-signal.md). Employees: ${spec.employees}.`,
    `Engineering reqs: ${spec.engineering.length ? spec.engineering.join("; ") : "none observed"}.`,
    `Buying function: ${spec.buying.join("; ")}.`,
  ];
  return lines.join("\n");
}

export type NotesRepair =
  | { action: "repair"; key: string; notes: string }
  | { action: "noop"; key: string }
  | { action: "skipped"; key: string; reason: string };

/**
 * Rewrite ONLY the legacy signal block to the current text. Everything around it
 * (what a BD wrote) is preserved byte for byte. A row whose block is not found
 * verbatim is skipped, never guessed at.
 */
export function planNotesRepair(spec: TargetSpec, currentNotes: string | null): NotesRepair {
  const key = targetKey(spec);
  const legacy = buildLegacySignalNote(spec);
  const fresh = buildSignalNote(spec);
  if (!currentNotes || !currentNotes.includes(SIGNAL_MARKER)) return { action: "skipped", key, reason: "no signal marker in notes" };
  if (currentNotes.includes(fresh)) return { action: "noop", key };
  const at = currentNotes.indexOf(legacy);
  if (at === -1) return { action: "skipped", key, reason: "marker present but the legacy block is not verbatim; left untouched" };
  return { action: "repair", key, notes: currentNotes.slice(0, at) + fresh + currentNotes.slice(at + legacy.length) };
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
  updatedAt: Date;
  updatedByBdId: string | null;
};

type FillColumn = "city" | "country" | "industry" | "ownerBdId";
type WrittenColumn = FillColumn | "notes";

/** Typed against the table, so a misspelled column is a compile error, not a silently dropped value. */
export type InsertRow = typeof company.$inferInsert;

export type TargetPlan =
  | { action: "blocked"; displayName: string; key: string; reason: string }
  | { action: "insert"; key: string; row: InsertRow }
  | { action: "noop"; key: string }
  | {
      action: "update";
      key: string;
      /** Only columns that are NULL today, plus notes. */
      set: Partial<Record<WrittenColumn, string>> & { updatedByBdId: string };
      /** The value each written column had before; null means it was NULL. */
      previous: Partial<Record<WrittenColumn, string | null>>;
      /** updated_at / updated_by_bd_id are overwritten by the update: kept here so the revert is complete. */
      previousUpdatedAt: string;
      previousUpdatedByBdId: string | null;
    };

/** What the database says about the keys, read by the script and ENFORCED here. */
export interface PlanChecks {
  /** company_alias.alias_key values that equal a target key. */
  aliasKeys: ReadonlySet<string>;
  /** Live person rows whose company_key equals a target key. */
  personCounts: ReadonlyMap<string, number>;
}

/** The one key builder: producer and reader both use this. */
export function targetKey(spec: TargetSpec): string {
  return normalizeCompanyKey(spec.displayName);
}

/**
 * `existing` carrying SIGNAL_MARKER in notes means "this load already ran on
 * this row" for EVERY column, not just notes: a BD who later cleared the owner,
 * city, industry or country on purpose must not have it refilled. That is a
 * no-op for create and enrich rows alike.
 */
export function planTarget(spec: TargetSpec, existing: ExistingCompany | null, ownerBdId: string, checks: PlanChecks): TargetPlan {
  const key = targetKey(spec);
  const blocked = (reason: string): TargetPlan => ({ action: "blocked", displayName: spec.displayName, key, reason });
  if (key !== spec.expectedKey) {
    return blocked(`normalizeCompanyKey gives "${key}", brief expects "${spec.expectedKey}"`);
  }
  const signal = buildSignalNote(spec);
  if (existing?.notes?.includes(SIGNAL_MARKER)) return { action: "noop", key };
  if (!existing) {
    if (spec.mode === "enrich") return blocked("expected an existing row, found none");
    if (checks.aliasKeys.has(key)) {
      return blocked("the key is already a company_alias.alias_key; a company row would shadow that alias");
    }
    const people = checks.personCounts.get(key) ?? 0;
    if (people > 0) {
      return blocked(`${people} live person row(s) already point at this key with no company row; resolve them first`);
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
    return blocked("row already exists without the hiring-signal marker; the key was taken by something else");
  }
  const set: Partial<Record<WrittenColumn, string>> = {};
  const previous: Partial<Record<WrittenColumn, string | null>> = {};
  const fill = (col: FillColumn, value: string | null) => {
    if (existing[col] === null && value !== null) {
      set[col] = value;
      previous[col] = null;
    }
  };
  fill("city", spec.city);
  fill("country", LOAD_COUNTRY);
  fill("industry", spec.industry);
  fill("ownerBdId", ownerBdId);
  // The marker is absent here (checked above), so the signal is always appended.
  set.notes = appendSignal(existing.notes, signal);
  previous.notes = existing.notes;
  return {
    action: "update",
    key,
    set: { ...set, updatedByBdId: ownerBdId },
    previous,
    previousUpdatedAt: existing.updatedAt.toISOString(),
    previousUpdatedByBdId: existing.updatedByBdId,
  };
}

export type UpdatePlan = Extract<TargetPlan, { action: "update" }>;

/** One 'import' history row per filled column (notes has no history by design). */
export function buildHistoryRows(updates: readonly UpdatePlan[], ownerBdId: string) {
  return updates.flatMap((u) =>
    (Object.keys(u.previous) as WrittenColumn[])
      .filter((c) => c !== "notes")
      .map((c) => ({ companyKey: u.key, property: c, oldValue: u.previous[c] ?? null, newValue: u.set[c] ?? null, changedByBdId: ownerBdId, source: "import" })),
  );
}

/** Everything a revert needs, from audit_log alone. */
export function buildAuditMetadata(args: {
  insertedKeys: readonly string[];
  updates: readonly UpdatePlan[];
  /** Ids returned by the history insert. */
  historyRows: readonly { id: string; companyKey: string }[];
  deferred: readonly string[];
  blocked: readonly string[];
}) {
  return {
    insertedKeys: [...args.insertedKeys],
    updated: args.updates.map((u) => ({
      key: u.key,
      previous: { ...u.previous },
      previousUpdatedAt: u.previousUpdatedAt,
      previousUpdatedByBdId: u.previousUpdatedByBdId,
      historyRowIds: args.historyRows.filter((h) => h.companyKey === u.key).map((h) => h.id),
    })),
    deferred: [...args.deferred],
    blocked: [...args.blocked],
  };
}

export class RehearsalRollback extends Error {}

/**
 * Runs `body` inside a transaction. In a rehearsal the body's work is rolled
 * back by throwing after it finishes; otherwise the transaction commits.
 */
export async function runLoadTransaction<Tx>(
  transaction: (fn: (tx: Tx) => Promise<void>) => Promise<void>,
  rehearse: boolean,
  body: (tx: Tx) => Promise<void>,
): Promise<"committed" | "rolled-back"> {
  try {
    await transaction(async (tx) => {
      await body(tx);
      if (rehearse) throw new RehearsalRollback();
    });
    return "committed";
  } catch (err) {
    if (err instanceof RehearsalRollback) return "rolled-back";
    throw err;
  }
}
