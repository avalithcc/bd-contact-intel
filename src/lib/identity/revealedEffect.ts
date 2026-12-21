/**
 * Pure helpers for what a revealed-contact FILL actually did, as opposed to what the plan wanted.
 * No `@/db` import on purpose: revealedContactsDb.ts cannot be unit-tested, this module can.
 *
 * The fill UPDATE only writes a column that is still blank, so a concurrent writer can make a planned column
 * a no-op. History and the audit row (the only revert path) must describe the landed effect, never the plan.
 */
import type { FillColumn } from "./revealedContacts";

/** Every column the fill UPDATE can touch: the camelCase plan key and its person column. */
export const FILL_COLUMNS: readonly { key: FillColumn; db: string }[] = [
  { key: "email", db: "email" },
  { key: "emailNormalized", db: "email_normalized" },
  { key: "emailStatus", db: "email_status" },
  { key: "emailSource", db: "email_source" },
  { key: "seniority", db: "seniority" },
  { key: "city", db: "city" },
  { key: "region", db: "region" },
  { key: "country", db: "country" },
  { key: "ownerBdId", db: "owner_bd_id" },
  { key: "preferredLanguage", db: "preferred_language" },
];

/** A person row read under the row lock, or returned by the UPDATE. Timestamps are ::text (full precision). */
export interface PersonSnapshot {
  id: string;
  mergedIntoId: string | null;
  columns: Record<FillColumn, string | null>;
  updatedAt: string | null;
  updatedByBdId: string | null;
}

export type RawSnapshotRow = Record<string, string | null | undefined> & { id: string };

/** Normalise a raw row (snake_case, strings) into a snapshot. */
export function snapshotFromRow(row: RawSnapshotRow): PersonSnapshot {
  const columns = {} as Record<FillColumn, string | null>;
  for (const { key, db } of FILL_COLUMNS) columns[key] = row[db] ?? null;
  return { id: row.id, mergedIntoId: row.merged_into_id ?? null, columns, updatedAt: row.updated_at ?? null, updatedByBdId: row.updated_by_bd_id ?? null };
}

export interface FillEffect {
  personId: string;
  /** Only columns whose value really changed, with the value that landed. */
  set: Partial<Record<FillColumn, string | null>>;
  /** The real pre-update value of each landed column, plus the row's updated_at / updated_by_bd_id. */
  previous: Partial<Record<FillColumn, string | null>> & { updatedAt: string | null; updatedByBdId: string | null };
  /** Planned columns the guard kept (another writer got there first). */
  plannedNotLanded: FillColumn[];
  history: { personId: string; property: FillColumn; oldValue: string | null; newValue: string | null }[];
}

/** One object with named fields: `before` and `after` share a shape, so positional arguments could be swapped silently. */
export function effectOfFill({ plannedSet, before, after }: { plannedSet: Partial<Record<FillColumn, string>>; before: PersonSnapshot; after: PersonSnapshot }): FillEffect {
  const set: FillEffect["set"] = {};
  const previous: FillEffect["previous"] = { updatedAt: before.updatedAt, updatedByBdId: before.updatedByBdId };
  const history: FillEffect["history"] = [];
  const plannedNotLanded: FillColumn[] = [];
  for (const { key } of FILL_COLUMNS) {
    const was = before.columns[key];
    const now = after.columns[key];
    if (was !== now) {
      set[key] = now;
      previous[key] = was;
      history.push({ personId: before.id, property: key, oldValue: was, newValue: now });
    } else if (plannedSet[key] !== undefined) plannedNotLanded.push(key);
  }
  return { personId: before.id, set, previous, plannedNotLanded, history };
}

/** Say precisely why a planned fill target cannot be filled, from the row read under lock. */
export function describeFillMismatch(personId: string, before: PersonSnapshot | undefined): string | null {
  if (!before) return `${personId} no longer exists`;
  if (before.mergedIntoId) return `${personId} was merged into ${before.mergedIntoId}`;
  if ((before.columns.email ?? "").trim() !== "") return `${personId} now holds an address (email_source ${before.columns.emailSource ?? "none"}, updated ${before.updatedAt ?? "?"})`;
  return null;
}

export function buildAuditFills(effects: readonly FillEffect[], historyRowIds: Record<string, string[]>) {
  return effects.map((e) => ({ personId: e.personId, set: e.set, previous: e.previous, plannedNotLanded: e.plannedNotLanded, historyRowIds: historyRowIds[e.personId] ?? [] }));
}
