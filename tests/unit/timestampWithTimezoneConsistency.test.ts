/**
 * Deploy-order-hazard guard for the timestamptz migration
 * (openspec/decisions/2026-09-30-timestamptz-migration-plan.md, "biggest
 * risk"): a column becoming `timestamptz` in the DB while `schema.ts` still
 * says `withTimezone: false` for it (or the reverse) makes Drizzle's
 * `PgTimestamp.mapFromDriverValue` either append `+0000` to a string that
 * already carries an offset, or parse an offset-less string in the wrong
 * timezone — silently `Invalid Date` (or a wrong instant) on every typed
 * read of that table. A partial per-table flip — some of a table's
 * `timestamp(...)` columns updated to `{ withTimezone: true }`, others not
 * — is the same hazard at the granularity of a single migration PR.
 *
 * This test asserts every `timestamp(...)` column in a given table shares
 * the SAME `withTimezone` setting, so that mistake fails here instead of in
 * prod. `CONVERTED_TABLES` is the checklist future slices update as they
 * flip a table's columns to `{ withTimezone: true }` in the SAME PR as its
 * migration — keeping it here (checked against the schema itself) makes a
 * partial flip visible in review, not just in this file's own diff.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { getTableColumns, getTableName, is } from "drizzle-orm";
import { PgTable, PgTimestamp } from "drizzle-orm/pg-core";
import * as schema from "@/db/schema";

/**
 * Tables whose `timestamp(...)` columns have ALL been flipped to
 * `{ withTimezone: true }` in schema.ts, in step with an applied
 * `ALTER COLUMN ... TYPE timestamptz` migration (plan's "Slices" section).
 * Slice 1 (small, low-traffic tables), slice 2 (imported tables:
 * job_posting, contact, conversation, message), slice 3 (lead, person),
 * slice 4 (company), slice 5 (activity, task) and slice 6
 * (person_bd_connection, email_account, email_message,
 * follow_up_queue_item) have been converted — the migration is complete.
 */
const CONVERTED_TABLES: readonly string[] = [
  "meeting",
  "meeting_digest_send",
  "bd",
  "gmail_reminder_send",
  "scheduled_email",
  "email_attachment",
  "company_category",
  "target_company",
  "company_alias",
  "company_absorption_proposal",
  "sync_run",
  "discovery_run",
  "company_probe",
  "email_domain_check",
  "lead_source",
  "board_candidate",
  "person_property_history",
  "person_id_map",
  "merge_event",
  "duplicate_candidate",
  "audit_log",
  "migration_run",
  "saved_view",
  "company_property_history",
  "signal",
  "linkedin_scrape_job",
  "email_never_log",
  "task_digest_send",
  "tender",
  "tender_document",
  "tender_event",
  "tender_portal",
  "person_post_poll",
  "hiring_discovery_lead",
  "tender_requirement_status",
  "prospect_draft",
  "job_posting",
  "contact",
  "conversation",
  "message",
  "lead",
  "person",
  "company",
  "activity",
  "task",
  "person_bd_connection",
  "email_account",
  "email_message",
  "follow_up_queue_item",
  "sequence",
  "sequence_member",
  "sequence_draft",
  "sequence_send_claim",
  "email_suppression",
  "sequence_unsubscribe_token",
  "lusha_reveal",
];

function withTimezoneFlagsByTable(): Map<string, boolean[]> {
  const byTable = new Map<string, boolean[]>();
  for (const value of Object.values(schema)) {
    if (!is(value, PgTable)) continue;
    const flags = Object.values(getTableColumns(value))
      .filter((column) => is(column, PgTimestamp))
      .map((column) => column.withTimezone);
    if (flags.length > 0) byTable.set(getTableName(value), flags);
  }
  return byTable;
}

test("every table's timestamp columns share the same withTimezone setting (no partial per-table flip)", () => {
  for (const [tableName, flags] of withTimezoneFlagsByTable()) {
    assert.equal(
      new Set(flags).size,
      1,
      `${tableName} mixes withTimezone: true and withTimezone: false columns — a partial ` +
        `per-table flip is exactly the deploy-order hazard the migration plan warns about`,
    );
  }
});

test("CONVERTED_TABLES matches the tables whose columns are ALL withTimezone: true", () => {
  const actuallyConverted = [...withTimezoneFlagsByTable()]
    .filter(([, flags]) => flags.every((f) => f === true))
    .map(([tableName]) => tableName)
    .sort();
  assert.deepEqual(
    actuallyConverted,
    [...CONVERTED_TABLES].sort(),
    "update CONVERTED_TABLES in this test when a slice flips a table's timestamp columns to withTimezone: true",
  );
});

test("task.due_at is a timestamptz column, NOT a date column (slice 5 scope)", () => {
  // The plan keeps `due_at` a timestamp: moving it to a `date` column is a
  // separate follow-up and must not be bundled into the activity/task slice.
  assert.ok(is(schema.task.dueAt, PgTimestamp), "task.dueAt must stay a timestamp column");
  assert.equal((schema.task.dueAt as unknown as { withTimezone: boolean }).withTimezone, true);
});

test("won-drilldown coalesce operands are both timestamptz (no session-TimeZone cast)", () => {
  // src/lib/reports/queries.ts: coalesce(rpt_won_at.pbc_won_at, rpt_won_companies.pbc_updated_at),
  // i.e. activity.created_at against company.updated_at. While activity.created_at
  // was naive, Postgres cast it with the session TimeZone; once both are
  // timestamptz that dependency disappears.
  assert.equal(schema.activity.createdAt.columnType, "PgTimestamp");
  assert.equal((schema.activity.createdAt as unknown as { withTimezone: boolean }).withTimezone, true);
  assert.equal((schema.company.updatedAt as unknown as { withTimezone: boolean }).withTimezone, true);
});

test("the migration is finished: no naive timestamp(...) column remains in schema.ts", () => {
  // Every timestamp column became timestamptz in slices 1-6. A new column
  // declared as a bare `timestamp("x")` (or `{ withTimezone: false }`) would
  // silently reintroduce the session-TimeZone and deploy-order hazards.
  const source = readFileSync(join(process.cwd(), "src/db/schema.ts"), "utf8");
  const naive = [...source.matchAll(/\btimestamp\(\s*"([^"]+)"\s*(?:,\s*\{([^}]*)\})?\s*\)/g)]
    .filter((m) => !/withTimezone:\s*true/.test(m[2] ?? ""))
    .map((m) => m[1]);
  assert.deepEqual(naive, [], "every timestamp column must be declared { withTimezone: true }");
  for (const [tableName, flags] of withTimezoneFlagsByTable()) {
    assert.ok(flags.every((f) => f === true), `${tableName} still has a naive timestamp column`);
  }
});
