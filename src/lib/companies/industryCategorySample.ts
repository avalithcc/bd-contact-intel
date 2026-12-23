/**
 * Pure planning for scripts/load-industry-category-sample.ts: which companies make the sample, which of them may
 * still be written, and whether the md5 ordering skewed the industry mix. No database, no mutation of inputs.
 */
import { createHash } from "node:crypto";
import type { CompanyCategoryKey } from "@/lib/companyCategories";
import { planIndustryMapping, type MappableCategory, type MappingBasis } from "@/lib/companies/industryCategory";

export const SAMPLE_SIZE = 150;

/** Same value Postgres `md5(text)` returns (lower-case hex of the UTF-8 bytes). */
export function md5Hex(value: string): string {
  return createHash("md5").update(value, "utf8").digest("hex");
}

export interface FrameInput {
  companyKey: string;
  industry: string | null;
  /**
   * The company is a `target_company`. getCandidateCompanies never probes those whatever their category, so they
   * stay out of the frame: otherwise the yield measured on the sample would divide by companies that cannot yield.
   */
  isTarget: boolean;
}

export interface SampleItem {
  companyKey: string;
  industry: string;
  category: MappableCategory;
  /** "precedent" = the category copies rows already in `company_category`; "judgement" = no usable majority existed. */
  basis: MappingBasis;
}

/** Sample order: md5 first, then the key, so two keys with an equal hash still sort the same way on every run. */
export function compareSampleOrder(a: { hash: string; key: string }, b: { hash: string; key: string }): number {
  if (a.hash !== b.hash) return a.hash < b.hash ? -1 : 1;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/**
 * The frame is every company whose industry maps to a decided category that is NOT excluded. The sample is its first
 * `size` members ordered by md5(company_key), then company_key: stable across runs, unrelated to name, size or industry.
 */
export function selectSample(
  rows: readonly FrameInput[],
  excluded: readonly CompanyCategoryKey[],
  size: number,
): { frame: SampleItem[]; sample: SampleItem[] } {
  const industryByKey = new Map(rows.map((r) => [r.companyKey, r.industry]));
  const targetKeys = new Set(rows.filter((r) => r.isTarget).map((r) => r.companyKey));
  const frame: SampleItem[] = [];
  for (const p of planIndustryMapping(rows, excluded)) {
    if (p.outcome !== "write" || p.excluded || targetKeys.has(p.companyKey)) continue;
    frame.push({ companyKey: p.companyKey, industry: industryByKey.get(p.companyKey)!, category: p.category, basis: p.basis });
  }
  const hashed = frame.map((item) => ({ item, hash: md5Hex(item.companyKey) }));
  hashed.sort((a, b) => compareSampleOrder({ hash: a.hash, key: a.item.companyKey }, { hash: b.hash, key: b.item.companyKey }));
  const ordered = hashed.map((h) => h.item);
  return { frame: ordered, sample: ordered.slice(0, size) };
}

export interface PlannedWrite {
  key: string;
  from: string | null;
  to: MappableCategory;
}
export interface SkippedKey {
  key: string;
  current: string;
  wanted: MappableCategory;
}

export interface BlockedKey {
  key: string;
  wanted: MappableCategory;
  /** Person plus contact copies already holding a real category (null/'unclassified' are free, anything else blocks). */
  blockedCopies: number;
}

/**
 * Only a missing row or an `unclassified` one is writable. A key that GAINED a real category since the frame was
 * measured is never overwritten: it is returned in `skipped` so the caller counts and prints it.
 * `current` maps company_key -> its category right now; an absent key means "no row".
 *
 * A key with ANY person/contact copy already holding a real category is dropped from `writes` into `blocked`. The
 * probe-pool gate is `not bool_and(coalesce(category,'unclassified') in (excluded))` over a company's copies, so a
 * company holding `software_services` x1 and NULL x3 is out of the pool; writing an eligible category onto the 3
 * free copies flips the aggregate and makes the competitor probe-able. A copy that disagrees with the lookup table
 * means the company's data is inconsistent, so it is left for a human whatever the blocked category is.
 * `counts` is keyed by company_key; a key absent from it has no copies and is not blocked.
 */
export function planSampleWrites(
  sample: readonly SampleItem[],
  current: ReadonlyMap<string, string>,
  counts: ReadonlyMap<string, CopyCounts>,
  precedentOnly = false,
): { writes: PlannedWrite[]; skipped: SkippedKey[]; blocked: BlockedKey[]; heldJudgement: BlockedKey[] } {
  const writes: PlannedWrite[] = [];
  const skipped: SkippedKey[] = [];
  const blocked: BlockedKey[] = [];
  const heldJudgement: BlockedKey[] = [];
  for (const s of sample) {
    const now = current.get(s.companyKey);
    if (now !== undefined && now !== "unclassified") {
      skipped.push({ key: s.companyKey, current: now, wanted: s.category });
      continue;
    }
    // `precedentOnly` holds back every category the mapping reached by judgement rather than by copying rows already
    // in `company_category`. It separates "the CRM had already filed this industry" from "we decided", which is what
    // keeps a low probe yield attributable: a wrong mapping can then be told apart from a thin population. Measured
    // 2026-12-22, 7 of the 15 judgement industries in this sample have ZERO classified precedent and the other 8 have
    // between 1 and 4 companies. It is NOT a strength threshold and must not be read as one: nine PRECEDENT
    // industries also rest on a single classified company (the `precedent 1/1` notes in industryCategory.ts). A
    // minimum-n bar would be a different gate from this one.
    if (precedentOnly && s.basis !== "precedent") {
      heldJudgement.push({ key: s.companyKey, wanted: s.category, blockedCopies: 0 });
      continue;
    }
    const c = counts.get(s.companyKey);
    const blockedCopies = (c?.personBlocked ?? 0) + (c?.contactBlocked ?? 0);
    if (blockedCopies > 0) {
      blocked.push({ key: s.companyKey, wanted: s.category, blockedCopies });
      continue;
    }
    writes.push({ key: s.companyKey, from: now ?? null, to: s.category });
  }
  return { writes, skipped, blocked, heldJudgement };
}

export interface MixRow {
  industry: string;
  frame: number;
  sample: number;
  /** Count the sample would hold if it were a proportional draw from the frame. */
  expected: number;
  /** (sample - expected) / sd, with the finite-population correction. */
  z: number;
  flagged: boolean;
}

/** Industry mix of the sample next to the frame's. `flagged` = |z| >= zLimit; a flag is a prompt to look, not a defect. */
export function industryMix(sample: readonly SampleItem[], frame: readonly SampleItem[], zLimit = 2.5): MixRow[] {
  const count = (items: readonly SampleItem[]) => {
    const m = new Map<string, number>();
    for (const i of items) m.set(i.industry, (m.get(i.industry) ?? 0) + 1);
    return m;
  };
  const f = count(frame);
  const s = count(sample);
  const N = frame.length;
  const n = sample.length;
  return [...f.entries()]
    .map(([industry, fc]): MixRow => {
      const sc = s.get(industry) ?? 0;
      const p = N === 0 ? 0 : fc / N;
      const expected = n * p;
      const variance = N > 1 ? n * p * (1 - p) * ((N - n) / (N - 1)) : 0;
      const z = variance > 0 ? (sc - expected) / Math.sqrt(variance) : 0;
      return { industry, frame: fc, sample: sc, expected, z, flagged: Math.abs(z) >= zLimit };
    })
    .sort((a, b) => b.frame - a.frame || a.industry.localeCompare(b.industry));
}

/** Per-key counts of the denormalised copies discovery actually reads (person: not merged; contact: all). */
export interface CopyCounts {
  /** Rows whose company_category is null or `unclassified`: the only ones the load may touch. */
  personFree: number;
  /** Rows already holding a real category: never overwritten. */
  personBlocked: number;
  contactFree: number;
  contactBlocked: number;
}

export interface CopyPlan {
  key: string;
  personTouch: number;
  contactTouch: number;
  /** Rows that disagree with the frame (a real category where none should exist). */
  blocked: number;
}

/**
 * getCandidateCompanies reads person/contact.company_category, never the lookup table, so a lookup row with zero
 * touchable copies never reaches the probe pool. `untouchable` lists those keys; `disagreeing` lists keys where some
 * copy already holds a real category. A key absent from `counts` has no person and no contact row at all.
 */
export function planCopies(
  writes: readonly PlannedWrite[],
  counts: ReadonlyMap<string, CopyCounts>,
): { perKey: CopyPlan[]; untouchable: string[]; disagreeing: string[]; personTouch: number; contactTouch: number } {
  const perKey = writes.map((w): CopyPlan => {
    const c = counts.get(w.key);
    return {
      key: w.key,
      personTouch: c?.personFree ?? 0,
      contactTouch: c?.contactFree ?? 0,
      blocked: (c?.personBlocked ?? 0) + (c?.contactBlocked ?? 0),
    };
  });
  return {
    perKey,
    untouchable: perKey.filter((k) => k.personTouch + k.contactTouch === 0).map((k) => k.key),
    disagreeing: perKey.filter((k) => k.blocked > 0).map((k) => k.key),
    personTouch: perKey.reduce((n, k) => n + k.personTouch, 0),
    contactTouch: perKey.reduce((n, k) => n + k.contactTouch, 0),
  };
}

/** Keys whose copy update touched 0 rows although the lookup row was written: written but invisible to discovery. */
export function writtenButInvisible(
  writes: readonly PlannedWrite[],
  touched: ReadonlyMap<string, number>,
): string[] {
  return writes.filter((w) => (touched.get(w.key) ?? 0) === 0).map((w) => w.key);
}
