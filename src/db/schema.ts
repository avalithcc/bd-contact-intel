import {
  pgTable,
  uuid,
  text,
  timestamp,
  date,
  index,
  uniqueIndex,
  unique,
  primaryKey,
  boolean,
  jsonb,
  integer,
  smallint,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// A Business Developer. In v1 this stands in for the authenticated user;
// it will later map 1:1 to a Supabase auth user id.
export const bd = pgTable("bd", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // 'bd' | 'admin' (design D5, R5). The owner is seeded as the first admin
  // by drizzle/0013_unified_person.sql. Gated via
  // src/lib/auth/requireAdmin.ts, never checked ad hoc.
  role: text("role").notNull().default("bd"),
  // The BD's own complete HTML email signature, already sanitized at save
  // (src/lib/signature/sanitize.ts) and re-sanitized when appended at send.
  // NULL = no signature: the BD keeps sending plain text.
  signatureHtml: text("signature_html"),
  // Whether this BD may spend Lusha credits (drizzle/0047). NEW BDs start disabled (the default); the migration set every
  // BD that existed to true. Only an admin changes it (/admin/lusha), and every change writes an audit_log row. Admins are
  // not exempt. Disabling stops NEW reveals only: past reveals and consumption stay.
  lushaEnabled: boolean("lusha_enabled").notNull().default(false),
  // This BD's own Lusha ceiling, in CREDITS per Argentina day (drizzle/0060). NULL = no personal cap: only the global monthly and daily
  // caps apply, exactly as before. 0 is a real value and means "blocked", never "no cap". It counts the same credits as the global
  // daily cap (coalesce(credits_charged, credits_reserved) over the ART day). NOT a contact count: revealing one email costs 2 credits
  // (a search row plus the emails row, and the search is charged even when it finds nothing), so 12 is about 6 contacts. Read and
  // enforced inside the reservation transaction (revealDb.ts); there is no editor yet, the value is set by hand.
  lushaPersonalDailyCreditCap: integer("lusha_personal_daily_credit_cap"),
  // When this BD was last seen using the CRM (drizzle/0048). Written by getCurrentBd, throttled (src/lib/auth/lastSeenPolicy.ts, written by lastSeenDb.ts).
  // The migration backfilled every BD that existed to now(); a BD created later stays NULL until the first visit, and the
  // reminder planner reads coalesce(last_seen_at, created_at).
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  // Whether the Gmail reminder cron may email this BD (drizzle/0048). Data only, no UI yet. The migration switched it off
  // for the two e2e test accounts by email; the launch-readiness seed does the same on a fresh scratch database.
  emailRemindersEnabled: boolean("email_reminders_enabled").notNull().default(true),
  // RoleGroupKeys this BD does NOT want entering their daily follow-up queue (drizzle/0065). Empty = every group enters, the pre-change
  // behavior, so nothing changes for a BD until they opt in. A deny-list on purpose: a group added later enters by default. It decides
  // who ENTERS the next daily build only (candidateQuery.ts); rows already in the queue stay until worked, dropped or expired. Written
  // by the BD themself from /follow-ups (roleGroupPreference.ts validates every key); no audit_log row, it is a view preference.
  followUpExcludedRoleGroups: text("follow_up_excluded_role_groups").array().notNull().default(sql`'{}'::text[]`),
  // Whether the auto-prospecting consumer may DRAFT for this BD's contacts (drizzle/0070). OFF by default: a new BD, and every
  // BD that existed, starts disabled. It only gates drafting; nothing in this path sends. Changed by hand until a switch exists.
  autoProspectingEnabled: boolean("auto_prospecting_enabled").notNull().default(false),
});

// A contact, private to exactly one BD.
// `profileKey` is the normalized LinkedIn profile URL and is the identity
// used both for per-BD dedup and for cross-BD overlap detection.
export const contact = pgTable(
  "contact",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bdId: uuid("bd_id")
      .notNull()
      .references(() => bd.id, { onDelete: "cascade" }),
    profileKey: text("profile_key").notNull(),
    firstName: text("first_name"),
    lastName: text("last_name"),
    company: text("company"),
    position: text("position"),
    // Deterministic grouping of `position` into a coarse role bucket (see
    // src/lib/roleGroups.ts), computed at import/backfill time so filtering
    // doesn't require re-classifying on every query.
    roleGroup: text("role_group"),
    // Deterministic mapping of `company` into an industry category, looked
    // up from the `company_category` table at import/backfill time (see
    // src/lib/companyCategories.ts and scripts/backfill-company-categories.ts).
    companyCategory: text("company_category"),
    // Normalized key for `company` (see
    // src/lib/companyCategories.ts#normalizeCompanyKey), computed at
    // import/backfill time (see scripts/backfill-company-keys.ts). Used to
    // match a contact's employer against `target_company.company_key` (or
    // `company_alias.alias_key`) for the hiring-signals crossover — see
    // src/lib/hiring/queries.ts.
    companyKey: text("company_key"),
    email: text("email"),
    industry: text("industry"), // derived later (v2 enrichment)
    connectedOn: text("connected_on"),
    // Denormalized LinkedIn-message signals, recomputed in bulk (one pass,
    // not per row) after every messages.csv import — see
    // src/lib/queries.ts#recomputeMessageSignals and
    // src/lib/messagesCsv.ts. Only populated for 1:1 conversations (a
    // contact matched via `conversation.peer_profile_key`); group threads
    // don't attribute to a single contact.
    messageCount: integer("message_count").notNull().default(0),
    sentCount: integer("sent_count").notNull().default(0),
    receivedCount: integer("received_count").notNull().default(0),
    firstMessageAt: timestamp("first_message_at", { withTimezone: true }),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
    // Email lookup results — persisted from live Hunter.io queries or contact
    // creation/enrichment. Follows lead.email_status naming: 'verified' | 'probable' | 'none'.
    emailStatus: text("email_status").notNull().default("none"),
    // Confidence score from the richest email source (0-100); null when not available.
    emailConfidence: integer("email_confidence"),
    // Which source produced the current email (e.g. "linkedin_export", "hunter_finder").
    emailSource: text("email_source"),
    // Whether the BD sent the first message in the earliest conversation
    // with this contact. Null until at least one message has been imported.
    initiatedByMe: boolean("initiated_by_me"),
    // True once both sides have sent at least one (non-draft) message.
    reciprocal: boolean("reciprocal").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // one row per (owner, profile) — re-uploads upsert instead of duplicating
    bdProfileUnique: unique("contact_bd_profile_unique").on(
      t.bdId,
      t.profileKey,
    ),
    byBd: index("contact_bd_idx").on(t.bdId),
    byBdCompany: index("contact_bd_company_idx").on(t.bdId, t.company),
    byBdPosition: index("contact_bd_position_idx").on(t.bdId, t.position),
    byBdRoleGroup: index("contact_bd_role_group_idx").on(t.bdId, t.roleGroup),
    byBdCompanyCategory: index("contact_bd_company_category_idx").on(
      t.bdId,
      t.companyCategory,
    ),
    byBdCompanyKey: index("contact_bd_company_key_idx").on(
      t.bdId,
      t.companyKey,
    ),
    // powers the cross-BD overlap lookup ("also in María's base")
    byProfileKey: index("contact_profile_key_idx").on(t.profileKey),
    byBdLastMessage: index("contact_bd_last_message_idx").on(
      t.bdId,
      t.lastMessageAt,
    ),
    byBdReciprocal: index("contact_bd_reciprocal_idx").on(
      t.bdId,
      t.reciprocal,
    ),
  }),
);

export type Contact = typeof contact.$inferSelect;
export type NewContact = typeof contact.$inferInsert;

// Shared company name -> industry category mapping. Contains only company
// names and their category (no BD ownership info), so it is not scoped to a
// single BD. Populated via scripts/seed-company-categories.ts from a
// private, out-of-repo JSON file (see that script for details) — never
// commit the mapping data itself.
export const companyCategory = pgTable("company_category", {
  // Normalized company key (see src/lib/companyCategories.ts#normalizeCompanyKey).
  key: text("key").primaryKey(),
  category: text("category").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type CompanyCategoryRow = typeof companyCategory.$inferSelect;
export type NewCompanyCategoryRow = typeof companyCategory.$inferInsert;

// A company whose public job board is polled for hiring signals. Shared
// across BDs (public job data, no BD ownership), same rationale as
// `companyCategory` above — so no bd_id here.
export const targetCompany = pgTable("target_company", {
  // Normalized company key (see
  // src/lib/companyCategories.ts#normalizeCompanyKey), so hiring signals can
  // later be joined against contact.company / contact.companyCategory by
  // the same key.
  companyKey: text("company_key").primaryKey(),
  displayName: text("display_name").notNull(),
  // Applicant tracking system this company's postings are fetched from. See
  // src/lib/hiring/registry.ts for the adapter registered per value.
  ats: text("ats").notNull(),
  // Adapter-specific config, e.g. { slug: "acme" } for Lever.
  config: jsonb("config").notNull(),
  // DEPRECATED: was an optional country-code filter (e.g. "AR") that
  // caused sync.ts to silently DROP every posting whose location didn't
  // match, so a US-market opening at a LATAM-flagged company was lost at
  // import and unrecoverable. sync.ts no longer reads this column — every
  // posting the ATS returns is now stored and classified into
  // `job_posting.market` instead (see src/lib/hiring/markets.ts). Column
  // kept (not dropped) so existing rows aren't destructively migrated;
  // revisit only if a genuinely useful "restrict this company to market X"
  // per-company feature is built on top of the market column.
  countryFilter: text("country_filter"),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // Startup classification for the /outreach "Startups only" filter — is
  // this a venture-backed or founder-led tech company in growth stage,
  // rather than a large public incumbent, a consultancy/agency, or a
  // traditional non-tech corporation? See
  // src/lib/hiring/startupClassification.ts for the exact prompt and the
  // classifier that populates these three columns. Nullable: NULL means
  // "not classified yet" (a distinct state from "classified as not a
  // startup"), so the /outreach filter can exclude unclassified companies
  // instead of guessing. Classified lazily, in small capped batches, from
  // the hiring-sync cron route (src/app/api/hiring/sync/route.ts) rather
  // than at company-seed time, since it costs an AI Gateway call per
  // company.
  isStartup: boolean("is_startup"),
  startupClassifiedAt: timestamp("startup_classified_at", { withTimezone: true }),
  // Short, human-readable justification from the model — shown as a
  // tooltip on the "Startup" badge (see outreachReasons in
  // src/lib/outreach/queries.ts) so the classification is inspectable
  // rather than an unexplained mark. Null until classified, same as the two
  // columns above.
  startupReason: text("startup_reason"),
});

export type TargetCompany = typeof targetCompany.$inferSelect;
export type NewTargetCompany = typeof targetCompany.$inferInsert;

// Alternate normalized company keys that resolve to a given target company,
// for matching contacts whose `company` free text normalizes to a
// different key than the target company's own (e.g. a legal entity name vs.
// the brand name used on LinkedIn). Seeded via the optional `aliases` field
// in scripts/seed-target-companies.ts. Shared across BDs, same rationale as
// `targetCompany`.
export const companyAlias = pgTable(
  "company_alias",
  {
    // Normalized key as it appears in contact.company_key.
    aliasKey: text("alias_key").primaryKey(),
    // The canonical key an alias resolves to: a foreign key to `company`
    // (migration 0039; it used to point at target_company). The canonical
    // record is usually a plain CRM company, not a hiring target, and
    // scripts/merge-companies.ts writes one alias per merged-away key so a
    // re-import lands on the survivor. Pointing at `company` also means an
    // alias can never name a company that does not exist. ON DELETE CASCADE:
    // an alias to a deleted company is meaningless, and both delete paths
    // that touch company rows repoint (merge) or refuse (non-company cleanup)
    // before deleting, so the cascade never removes an alias that still matters.
    companyKey: text("company_key")
      .notNull()
      .references(() => company.companyKey, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    byCompanyKey: index("company_alias_company_key_idx").on(t.companyKey),
  }),
);

export type CompanyAlias = typeof companyAlias.$inferSelect;
export type NewCompanyAlias = typeof companyAlias.$inferInsert;

// A BD's proposal that one company was absorbed by (or renamed into) another. A SUGGESTION for the owner: the
// merge itself stays owner-only (scripts/merge-companies.ts) and never reads this table as input. Free-text
// `status`, no CHECK (same convention as relationship_stage): 'open' | 'applied' | 'rejected' | 'withdrawn' (the proposer's own retraction, never the owner's `rejected`), validated in
// src/lib/companies/absorption.ts. ON DELETE differs per side, deliberately (migration 0040): the absorbed company
// is the one a merge DELETES, so its key is SET NULL (the applied proposal survives as history, named by
// `absorbedDisplayName`); the survivor is the one that must keep existing, so a proposal whose survivor is
// deleted is meaningless and CASCADEs. One OPEN proposal per absorbed company, enforced by the partial unique index.
export const companyAbsorptionProposal = pgTable(
  "company_absorption_proposal",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    absorbedCompanyKey: text("absorbed_company_key").references(() => company.companyKey, { onDelete: "set null" }),
    // Snapshot at proposal time: what the owner reads once the absorbed row (and so its key) is gone.
    absorbedDisplayName: text("absorbed_display_name").notNull(),
    survivorCompanyKey: text("survivor_company_key")
      .notNull()
      .references(() => company.companyKey, { onDelete: "cascade" }),
    proposedByBdId: uuid("proposed_by_bd_id")
      .notNull()
      .references(() => bd.id),
    note: text("note"),
    status: text("status").notNull().default("open"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedByBdId: uuid("resolved_by_bd_id").references(() => bd.id),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => ({
    oneOpenPerAbsorbed: uniqueIndex("company_absorption_proposal_open_absorbed_idx")
      .on(t.absorbedCompanyKey)
      .where(sql`${t.status} = 'open'`),
    bySurvivor: index("company_absorption_proposal_survivor_idx").on(t.survivorCompanyKey),
  }),
);

export type CompanyAbsorptionProposal = typeof companyAbsorptionProposal.$inferSelect;

// One job posting seen on a target company's public job board. Rows persist
// across sync runs — a posting that disappears is marked closed rather than
// deleted, so "postings closed over time" stays queryable.
export const jobPosting = pgTable(
  "job_posting",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyKey: text("company_key")
      .notNull()
      .references(() => targetCompany.companyKey, { onDelete: "cascade" }),
    // The ATS's own id for this posting; used with companyKey for dedup.
    externalId: text("external_id").notNull(),
    title: text("title").notNull(),
    location: text("location").notNull(),
    url: text("url").notNull(),
    department: text("department"),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    // Computed from `title` via classifyPosition (see
    // src/lib/hiring/classify.ts).
    isIt: boolean("is_it").notNull(),
    // Coarse geography bucket ("latam" | "us" | "other") classified from
    // `location` via src/lib/hiring/markets.ts#classifyMarket, computed at
    // sync time (see src/lib/hiring/sync.ts) and backfilled for older rows
    // via scripts/backfill-posting-markets.ts. Nullable only so a freshly
    // added column doesn't require a same-transaction backfill; a null
    // value is functionally "other" (unclassified) until backfilled.
    market: text("market"),
    // Florida sub-filter within the "us" market. The NAME is historical: this
    // began as a Miami-metro cut, but that matched too few postings, so
    // src/lib/hiring/markets.ts#isMiamiArea now matches ALL of Florida
    // (Orlando, Tampa, Jacksonville, ... and the bare "FL" token). The column
    // and its callers (e.g. the `miamiOnly` param) keep the old name on
    // purpose so the persisted data and call sites stay stable; the label
    // shown to users says Florida. markets.ts is authoritative for what
    // counts — do not infer the geography from this column's name. Computed
    // at sync time (see src/lib/hiring/sync.ts) alongside `market`, and
    // backfilled for older rows via scripts/backfill-posting-miami.ts. Not
    // nullable — unlike `market`, false is already the correct "unknown/not
    // Florida" default, so newly added rows don't need a NULL sentinel.
    isMiami: boolean("is_miami").notNull().default(false),
    // Whether this posting is in an offshore delivery hub (India,
    // Philippines, Vietnam, Sri Lanka, Bangladesh, Pakistan — see
    // src/lib/hiring/markets.ts#isOffshoreHub) that competes with LATAM
    // nearshore. Independent of `market`: an offshore-hub posting is
    // usually `market = "other"`, but this is its own dimension rather than
    // a fourth market bucket, since it's a deprioritizing signal on the
    // *company*, not a geography the business sells into. Computed at sync
    // time (see src/lib/hiring/sync.ts) and backfilled for older rows via
    // scripts/backfill-posting-offshore.ts. Not nullable, same rationale as
    // `isMiami` above: false is already the correct default for new rows.
    isOffshoreHub: boolean("is_offshore_hub").notNull().default(false),
    firstSeen: timestamp("first_seen", { withTimezone: true }).notNull().defaultNow(),
    lastSeen: timestamp("last_seen", { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    // Full job description as PLAIN TEXT (not HTML), normalized by
    // src/lib/hiring/postingDescription.ts. Nullable because it arrives on
    // each ATS's next sync, and some ATSs never provide one.
    description: text("description"),
  },
  (t) => ({
    companyExternalUnique: unique("job_posting_company_external_unique").on(
      t.companyKey,
      t.externalId,
    ),
    byCompanyClosed: index("job_posting_company_closed_idx").on(
      t.companyKey,
      t.closedAt,
    ),
    byIsItClosed: index("job_posting_is_it_closed_idx").on(
      t.isIt,
      t.closedAt,
    ),
    byMarketClosed: index("job_posting_market_closed_idx").on(
      t.market,
      t.closedAt,
    ),
    // Serves the /hiring, /outreach and /whats-new "Miami area only"
    // sub-filter (market="us" AND is_miami=true AND closed_at IS NULL)
    // without a redundant scan of job_posting_market_closed_idx above —
    // that one stays for plain market filtering (no is_miami predicate).
    byMarketMiamiClosed: index("job_posting_market_miami_closed_idx").on(
      t.market,
      t.isMiami,
      t.closedAt,
    ),
    // No dedicated index for `is_offshore_hub`, deliberately: the only query
    // that filters on it is the "hide offshore-heavy companies" opt-in (see
    // resolveHiringCompanies in src/lib/hiring/queries.ts), which compares
    // two correlated scalar counts — `count(...WHERE is_offshore_hub = true)`
    // vs. `count(...WHERE market = 'latam')`, each `WHERE company_key = ...
    // AND is_it = true AND closed_at IS NULL` — rather than a plain presence
    // check. Both subqueries are already served well by
    // `job_posting_company_closed_idx` above (company_key, closed_at) — each
    // narrows to one company's open postings (a handful to a few dozen rows
    // even for a heavy offshore hirer) and then filters `is_offshore_hub` or
    // `market` as a cheap residual check over that small row set. Add a
    // composite (company_key, is_offshore_hub, closed_at) index only if
    // these subqueries show up as a real cost in practice.
  }),
);

export type JobPosting = typeof jobPosting.$inferSelect;
export type NewJobPosting = typeof jobPosting.$inferInsert;

// One sync attempt for one target company, for observability/debugging.
export const syncRun = pgTable("sync_run", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyKey: text("company_key")
    .notNull()
    .references(() => targetCompany.companyKey, { onDelete: "cascade" }),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  status: text("status").notNull(), // 'ok' | 'error'
  fetched: integer("fetched").notNull().default(0),
  created: integer("created").notNull().default(0),
  closed: integer("closed").notNull().default(0),
  error: text("error"),
});

export type SyncRun = typeof syncRun.$inferSelect;
export type NewSyncRun = typeof syncRun.$inferInsert;

// One LinkedIn message thread, private to exactly one BD (imported from
// their messages.csv export — see src/lib/messagesCsv.ts). `peerProfileKey`
// is the other party's normalized profile key when the thread is 1:1 with
// someone the BD messaged directly; it's null for group threads and for
// InMail/company senders with no resolvable profile URL, since those can't
// be attributed to a single contact. Counts/timestamps are recomputed in
// bulk after each import rather than incrementally (see
// src/lib/queries.ts#recomputeMessageSignals).
export const conversation = pgTable(
  "conversation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bdId: uuid("bd_id")
      .notNull()
      .references(() => bd.id, { onDelete: "cascade" }),
    // LinkedIn's own "CONVERSATION ID" from the export.
    externalId: text("external_id").notNull(),
    title: text("title"),
    peerProfileKey: text("peer_profile_key"),
    messageCount: integer("message_count").notNull().default(0),
    sentCount: integer("sent_count").notNull().default(0),
    receivedCount: integer("received_count").notNull().default(0),
    firstMessageAt: timestamp("first_message_at", { withTimezone: true }),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // one row per (owner, LinkedIn conversation) — re-imports upsert
    bdExternalUnique: unique("conversation_bd_external_unique").on(
      t.bdId,
      t.externalId,
    ),
    byBdPeer: index("conversation_bd_peer_idx").on(t.bdId, t.peerProfileKey),
    byBdLastMessage: index("conversation_bd_last_message_idx").on(
      t.bdId,
      t.lastMessageAt,
    ),
  }),
);

export type Conversation = typeof conversation.$inferSelect;
export type NewConversation = typeof conversation.$inferInsert;

// One message within a conversation, private to exactly one BD. Message
// content is sensitive — every read path MUST scope by bdId (see
// src/lib/queries.ts). `contentHash` (sha256 of conversationId + sentAt +
// sender + content, see src/lib/messagesCsv.ts) makes re-importing the same
// export idempotent via `ON CONFLICT DO NOTHING`.
export const message = pgTable(
  "message",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bdId: uuid("bd_id")
      .notNull()
      .references(() => bd.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversation.id, { onDelete: "cascade" }),
    // Null for InMail/company senders with no profile URL in the export.
    senderProfileKey: text("sender_profile_key"),
    senderName: text("sender_name"),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
    subject: text("subject"),
    content: text("content").notNull(),
    folder: text("folder"),
    // Drafts are stored (so re-imports stay idempotent and nothing is
    // silently dropped) but excluded from every count/aggregate — see
    // src/lib/messagesCsv.ts for the rationale.
    isDraft: boolean("is_draft").notNull().default(false),
    contentHash: text("content_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    bdContentHashUnique: unique("message_bd_content_hash_unique").on(
      t.bdId,
      t.contentHash,
    ),
    byBdConversationSent: index("message_bd_conversation_sent_idx").on(
      t.bdId,
      t.conversationId,
      t.sentAt,
    ),
  }),
);

export type Message = typeof message.$inferSelect;
export type NewMessage = typeof message.$inferInsert;

// A candidate ATS job board discovered for a company key seen in some BD's
// contact base but not yet a `target_company` — see src/lib/hiring/discovery.ts.
// Shared across BDs (public company-board data, no BD ownership), same
// rationale as `targetCompany`. `contactCount` is a snapshot aggregate
// (across ALL BDs) taken when the candidate was discovered/last updated —
// it is NOT the viewing BD's own contact count and must never be presented
// as such (see getPendingCandidates in src/lib/hiring/discoveryQueries.ts).
export const boardCandidate = pgTable(
  "board_candidate",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Normalized company key (see
    // src/lib/companyCategories.ts#normalizeCompanyKey) this candidate was
    // discovered for. Deliberately NOT a foreign key to target_company: a
    // candidate exists precisely because the company key is *not yet* a
    // target company.
    companyKey: text("company_key").notNull(),
    displayName: text("display_name").notNull(),
    // Applicant tracking system this candidate board was found on. See
    // src/lib/hiring/discovery.ts for the probes registered per value.
    ats: text("ats").notNull(),
    slug: text("slug").notNull(),
    // 'pending' | 'approved' | 'rejected' | 'auto_approved' — see
    // src/lib/hiring/discovery.ts for the auto-approve rule.
    status: text("status").notNull().default("pending"),
    jobCount: integer("job_count").notNull().default(0),
    // Up to 3 sample posting titles captured as evidence for human review.
    sampleTitles: jsonb("sample_titles").notNull().default([]),
    // Whatever else was captured during the probe (locations seen, first
    // job URLs) — see src/lib/hiring/discovery.ts for the exact shape.
    evidence: jsonb("evidence").notNull().default({}),
    // Aggregate across ALL BDs — see table comment above.
    contactCount: integer("contact_count").notNull().default(0),
    discoveredAt: timestamp("discovered_at", { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    // The bd's email, or "system:auto_approve" for the auto-approve rule.
    // Not a foreign key: kept as a plain denormalized string so a bd row
    // being renamed/removed later doesn't retroactively rewrite history.
    decidedBy: text("decided_by"),
  },
  (t) => ({
    atsSlugUnique: unique("board_candidate_ats_slug_unique").on(t.ats, t.slug),
    byStatus: index("board_candidate_status_idx").on(t.status),
  }),
);

export type BoardCandidate = typeof boardCandidate.$inferSelect;
export type NewBoardCandidate = typeof boardCandidate.$inferInsert;

// One discovery run attempt, for observability — mirrors `syncRun` but at
// the run level (one row per whole run, not per company) since a discovery
// run probes many companies that aren't target companies yet and so have no
// natural per-company row to attach a per-company outcome to. A silent
// failure (e.g. the run crashing before probing anything) is visible here
// via `status`/`error` rather than just... not showing up.
export const discoveryRun = pgTable("discovery_run", {
  id: uuid("id").primaryKey().defaultRandom(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  companiesProbed: integer("companies_probed").notNull().default(0),
  hits: integer("hits").notNull().default(0),
  status: text("status").notNull(), // 'ok' | 'error'
  error: text("error"),
});

export type DiscoveryRun = typeof discoveryRun.$inferSelect;
export type NewDiscoveryRun = typeof discoveryRun.$inferInsert;

// Tracks which normalized company keys have already been probed for a
// board, and when — so a discovery run moves forward through the candidate
// universe instead of re-guessing the same slugs every run. A dedicated
// table (rather than a `probed_at`/`probe_attempts` pair bolted onto
// `board_candidate`) because a probe attempt and a board candidate are
// different things with different cardinality: a company can be probed
// exactly once per run regardless of how many (ats, slug) combinations were
// tried, and a *miss* (the common case — see src/lib/hiring/discovery.ts)
// has no natural board_candidate row to attach "we tried and found
// nothing" to without inventing a fake ats/slug pair that would collide
// with the real `(ats, slug)` unique constraint used for actual hits.
export const companyProbe = pgTable("company_probe", {
  companyKey: text("company_key").primaryKey(),
  lastProbedAt: timestamp("last_probed_at", { withTimezone: true }).notNull().defaultNow(),
  attempts: integer("attempts").notNull().default(1),
  // Whether the most recent probe found at least one board_candidate.
  hit: boolean("hit").notNull().default(false),
});

export type CompanyProbe = typeof companyProbe.$inferSelect;
export type NewCompanyProbe = typeof companyProbe.$inferInsert;

// Cached MX-lookup result for one email domain (see
// src/lib/emailDomain.ts#lookupDomain). Rows hold PUBLIC DNS facts about a
// domain (does it receive mail, and via which provider) — not contact data,
// and a domain's MX configuration is not owned by any one BD, so this is
// shared across BDs like `companyCategory`/`targetCompany` above (no bd_id).
// Refreshed on a ~30 day TTL by the caller (see
// src/lib/emailSuggestion.ts) rather than on every read, since MX records
// change rarely and a fresh DNS lookup has real latency.
export const emailDomainCheck = pgTable("email_domain_check", {
  domain: text("domain").primaryKey(),
  hasMx: boolean("has_mx").notNull(),
  // MailProvider from src/lib/emailDomain.ts, stored as plain text (no DB
  // enum) so adding a new provider matcher never needs a migration.
  provider: text("provider").notNull(),
  mxHosts: jsonb("mx_hosts").notNull().default([]),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
});

export type EmailDomainCheck = typeof emailDomainCheck.$inferSelect;
export type NewEmailDomainCheck = typeof emailDomainCheck.$inferInsert;

// One import batch/event that leads are sourced from (e.g. a conference
// attendee list). `lead.sourceKey` references this so the same event can be
// re-imported idempotently and multiple events can coexist without their
// attendee ids colliding. See src/lib/leads/csv.ts for the import/merge
// logic across the several source files that describe one event.
export const leadSource = pgTable("lead_source", {
  key: text("key").primaryKey(),
  displayName: text("display_name").notNull(),
  importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
});

export type LeadSource = typeof leadSource.$inferSelect;
export type NewLeadSource = typeof leadSource.$inferInsert;

// A lead sourced from an external list (e.g. conference attendees).
// Deliberately NOT scoped to one BD like `contact` is — explicit product
// decision: every signed-in BD sees every lead, shared across the team,
// with `ownerBdId` naming who is responsible for following up (distinct
// from `updatedByBdId`, who last edited the row). See
// src/lib/leads/csv.ts for the import/merge logic and
// src/lib/leads/queries.ts for filtering, pagination and edits.
export const lead = pgTable(
  "lead",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceKey: text("source_key")
      .notNull()
      .references(() => leadSource.key, { onDelete: "cascade" }),
    // The source's own row id (`attendee_id` in the fi-arg-2026 export),
    // used with sourceKey for idempotent re-import — see the unique
    // constraint below.
    attendeeId: text("attendee_id").notNull(),
    firstName: text("first_name"),
    lastName: text("last_name"),
    jobTitle: text("job_title"),
    seniority: text("seniority"),
    companyRaw: text("company_raw"),
    // Cleaned-up company name from the richer source files (`company_display`
    // in fi-arg-2026-decisores-*.csv); falls back to companyRaw when no
    // source row provides it.
    companyDisplay: text("company_display"),
    // Normalized grouping key for the same employer across name variants
    // (`company_group` in the source files) — independent of companyKey
    // below, which this app computes itself the same way contact.company_key
    // is computed.
    companyGroup: text("company_group"),
    // Computed via src/lib/companyCategories.ts#normalizeCompanyKey from
    // companyDisplay (or companyRaw) at import time, for consistent
    // filtering. NOT a foreign key into target_company — leads are a
    // separate universe from the hiring-signals company graph.
    companyKey: text("company_key"),
    industryRaw: text("industry_raw"),
    industryGroup: text("industry_group"),
    city: text("city"),
    region: text("region"),
    country: text("country"),
    attendeeType: text("attendee_type"),
    email: text("email"),
    // 'verified' | 'probable' | 'none' — see src/lib/leads/types.ts.
    emailStatus: text("email_status").notNull().default("none"),
    // 0-100 confidence score from the richest source that supplied this
    // email (the hunter file's `score` column); null when not available.
    emailConfidence: integer("email_confidence"),
    // Which source file produced the current email (e.g.
    // "fi-arg-2026-mails-hunter", "correos_final"), for traceability — free
    // text rather than a DB enum, so a new source file never needs a
    // migration.
    emailSource: text("email_source"),
    ownerBdId: uuid("owner_bd_id").references(() => bd.id, {
      onDelete: "set null",
    }),
    // 'new' | 'contacted' | 'replied' | 'meeting' | 'discarded' — see
    // src/lib/leads/types.ts.
    status: text("status").notNull().default("new"),
    notes: text("notes"),
    updatedByBdId: uuid("updated_by_bd_id").references(() => bd.id, {
      onDelete: "set null",
    }),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Bumped on every (re-)import pass that touches this row, so "still in
    // the latest export vs. stale" is inspectable without deleting rows.
    lastImportedAt: timestamp("last_imported_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    // one row per (event, attendee) — re-imports upsert instead of duplicating
    sourceAttendeeUnique: unique("lead_source_attendee_unique").on(
      t.sourceKey,
      t.attendeeId,
    ),
    byOwner: index("lead_owner_idx").on(t.ownerBdId),
    byStatus: index("lead_status_idx").on(t.status),
    byCompanyGroup: index("lead_company_group_idx").on(t.companyGroup),
    byIndustryGroup: index("lead_industry_group_idx").on(t.industryGroup),
    byEmailStatus: index("lead_email_status_idx").on(t.emailStatus),
    bySeniority: index("lead_seniority_idx").on(t.seniority),
  }),
);

export type Lead = typeof lead.$inferSelect;
export type NewLead = typeof lead.$inferInsert;

// ---------------------------------------------------------------------------
// Unified Contact model (design.md D1-D8, `openspec/changes/crm-hubspot-ux`).
// `person` is the UI-facing "Contact": one row per real person, additive
// alongside the legacy `contact`/`lead` tables (never mutated in place — see
// design D1, "Additive rollback"). Filled by the identity matcher
// (src/lib/identity/matcher.ts) through the dry-run-gated migration in
// scripts/unify-contacts.ts. `contact`/`lead` stay read-only once this ships.
// ---------------------------------------------------------------------------

export const person = pgTable(
  "person",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Normalized LinkedIn profile key (src/lib/csv.ts#normalizeProfileKey).
    // Null for leads with no LinkedIn profile (contact-identity spec).
    profileKey: text("profile_key"),
    firstName: text("first_name"),
    lastName: text("last_name"),
    email: text("email"),
    // Lowercased/trimmed `email`, for exact-match lookups independent of
    // casing (src/lib/identity/matcher.ts).
    emailNormalized: text("email_normalized"),
    // Landline/office number, HubSpot-style ("Teléfono" on the record page).
    // Free-text display value (src/lib/phone.ts formats/validates it); the
    // digits-only search path uses the `person_phone_digits_idx` expression
    // index below rather than a stored normalized column, so an edit here
    // can never drift out of sync with a duplicate digits column.
    phone: text("phone"),
    // Mobile number ("Móvil" on the record page). Same free-text/expression-
    // index treatment as `phone`.
    mobilePhone: text("mobile_phone"),
    // 'verified' | 'probable' | 'none' — same vocabulary as contact/lead.
    emailStatus: text("email_status").notNull().default("none"),
    emailConfidence: integer("email_confidence"),
    emailSource: text("email_source"),
    company: text("company"),
    companyKey: text("company_key"),
    companyCategory: text("company_category"),
    jobTitle: text("job_title"),
    roleGroup: text("role_group"),
    // Migration 0034: the buying role a sales sheet assigns to this person
    // ('BUYER-CHAMPION' | 'INFLUENCER' today). Free text in the DB,
    // validated at the write boundary (src/lib/contacts/contactType.ts) —
    // same convention as relationship_stage/account_type; no CHECK.
    contactType: text("contact_type"),
    seniority: text("seniority"),
    industry: text("industry"),
    city: text("city"),
    region: text("region"),
    country: text("country"),
    // Migration 0063: the language a BD said this person wants to be written to ('es' | 'en'). NULL = "Automático": the draft
    // language is decided by the audience chain. Free text in the DB, validated at the write boundary (languageChoice.ts); no CHECK.
    preferredLanguage: text("preferred_language"),
    ownerBdId: uuid("owner_bd_id").references(() => bd.id, {
      onDelete: "set null",
    }),
    // 'new' | 'contacted' | 'replied' | 'meeting' | 'discarded' — a CACHE
    // recomputed by deriveStatus() (design D4), never edited directly.
    status: text("status").notNull().default("new"),
    // The activity row (or a synthetic connection marker) that produced the
    // current `status`, for the record page's "why" hint. No DB FK, since
    // deriveStatus() can point at either kind of event.
    statusActivityId: uuid("status_activity_id"),
    // Free-text provenance ("linkedin_import" | "lead_import" | "csv" | …).
    // Deliberately not an FK — same "don't rewrite history" rationale as
    // board_candidate.decidedBy above.
    sourceKey: text("source_key"),
    // Set when this row lost a merge (design D6); such rows are hidden from
    // every read. No DB FK (would self-reference at create time) — enforced
    // by mergeContacts()/unmergeContact() (Phase 6).
    mergedIntoId: uuid("merged_into_id"),
    // The migration_run that created this row via the collapse/fold-leads
    // migration; null for rows created after the migration.
    migrationRunId: uuid("migration_run_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedByBdId: uuid("updated_by_bd_id").references(() => bd.id, {
      onDelete: "set null",
    }),
  },
  (t) => ({
    profileKeyUnique: unique("person_profile_key_unique").on(t.profileKey),
    byOwner: index("person_owner_idx").on(t.ownerBdId),
    byStatus: index("person_status_idx").on(t.status),
    byCompanyKey: index("person_company_key_idx").on(t.companyKey),
    byEmailNormalized: index("person_email_normalized_idx").on(
      t.emailNormalized,
    ),
    // Serves the matcher's name+company review lookup (contact-identity
    // spec, "Name+company match never auto-merges").
    byNameCompany: index("person_name_company_idx").on(
      t.lastName,
      t.firstName,
      t.companyKey,
    ),
    byMergedInto: index("person_merged_into_idx").on(t.mergedIntoId),
    // Serve the `/contacts` list's industryGroup/seniority/emailStatus
    // filters (task 13.3 parity gaps) — same indexed-filter treatment as
    // the legacy `lead` table's lead_industry_group_idx/lead_seniority_idx/
    // lead_email_status_idx.
    byIndustry: index("person_industry_idx").on(t.industry),
    bySeniority: index("person_seniority_idx").on(t.seniority),
    byEmailStatus: index("person_email_status_idx").on(t.emailStatus),
    // Digits-only expression indexes (migration 0016) back the phone search
    // path: `regexp_replace(phone, '\D', '', 'g')` is IMMUTABLE, so Postgres
    // can index it directly — chosen over a stored `phone_digits` column so
    // an edit to `phone`/`mobile_phone` can never drift out of sync with a
    // duplicate normalized column (src/lib/phone.ts owns the same digits
    // rule for the JS side, used for display/`tel:` hrefs, not search).
    byPhoneDigits: index("person_phone_digits_idx").on(
      sql`(regexp_replace(${t.phone}, '\\D', '', 'g'))`,
    ),
    byMobilePhoneDigits: index("person_mobile_phone_digits_idx").on(
      sql`(regexp_replace(${t.mobilePhone}, '\\D', '', 'g'))`,
    ),
    // Suffix indexes (migration 0051): phone search compares the last 8 digits by equality, which the full-digits
    // indexes above cannot serve (a btree only helps a prefix or the whole value). See src/lib/search/phoneQuery.ts.
    byPhoneDigitsSuffix: index("person_phone_digits_suffix_idx").on(
      sql`(right(regexp_replace(${t.phone}, '\\D', '', 'g'), 8))`,
    ),
    byMobilePhoneDigitsSuffix: index("person_mobile_phone_digits_suffix_idx").on(
      sql`(right(regexp_replace(${t.mobilePhone}, '\\D', '', 'g'), 8))`,
    ),
  }),
);

export type Person = typeof person.$inferSelect;
export type NewPerson = typeof person.$inferInsert;

// Per-BD relationship facts for a person (design D2): "connected BDs", each
// with their own `connectedOn` date and message aggregates (moved here from
// the legacy per-BD `contact` row — see contact.message_count/etc. above).
export const personBdConnection = pgTable(
  "person_bd_connection",
  {
    personId: uuid("person_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    bdId: uuid("bd_id")
      .notNull()
      .references(() => bd.id, { onDelete: "cascade" }),
    connectedOn: text("connected_on"),
    // The legacy contact row this connection was folded from — for
    // migration-review traceability; person_id_map below is the
    // authoritative legacy-id -> person-id mapping.
    legacyContactId: uuid("legacy_contact_id"),
    messageCount: integer("message_count").notNull().default(0),
    sentCount: integer("sent_count").notNull().default(0),
    receivedCount: integer("received_count").notNull().default(0),
    firstMessageAt: timestamp("first_message_at", { withTimezone: true }),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
    initiatedByMe: boolean("initiated_by_me"),
    reciprocal: boolean("reciprocal").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.personId, t.bdId] }),
    byBd: index("person_bd_connection_bd_idx").on(t.bdId),
  }),
);

export type PersonBdConnection = typeof personBdConnection.$inferSelect;
export type NewPersonBdConnection = typeof personBdConnection.$inferInsert;

// Property-level change history, feeding the record page's "last updated by
// X" hint (contact-identity R7).
export const personPropertyHistory = pgTable(
  "person_property_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    personId: uuid("person_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    property: text("property").notNull(),
    oldValue: text("old_value"),
    newValue: text("new_value"),
    changedByBdId: uuid("changed_by_bd_id").references(() => bd.id, {
      onDelete: "set null",
    }),
    // 'edit' | 'merge' | 'unmerge' | 'import' | 'migration' | 'owner_backfill' |
    // 'company_cleanup' (scripts/clear-non-company-employers.ts cleared a
    // Freelance/Independiente employer) | 'signature_extract'
    // (scripts/extract-signature-phones.ts filled an empty phone from the
    // sender's own signature in inbound mail) | 'lusha_reveal' (a paid Lusha reveal
    // filled the value; the raw payload lives in lusha_reveal) | 'inbound_reply'
    // (an inbound reply from the exact stored address promoted emailStatus to
    // 'verified'; src/lib/gmail/inboundReplyVerification.ts). Free text: no code validates this set.
    // property 'ownerBdId' + source 'edit' marks a manual owner, sticky against
    // the automatic owner rule (src/lib/identity/ownerRule.ts).
    source: text("source").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    byPerson: index("person_property_history_person_idx").on(t.personId),
  }),
);

export type PersonPropertyHistory = typeof personPropertyHistory.$inferSelect;
export type NewPersonPropertyHistory =
  typeof personPropertyHistory.$inferInsert;

// Authoritative legacy-id -> person-id mapping (contact-identity spec:
// "every legacy id resolves"). Own-company rows map to a null personId, and
// the /leads, /contact redirects (design D8) answer those with a 404.
export const personIdMap = pgTable(
  "person_id_map",
  {
    // 'contact' | 'lead'
    legacyTable: text("legacy_table").notNull(),
    legacyId: uuid("legacy_id").notNull(),
    personId: uuid("person_id").references(() => person.id, {
      onDelete: "cascade",
    }),
    // 'profile_key' | 'verified_email' | 'review' | 'new' | 'skipped_own_company'
    method: text("method").notNull(),
    migrationRunId: uuid("migration_run_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.legacyTable, t.legacyId] }),
    byPerson: index("person_id_map_person_idx").on(t.personId),
  }),
);

export type PersonIdMap = typeof personIdMap.$inferSelect;
export type NewPersonIdMap = typeof personIdMap.$inferInsert;

// Merge/unmerge trail (design D6): the data half of the audit story. Holds
// the full pre-merge snapshot (both rows, losing values, re-pointed ids per
// table) that unmergeContact() (Phase 6) replays in reverse. Distinct from
// audit_log below, which is the accountability half ("who did what, when").
export const mergeEvent = pgTable(
  "merge_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    survivorId: uuid("survivor_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    mergedId: uuid("merged_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    reason: text("reason").notNull(),
    // Null = migration-driven merge (no human actor).
    actorBdId: uuid("actor_bd_id").references(() => bd.id, {
      onDelete: "set null",
    }),
    snapshot: jsonb("snapshot").notNull().default({}),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
    undoneBy: uuid("undone_by").references(() => bd.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    bySurvivor: index("merge_event_survivor_idx").on(t.survivorId),
    byMerged: index("merge_event_merged_idx").on(t.mergedId),
  }),
);

export type MergeEvent = typeof mergeEvent.$inferSelect;
export type NewMergeEvent = typeof mergeEvent.$inferInsert;

// Possible-duplicate review queue (contact-identity spec: name+company match
// never auto-merges). A `not_duplicate` pair is never proposed again.
export const duplicateCandidate = pgTable(
  "duplicate_candidate",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    personAId: uuid("person_a_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    personBId: uuid("person_b_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    reason: text("reason").notNull().default("name_company"),
    matchKey: text("match_key").notNull(),
    // 'open' | 'merged' | 'not_duplicate'
    status: text("status").notNull().default("open"),
    decidedByBdId: uuid("decided_by_bd_id").references(() => bd.id, {
      onDelete: "set null",
    }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // person_a_id < person_b_id is enforced at the application level
    // (src/lib/identity/matcher.ts) — Drizzle has no composite CHECK helper.
    pairUnique: unique("duplicate_candidate_pair_unique").on(
      t.personAId,
      t.personBId,
    ),
    byStatus: index("duplicate_candidate_status_idx").on(t.status),
  }),
);

export type DuplicateCandidate = typeof duplicateCandidate.$inferSelect;
export type NewDuplicateCandidate = typeof duplicateCandidate.$inferInsert;

// Accountability trail (design D6, admin-access-audit spec): who did what,
// and when, for every admin action — conversation views, merges, unmerges,
// not-a-duplicate decisions, migration approvals. Append-only, small rows;
// distinct from merge_event's large mutable snapshot above. A merge/unmerge
// writes one row here linked to its merge_event via metadata.mergeEventId.
export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorBdId: uuid("actor_bd_id")
      .notNull()
      .references(() => bd.id, { onDelete: "cascade" }),
    // 'view_conversation' | 'merge' | 'unmerge' | 'not_duplicate' |
    // 'migration_approve' | 'migration_execute' | 'bd_password_reset' |
    // 'bulk_merge_duplicates_run' | 'bulk_merge_duplicates_revert' |
    // 'bd_signature_update' (a BD saved/cleared their own email signature) |
    // 'bd_create' (scripts/create-bd.ts added a BD to the roster)
    // 'bd_deleted' (scripts/delete-unused-bd.ts retired a bd account nothing
    // referenced, Auth user first; target_bd_id would be nulled by that very
    // delete, so the id, email, name and the nulled references are in metadata) |
    // 'bd_access_revoked' (scripts/revoke-bd-access.ts blocked a departing BD's
    // sign-in by banning their Supabase Auth user; the bd row and every row
    // referencing it are left untouched ON PURPOSE — deleting the bd row does
    // NOT block anyone, production re-provisions it on first visit. metadata
    // carries the auth user id and the banned_until read back from auth.users
    // as proof. Reversible with ban_duration 'none') |
    // 'bd_mailbox_disconnected' (scripts/disconnect-bd-mailbox.ts revoked a
    // departing BD's Gmail grant AT GOOGLE and cleared the stored refresh
    // token — which /account/email's own "Desconectar" does NOT do, it only
    // flips status. metadata.googleGrantRevoked says whether Google confirmed
    // it; false means the token could not be decrypted and the grant must be
    // removed by hand from the mailbox owner's Google account) |
    // 'bd_ownership_released' (scripts/release-bd-ownership.ts set a departing
    // BD's person.owner_bd_id and company.owner_bd_id to NULL so their book of
    // business has NO owner instead of one who cannot sign in. Every released
    // person also gets a person_property_history row (property 'ownerBdId',
    // source 'edit'): without that marker the 03:00 owner recompute hands them
    // straight back, since the departing BD is the BD who worked them last.
    // Tasks, the legacy contact/lead tables, the follow-up queue and all
    // history stay pointing at the BD on purpose — see the script header for
    // the reason per column. Reversible: old_value holds each previous owner) |
    // 'bd_open_tasks_reassigned' (scripts/reassign-bd-open-tasks.ts handed a
    // departing BD's OPEN tasks to another BD. Only status 'open' moves: on a
    // finished task the assignee is the record of WHO DID THE WORK, so done
    // and cancelled rows still point at the departing BD on purpose. Tasks are
    // handed over rather than released because the product never produces a
    // null assignee (a blank means "assign it to me") and /tasks has no
    // unassigned filter. Each moved task also gets the same 'task_updated'
    // activity row the Editar tarea dialog writes, naming the actor) |
    // 'backfill_owner_last_worked' (scripts/backfill-owner-last-worked.ts
    // recomputed person owners under the last-worked rule; also run nightly by
    // /api/owners/recompute, told apart by metadata.trigger 'cron' | 'manual')
    // (the last two: scripts/merge-duplicates.ts's owner-run summary rows)
    // 'duplicates_rescan' (/api/duplicates/rescan cron or the admin "Re-escanear"
    // created duplicate_candidate rows for existing name+company collisions;
    // metadata.trigger 'cron' | 'manual', metadata.createdIds lists the inserted rows)
    // 'import_contactos_comerciales_2026_10' (scripts/import-contactos-comerciales-2026-10.ts
    // created contacts and filled empty phones from the CEO's PDF)
    // 'revert_contactos_comerciales_2026_10' (scripts/revert-contactos-comerciales-2026-10.ts
    // deleted the untouched created contacts and cleared the filled phones)
    // 'auto_prospecting_signals' (scripts/auto-prospecting.ts wrote hiring signals; metadata.signalIds is the revert list)
    // 'auto_prospecting_run' (the daily /api/prospecting/run: counts, stoppedEarly, leftForNextRun; the drafts are listed by prospect_draft)
    // 'gmail_rebackfill' (scripts/rebackfill-gmail-account.ts reset one
    // account's history_id so the cron re-fetches up to two years of mail)
    // 'merge_companies' (scripts/merge-companies.ts folded confirmed duplicate
    // company records into one survivor; metadata lists what moved per table)
    // 'clear_non_company_employers' (scripts/clear-non-company-employers.ts
    // removed Freelance/Independiente as employers and deleted those company
    // records)
    // 'extract_signature_phones' (scripts/extract-signature-phones.ts filled
    // empty phones from the sender's own signature in inbound mail; history
    // rows carry source 'signature_extract')
    // 'backfill_fi_arg_fields' (scripts/backfill-fi-arg-fields.ts filled the
    // empty company, city, country and seniority of fi-arg-2026 persons from
    // their own `lead` rows; history rows carry source 'import')
    // 'bulk_client_status_change' (the /companies bulk "Estado de cliente" action;
    // one row per run, metadata carries count, mode and the capped company keys)
    // 'assign_won_company_owners' (scripts/assign-won-company-owners.ts gave
    // ownerless won companies an owner; company history rows carry source
    // 'import')
    // 'delete_nameless_imported_contacts' (scripts/delete-nameless-imported-contacts.ts
    // deleted the untouched contacts of the commercial-contacts import that
    // have neither first nor last name; metadata holds the deleted rows)
    // 'seed_outreach_sequence' (scripts/seed-outreach-sequence.ts created the
    // owner's first Sequence and added its hand-picked members in state
    // 'drafted'; metadata lists the sequence id, added person ids and the
    // rejected ones with their reasons. Never written on a no-op run)
    // 'sequence_member_approve' | 'sequence_member_cancel' | 'sequence_member_discard' |
    // 'sequence_member_readmit' | 'sequence_member_regenerate' |
    // 'sequence_member_regenerate_subject' (the approval-side
    // actions on a Sequence member; person_id is the member's Contact, metadata
    // carries memberId, sequenceId and the step)
    // 'view_sequence' (an admin opened another BD's Sequence and its draft bodies;
    // target_bd_id is the owner, metadata carries sequenceId; see
    // src/lib/sequences/readAudit.ts. Listed by /admin/audit-log alongside
    // view_conversation — both are "an admin read another BD's private content")
    // 'apply_resolved_phones' (scripts/apply-resolved-phones.ts wrote the
    // numbers a human picked for the people whose signatures disagreed and
    // extract-signature-phones.ts therefore left alone; history rows carry
    // source 'signature_extract', the same provenance as the extractor)
    // 'bd_lusha_enable' | 'bd_lusha_disable' (an admin flipped a BD's Lusha switch on
    // /admin/lusha; target_bd_id is the BD, actor_bd_id the admin, metadata { enabled })
    // 'bd_lusha_cap_set' | 'bd_lusha_cap_cleared' (an admin set or cleared a BD's personal daily credit cap on /admin/lusha;
    // target_bd_id is the BD, actor_bd_id the admin, metadata { cap, previousCap }; null = no cap, 0 = blocked)
    // 'gmail_reminder_manual' (an admin pressed "Enviar recordatorio" on /admin/gmail: the next "connect your Gmail"
    // reminder went out now; target_bd_id is the BD, actor_bd_id the admin, metadata { reminderNumber, sentOn })
    // 'posting_market_backfill' (scripts/backfill-posting-markets.ts recomputed job_posting.market and
    // is_miami after a classifier change; metadata holds the counts and every previous value, the revert path)
    // 'prune_sellbird_wrong_level' (scripts/prune-sellbird-wrong-level.ts DELETED `sellbird`-sourced person rows
    // that were the wrong contact for the offer. A delete and not the CRM's own discard because
    // `verifiedLeaderAtSql` (src/lib/prospecting/producer.ts) does not filter on `person.status`, so a discarded
    // row still reads as a verified decision maker to the hiring producer. metadata.deletedRows holds each full
    // row as `to_jsonb(person)` — real column names and full-precision timestamps, so it re-inserts verbatim;
    // that object is the ONLY copy and the revert path. person_id is null: that FK is ON DELETE SET NULL)
    // 'suppress_calendar_notification' (scripts/suppress-calendar-notification.ts added a never-log rule for
    // calendar-notification@google.com on every syncing BD and deleted that fake contact; metadata holds the
    // person snapshot, the BD ids that got a rule and the cascaded row counts. email_message rows are kept)
    // 'load_industry_category_sample' (scripts/load-industry-category-sample.ts gave `company_category` rows, and the
    // person/contact company_category copies discovery actually reads, to a 150-company md5-ordered sample of the
    // unclassified companies whose LinkedIn industry maps cleanly to an eligible category. metadata.changes holds
    // {key, from, to} per row, the revert path; skips, copy counts and the industry mix are alongside)
    action: text("action").notNull(),
    personId: uuid("person_id").references(() => person.id, {
      onDelete: "set null",
    }),
    targetBdId: uuid("target_bd_id").references(() => bd.id, {
      onDelete: "set null",
    }),
    // e.g. { mergeEventId } linking merge/unmerge rows to merge_event above.
    metadata: jsonb("metadata").notNull().default({}),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    byActor: index("audit_log_actor_idx").on(t.actorBdId),
    byAction: index("audit_log_action_idx").on(t.action),
    byPerson: index("audit_log_person_idx").on(t.personId),
  }),
);

export type AuditLog = typeof auditLog.$inferSelect;
export type NewAuditLog = typeof auditLog.$inferInsert;

// One dry-run or execute attempt of the collapse/fold-leads migration
// (design "Migration plan", R10 production-data gate). Holds the report the
// owner reviews in /admin/migration before --execute is allowed to run.
export const migrationRun = pgTable(
  "migration_run",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // 'collapse' | 'fold_leads'
    kind: text("kind").notNull(),
    // 'dry_run' | 'execute'
    mode: text("mode").notNull(),
    // Hash of the input row set, so --execute refuses a stale dry run.
    inputHash: text("input_hash").notNull(),
    report: jsonb("report").notNull().default({}),
    approvedByBdId: uuid("approved_by_bd_id").references(() => bd.id, {
      onDelete: "set null",
    }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    executedAt: timestamp("executed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    byKind: index("migration_run_kind_idx").on(t.kind),
  }),
);

export type MigrationRun = typeof migrationRun.$inferSelect;
export type NewMigrationRun = typeof migrationRun.$inferInsert;

// BD-created saved views (design D7); system views are code constants in
// src/lib/contacts/views.ts and never stored here.
export const savedView = pgTable(
  "saved_view",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerBdId: uuid("owner_bd_id")
      .notNull()
      .references(() => bd.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    filters: jsonb("filters").notNull().default({}),
    columns: jsonb("columns").notNull().default([]),
    sort: jsonb("sort").notNull().default({}),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    byOwner: index("saved_view_owner_idx").on(t.ownerBdId),
  }),
);

export type SavedView = typeof savedView.$inferSelect;
export type NewSavedView = typeof savedView.$inferInsert;

// Company entity — team-shared CRM tracking. Keyed by the same companyKey
// as targetCompany (via normalizeCompanyKey), but separate table so ATS
// config/columns stay isolated.
export const company = pgTable(
  "company",
  {
    companyKey: text("company_key").primaryKey(),
    displayName: text("display_name").notNull(),
    // Free text, app-validated pipeline: 'prospect' | 'qualified' | 'proposal_sent' | 'won' | 'lost'.
    // Migration 0022 (default-pipeline-stage): defaults new rows to
    // 'prospect' — the HubSpot company importer (src/lib/hubspot/importQueries.ts)
    // inserts a company with only companyKey/displayName/domain set, so
    // without this column default every newly-imported company arrived
    // with a null stage (the same gap scripts/backfill-default-pipeline-stage.ts
    // backfills for existing rows). "Nueva empresa" already defaults to
    // 'prospect' explicitly (src/app/(app)/companies/new/page.tsx), so this
    // column default only changes behavior for insert paths that omit the
    // column, like the HubSpot importer.
    relationshipStage: text("relationship_stage").default("prospect"),
    // Revenue potential in undefined unit; nullable until estimated. Never
    // used for calculations in MVP — display-only for now.
    revenuePotential: integer("revenue_potential"),
    notes: text("notes"),
    // These are denormalized (not FKs) to preserve history if the BD is removed.
    createdByBdId: uuid("created_by_bd_id"),
    updatedByBdId: uuid("updated_by_bd_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    // Normalized domain (lowercase, no protocol/www./path), used by the
    // HubSpot import to match a HubSpot company to an existing one before
    // falling back to the normalized-name key. Nullable — most existing
    // companies have no domain on file yet. Partial unique index (below)
    // so multiple NULLs are allowed but two companies can't share a domain.
    domain: text("domain"),
    // Migration 0017 (company-fields): four HubSpot-style fields (Industria,
    // Responsable, Ciudad, País), editable through
    // src/lib/companies/propertyEdit.ts and filled by
    // scripts/backfill-hubspot-company-fields.ts. `ownerBdId` is a real FK
    // (unlike the denormalized createdByBdId/updatedByBdId above) since it
    // drives an owner-scoped list filter (like person.ownerBdId) rather than
    // just "who touched this row last" — `onDelete: "set null"` so removing
    // a BD never blocks, matching person.ownerBdId's convention.
    industry: text("industry"),
    ownerBdId: uuid("owner_bd_id").references(() => bd.id, {
      onDelete: "set null",
    }),
    city: text("city"),
    country: text("country"),
    // Migration 0018 (company-account-type): relationship TYPE — 'partner'
    // | 'client' | 'strategic_org' — deliberately a separate axis from
    // `relationshipStage` (a sales pipeline: Prospecto → ... → Ganada/
    // Perdida). A partner can sit at any pipeline stage, so conflating the
    // two would make both questions unanswerable. Sourced from the
    // Airtable account-tracking export's `Categoría` column via
    // scripts/backfill-company-account-type.ts. Nullable — most companies
    // have no tracked account type yet.
    accountType: text("account_type"),
    // Migration 0037 (company-client-status): 'active' | 'inactive' — the
    // BD's manual statement "this company is a client, and this is how it
    // stands today". Setting either value IS the statement that it is a
    // client; NULL means "not stated" / not a client, and is never
    // backfilled or derived from activity. Deliberately INDEPENDENT of
    // `accountType` (script-maintained, not editable by hand) and of
    // `relationshipStage` (pipeline; `won` is a historical fact that must not
    // be overwritten): none of the three is read or written on behalf of
    // another. Validated at the write boundary
    // (src/lib/companies/clientStatus.ts); no CHECK, same convention as
    // relationshipStage/accountType.
    clientStatus: text("client_status"),
    // Migration 0038 (company-linkedin-url): the company's LinkedIn page, in
    // the one stored form `linkedin.com/company/<slug>` (or `/school/<slug>`),
    // normalised and validated at the write boundary
    // (src/lib/companies/linkedinUrl.ts). Nullable, no CHECK, no index —
    // never backfilled or guessed from the domain.
    linkedinUrl: text("linkedin_url"),
  },
  (t) => ({
    domainIdx: uniqueIndex("company_domain_idx")
      .on(t.domain)
      .where(sql`${t.domain} is not null`),
    byOwner: index("company_owner_idx").on(t.ownerBdId),
    byIndustry: index("company_industry_idx").on(t.industry),
  }),
);

export type Company = typeof company.$inferSelect;
export type NewCompany = typeof company.$inferInsert;

// Property-level change history for `company` (migration 0017,
// company-fields change), mirroring `person_property_history` above —
// same "one current value with change history" shape (contact-identity R7),
// applied to the company record page's editable fields (industry, owner,
// city, country) via src/lib/companies/propertyEdit.ts /
// src/lib/companies/propertyEditDb.ts.
export const companyPropertyHistory = pgTable(
  "company_property_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyKey: text("company_key")
      .notNull()
      .references(() => company.companyKey, { onDelete: "cascade" }),
    property: text("property").notNull(),
    oldValue: text("old_value"),
    newValue: text("new_value"),
    changedByBdId: uuid("changed_by_bd_id").references(() => bd.id, {
      onDelete: "set null",
    }),
    // 'edit' | 'import' | 'merge' — mirrors person_property_history.source.
    // 'merge' is a field filled or promoted by scripts/merge-companies.ts.
    source: text("source").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    byCompany: index("company_property_history_company_idx").on(t.companyKey),
  }),
);

export type CompanyPropertyHistory = typeof companyPropertyHistory.$inferSelect;
export type NewCompanyPropertyHistory =
  typeof companyPropertyHistory.$inferInsert;

// Activity timeline for leads/companies/contacts. Exactly one of (leadId,
// companyKey, contactId) is set (enforced by CHECK constraint). contactOwnerBdId
// is denormalized (mirrors message.bdId pattern) so contact-activity reads
// stay privacy-scoped without a join.
export const activity = pgTable(
  "activity",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    leadId: uuid("lead_id").references(() => lead.id, { onDelete: "cascade" }),
    companyKey: text("company_key").references(() => company.companyKey, {
      onDelete: "cascade",
    }),
    contactId: uuid("contact_id"),
    // Denormalized from contact.bd_id for privacy scoping without a join.
    // Null if activity is company/lead-scoped.
    contactOwnerBdId: uuid("contact_owner_bd_id"),
    // Unified-Contact subject FK (design D1). Once the migration re-points
    // rows via person_id_map, this replaces contactId as the primary
    // subject FK for Contact-scoped activity; contactId stays for legacy
    // read paths until the collapse migration executes.
    personId: uuid("person_id").references(() => person.id, {
      onDelete: "cascade",
    }),
    // Who performed/logged this activity (design "activity has no author
    // column today. Derivation and attribution need one."). Null for
    // system-derived rows (e.g. migration-written status_backfill).
    actorBdId: uuid("actor_bd_id").references(() => bd.id, {
      onDelete: "set null",
    }),
    // Free text: 'note' | 'email_sent' | 'hunter_lookup' | 'status_change' | 'call' |
    // 'call_attempt' (a tel: click; never moves status or ownership) | 'lusha_reveal' (a paid Lusha
    // reveal; status-neutral, no-progress, like call_attempt) | etc.
    type: text("type").notNull(),
    // Metadata keyed by type: { gmailMessageId, gmailThreadId } for email_sent,
    // { hunterScore, hunterVerified } for hunter_lookup, etc.
    metadata: jsonb("metadata").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    // Soft-delete marker (contact-note-delete). Only a Contact `note` is ever deleted. The row and its `metadata` (the text)
    // stay, so a deletion is recoverable and the who/when survive; every reader decides what a marked row does.
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedByBdId: uuid("deleted_by_bd_id").references(() => bd.id, { onDelete: "set null" }),
  },
  (t) => ({
    // Exactly one subject FK is set — checked at application level, not DB constraint,
    // since Drizzle doesn't expose PostgreSQL CHECK syntax for composite conditions.
    byLead: index("activity_lead_idx").on(t.leadId),
    byCompany: index("activity_company_idx").on(t.companyKey),
    byContact: index("activity_contact_idx").on(t.contactId),
    byPerson: index("activity_person_idx").on(t.personId),
    byType: index("activity_type_idx").on(t.type),
    byCreated: index("activity_created_idx").on(t.createdAt),
  }),
);

export type Activity = typeof activity.$inferSelect;
export type NewActivity = typeof activity.$inferInsert;

// Task list for leads/companies/contacts. Same subject-FK pattern as activity.
export const task = pgTable(
  "task",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyKey: text("company_key").references(() => company.companyKey, {
      onDelete: "cascade",
    }),
    // Unified-Contact subject FK (design D1) — see activity.personId comment.
    personId: uuid("person_id").references(() => person.id, {
      onDelete: "cascade",
    }),
    // Who created this task, distinct from assignedToBdId ("who owns it").
    actorBdId: uuid("actor_bd_id").references(() => bd.id, {
      onDelete: "set null",
    }),
    assignedToBdId: uuid("assigned_to_bd_id").references(() => bd.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    description: text("description"),
    // 'open' | 'done' | 'cancelled'
    status: text("status").notNull().default("open"),
    dueAt: timestamp("due_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    byCompany: index("task_company_idx").on(t.companyKey),
    byPerson: index("task_person_idx").on(t.personId),
    byAssignee: index("task_assignee_idx").on(t.assignedToBdId),
    byStatus: index("task_status_idx").on(t.status),
    byDue: index("task_due_idx").on(t.dueAt),
    // Composite covering the (assignee, status, due date) shape shared by
    // getTaskBadgeCount, getOpenTasks, getOverdueTasks (src/lib/tasks/queries.ts)
    // — those filter on `assigned_to_bd_id` and `status` equality plus a
    // `due_at` range. (Not the digest cron: getDigestTasksForAllBds reads every
    // BD at once and never filters on the assignee.) So a
    // single composite index serves all of them instead of Postgres bitmap-
    // ANDing the three single-column indexes above (digest-hardening backlog).
    byAssigneeStatusDue: index("task_assignee_status_due_idx").on(
      t.assignedToBdId,
      t.status,
      t.dueAt,
    ),
  }),
);

export type Task = typeof task.$inferSelect;
export type NewTask = typeof task.$inferInsert;

// Gmail account connection per BD. Refresh token encrypted at rest
// (AES-256-GCM via GMAIL_TOKEN_ENCRYPTION_KEY env var).
export const emailAccount = pgTable(
  "email_account",
  {
    bdId: uuid("bd_id")
      .primaryKey()
      .references(() => bd.id, { onDelete: "cascade" }),
    // Referenceable identity of the sending mailbox (outreach-sequences D3).
    // bd_id stays the primary key; a UNIQUE column is a legal FK target, so
    // sequence.email_account_id points here without touching any existing
    // eq(emailAccount.bdId, ...) call site.
    id: uuid("id").notNull().defaultRandom().unique("email_account_id_unique"),
    emailAddress: text("email_address").notNull(),
    // Encrypted refresh token — never decrypt unless sending; always
    // re-encrypt on update.
    refreshTokenEncrypted: text("refresh_token_encrypted"),
    // 'connected' | 'error' | 'revoked'
    status: text("status").notNull().default("connected"),
    // Last error message from Gmail API, for debugging reconnection issues.
    lastErrorMessage: text("last_error_message"),
    // Space-separated scopes Google actually granted at the OAuth callback
    // (the token response's `scope` field), NOT what we asked for — a user
    // can uncheck scopes in Google's consent screen. Read by
    // needsReconnectForSync() (src/lib/gmail/needsReconnectForSync.ts) to
    // tell a pre-readonly connection (gmail.send only) apart from one that
    // can sync. Null for every connection made before this column existed —
    // treated as "no readonly scope" (needs reconnect).
    grantedScopes: text("granted_scopes"),
    // Gmail's opaque `historyId` cursor (users.history.list), stored as text
    // since Gmail returns it as a big numeric string, not a number we should
    // ever do arithmetic on. Null until the first sync baseline completes.
    historyId: text("history_id"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    // Last /api/gmail/sync failure for this account, for the same
    // debugging purpose as lastErrorMessage but scoped to sync rather than
    // send (a send failure and a sync failure are unrelated conditions).
    syncError: text("sync_error"),
    // `users.messages.list` nextPageToken for the first-sync backfill
    // (email-sync brief slice 4) — resumable across runs since one cron
    // tick's time budget rarely covers a whole mailbox. Null once the
    // backfill completes (historyId then takes over for incremental sync)
    // or before it has started.
    backfillPageToken: text("backfill_page_token"),
    connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(),
    disconnectedAt: timestamp("disconnected_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    byStatus: index("email_account_status_idx").on(t.status),
  }),
);

export type EmailAccount = typeof emailAccount.$inferSelect;
export type NewEmailAccount = typeof emailAccount.$inferInsert;

// One row per Gmail message synced from a BD's mailbox that matches at
// least one CRM-known address (email-sync brief; never the whole mailbox).
// `unique(bd_id, gmail_message_id)` makes both the incremental
// `history.list` poll and a history re-baseline idempotent via
// `ON CONFLICT DO NOTHING` (src/app/api/gmail/sync/route.ts).
//
// Multi-match decision (see src/lib/gmail/classify.ts's doc comment for the
// full rationale): the unique constraint forces exactly one row per Gmail
// message, so a message matching several CRM persons cannot be one row per
// person. `personId` holds the FIRST match as a convenience column for the
// common single-match case; `email_message_person` below holds EVERY match
// (always at least one row, including the single-match case) and is the
// only table the write path (status recompute, admin view) should treat as
// authoritative for "which persons does this message belong to".
//
// Content: stores the full body as PLAIN TEXT ONLY, capped at
// truncateBodyText.MAX_BODY_TEXT_BYTES (fresh-review fix, 2026-09-30: never
// store HTML — an allow-list sanitizer is bypassable via unquoted event
// handlers, `javascript:` URIs, or `<svg onload>`; an HTML-only message is
// converted to text instead, src/lib/gmail/htmlToText.ts). Visible only to
// the owning BD (src/lib/activity/timelineVisibility.ts's
// CONVERSATION_CONTENT_TYPES) or an admin, who reads it inline in the contact
// timeline (src/lib/activity/adminInlineConversations.ts; no audit row, owner
// decision 2026-10-15).
export const emailMessage = pgTable(
  "email_message",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bdId: uuid("bd_id")
      .notNull()
      .references(() => bd.id, { onDelete: "cascade" }),
    gmailMessageId: text("gmail_message_id").notNull(),
    gmailThreadId: text("gmail_thread_id").notNull(),
    // 'inbound' | 'outbound' — inbound is what can flip status to `replied`
    // (deriveStatus.ts's `reply_received` mapping).
    direction: text("direction").notNull(),
    personId: uuid("person_id").references(() => person.id, { onDelete: "set null" }),
    fromAddress: text("from_address").notNull(),
    toAddresses: jsonb("to_addresses").notNull().default([]),
    ccAddresses: jsonb("cc_addresses").notNull().default([]),
    subject: text("subject"),
    bodyText: text("body_text"),
    bodyTruncated: boolean("body_truncated").notNull().default(false),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
    // RFC 5322 `Message-ID` header (not the Gmail API id) and the raw
    // `References` header. A reply needs both to thread in the recipient's
    // mailbox (`In-Reply-To` / `References`). NULL on rows synced before
    // 0036 and on the rare message with no Message-ID.
    rfcMessageId: text("rfc_message_id"),
    rfcReferences: text("rfc_references"),
    // The single address that produced `personId`'s match (mirrors that
    // person's row in email_message_person).
    matchedEmail: text("matched_email").notNull(),
    // 'exact' | 'inferred' — 'inferred' when matchedEmail came from a
    // pattern-deduced person email (`person.email_source = 'pattern_inferred'`).
    matchConfidence: text("match_confidence").notNull(),
    // Machine-generated (out-of-office, bounce, delivery report), by automatedMessage.ts at sync time. Sequence reply
    // handling ignores these; the reply_received activity does NOT (existing behavior, unchanged). Rows synced before
    // 0044 default to false, which is the same as "never classified".
    isAutomatic: boolean("is_automatic").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    bdGmailMessageUnique: unique("email_message_bd_gmail_message_unique").on(t.bdId, t.gmailMessageId),
    byBdThread: index("email_message_bd_thread_idx").on(t.bdId, t.gmailThreadId),
    byBdPerson: index("email_message_bd_person_idx").on(t.bdId, t.personId),
    // Newest synced email per BD (the admin Gmail fleet view, drizzle/0052): a top-1 lookup per bd_id instead of reading and sorting every message of the BD.
    byBdSent: index("email_message_bd_sent_idx").on(t.bdId, t.sentAt.desc()),
  }),
);

export type EmailMessage = typeof emailMessage.$inferSelect;
export type NewEmailMessage = typeof emailMessage.$inferInsert;

// The authoritative, complete set of CRM persons one `email_message`
// matches (see that table's doc comment for why this exists alongside its
// `person_id` convenience column). Always at least one row per stored
// message — including the common single-match case — so every read path
// can treat "join to this table" as the one way to find a message's
// matched persons, rather than special-casing single vs. multi-match.
export const emailMessagePerson = pgTable(
  "email_message_person",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    emailMessageId: uuid("email_message_id")
      .notNull()
      .references(() => emailMessage.id, { onDelete: "cascade" }),
    personId: uuid("person_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    matchedEmail: text("matched_email").notNull(),
    matchConfidence: text("match_confidence").notNull(),
  },
  (t) => ({
    messagePersonUnique: unique("email_message_person_unique").on(t.emailMessageId, t.personId),
    byPerson: index("email_message_person_person_idx").on(t.personId),
  }),
);

export type EmailMessagePerson = typeof emailMessagePerson.$inferSelect;
export type NewEmailMessagePerson = typeof emailMessagePerson.$inferInsert;

// A per-BD "never log" rule (owner decision, 2026-09-30 email-sync brief:
// "the owner's aim is to improve on HubSpot, not only match it" — HubSpot
// has this per-user). `value` is always normalized lowercase (an address or
// a bare domain). Enforced in the matcher (src/lib/gmail/classify.ts); its
// settings UI ships later (needs a mockup first) — this slice only provides
// the table and the query/action functions a future UI can call
// (src/lib/gmail/neverLog.ts).
export const emailNeverLog = pgTable(
  "email_never_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bdId: uuid("bd_id")
      .notNull()
      .references(() => bd.id, { onDelete: "cascade" }),
    // 'address' | 'domain'
    kind: text("kind").notNull(),
    value: text("value").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    bdKindValueUnique: unique("email_never_log_bd_kind_value_unique").on(t.bdId, t.kind, t.value),
    byBd: index("email_never_log_bd_idx").on(t.bdId),
  }),
);

export type EmailNeverLog = typeof emailNeverLog.$inferSelect;
export type NewEmailNeverLog = typeof emailNeverLog.$inferInsert;

// One row per (bd, Argentina calendar date) — the idempotency claim for the
// 08:30 ART daily task-reminder digest (task-reminders backlog). The cron
// inserts a 'pending' row with `on conflict (bd_id, send_date) do nothing`
// BEFORE sending; it only sends when its own insert actually returned a row
// (see src/app/api/tasks/digest/route.ts), so a retried or duplicated cron
// invocation for the same BD/day never sends twice. `send_date` is a plain
// `date` (Argentina's calendar day, not a timestamp) because
// America/Argentina/Buenos_Aires has no DST — see
// src/lib/tasks/argentinaDate.ts for how it's computed from `now()`.
//
// A 'failed' row is left as-is by later cron runs (the conflict still
// fires), so a failed send stays visible in this table for a human to
// retry deliberately — e.g. `delete from task_digest_send where id = ...`
// then re-invoke the cron — rather than being silently retried or dropped.
export const taskDigestSend = pgTable(
  "task_digest_send",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bdId: uuid("bd_id")
      .notNull()
      .references(() => bd.id, { onDelete: "cascade" }),
    sendDate: date("send_date").notNull(),
    // 'pending' (claimed, send in progress) | 'sent' | 'failed'
    status: text("status").notNull().default("pending"),
    subject: text("subject"),
    todayCount: integer("today_count").notNull().default(0),
    overdueCount: integer("overdue_count").notNull().default(0),
    yesterdayCount: integer("yesterday_count").notNull().default(0),
    // Send-failure text, deliberately never the raw SMTP error object (which
    // can echo back connection details) — see markDigestFailed's doc comment.
    error: text("error"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    bdDateUnique: unique("task_digest_send_bd_date_unique").on(t.bdId, t.sendDate),
    byBd: index("task_digest_send_bd_idx").on(t.bdId),
  }),
);

// A meeting with a contact and where it stands (meeting-outcomes). One row per meeting, owned by the BD who scheduled or
// logged it (`bd_id`); a reschedule closes the row ('rescheduled') and opens a new one ('scheduled') linked both ways, so the
// history stays. `status` is free text validated at the write boundary (src/lib/meetings/status.ts), the repo convention:
// 'scheduled' | 'held' | 'no_show' | 'rescheduled' | 'cancelled'. "Por confirmar" is NOT a status: it is 'scheduled' whose
// time has passed. Only 'held' is a held meeting for the contact's status and the reports: it owns a `meeting_logged`
// activity (`held_activity_id`), the same row type every meeting logged before this table existed. Those older rows were
// copied here as 'held' by drizzle/0054 and are left untouched in `activity`.
export const meeting = pgTable(
  "meeting",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    personId: uuid("person_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    bdId: uuid("bd_id")
      .notNull()
      .references(() => bd.id),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("scheduled"),
    // What the BD wrote when scheduling or logging.
    notes: text("notes"),
    // "¿Qué se habló?" when the meeting was confirmed as held.
    outcomeNotes: text("outcome_notes"),
    // Optional "Motivo" of a no-show or a cancellation.
    reason: text("reason"),
    outcomeAt: timestamp("outcome_at", { withTimezone: true }),
    outcomeByBdId: uuid("outcome_by_bd_id").references(() => bd.id, { onDelete: "set null" }),
    rescheduledToId: uuid("rescheduled_to_id").references((): AnyPgColumn => meeting.id, { onDelete: "set null" }),
    rescheduledFromId: uuid("rescheduled_from_id").references((): AnyPgColumn => meeting.id, { onDelete: "set null" }),
    heldActivityId: uuid("held_activity_id").references(() => activity.id, { onDelete: "set null" }),
    // The follow-up task the outcome save created, so an undo can take it back while it is still untouched.
    followUpTaskId: uuid("follow_up_task_id").references(() => task.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // The queue: one BD's meetings by status, in time order.
    byBdStatusAt: index("meeting_bd_status_at_idx").on(t.bdId, t.status, t.scheduledAt),
    // The admin view across BDs and the digest's "today" window.
    byStatusAt: index("meeting_status_at_idx").on(t.status, t.scheduledAt),
    byPerson: index("meeting_person_idx").on(t.personId),
    // A held activity belongs to at most one meeting (also makes the 0054 backfill rerunnable).
    heldActivityUnique: uniqueIndex("meeting_held_activity_idx")
      .on(t.heldActivityId)
      .where(sql`${t.heldActivityId} is not null`),
  }),
);

export type Meeting = typeof meeting.$inferSelect;
export type NewMeeting = typeof meeting.$inferInsert;

// One row per BD per Argentina day for the 18:00 "meetings still unconfirmed" email (meeting-outcomes). Same claim-before-send
// idempotency as task_digest_send: the cron inserts a 'pending' row with `on conflict (bd_id, send_date) do nothing` BEFORE
// sending and sends only when its own insert returned a row. A 'failed' row is left for a human, like the task digest.
export const meetingDigestSend = pgTable(
  "meeting_digest_send",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bdId: uuid("bd_id")
      .notNull()
      .references(() => bd.id, { onDelete: "cascade" }),
    sendDate: date("send_date").notNull(),
    // 'pending' (claimed, send in progress) | 'sent' | 'failed'
    status: text("status").notNull().default("pending"),
    subject: text("subject"),
    todayCount: integer("today_count").notNull().default(0),
    olderCount: integer("older_count").notNull().default(0),
    error: text("error"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    bdDateUnique: unique("meeting_digest_send_bd_date_unique").on(t.bdId, t.sendDate),
    byBd: index("meeting_digest_send_bd_idx").on(t.bdId),
  }),
);

// One row per "connect your Gmail" reminder email (gmail-reminder-email). Same claim-before-send idempotency as
// task_digest_send: the cron inserts a 'pending' row with `on conflict (bd_id, sent_on) do nothing` BEFORE sending and sends
// only when its own insert returned a row, so a duplicated run on the same Argentina day never mails a BD twice. A series is
// counted from the 'sent' rows whose sent_at is after bd.last_seen_at (src/lib/gmail/reminderPlan.ts). A 'failed' row is
// left for a human, like the digest.
export const gmailReminderSend = pgTable(
  "gmail_reminder_send",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bdId: uuid("bd_id")
      .notNull()
      .references(() => bd.id, { onDelete: "cascade" }),
    sentOn: date("sent_on").notNull(),
    // 1, 2 or 3: the position in the series this email was planned as.
    reminderNumber: smallint("reminder_number").notNull(),
    // 'pending' (claimed, send in progress) | 'sent' | 'failed'
    status: text("status").notNull().default("pending"),
    // Sanitized send-failure text, never the raw SMTP error (src/lib/tasks/sendErrorSanitizer.ts).
    error: text("error"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    bdDayUnique: unique("gmail_reminder_send_bd_day_unique").on(t.bdId, t.sentOn),
    byBd: index("gmail_reminder_send_bd_idx").on(t.bdId),
  }),
);

// A 1:1 email composed now and sent later (scheduled-send). Gmail cannot schedule through its API, so the delay is ours:
// a pg_cron job calls /api/email/scheduled/run every minute and the dispatcher claims due rows. NOTHING here is a touch:
// the email_sent activity (and with it last contact / status / ownership effects) is written by the normal send path only
// when the message actually goes out. `status`: scheduled | sending | sent | on_hold | failed | cancelled (free text
// validated by src/lib/scheduledEmail/plan.ts, the repo convention). `error` is a fixed code, never a raw Gmail message.
export const scheduledEmail = pgTable(
  "scheduled_email",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bdId: uuid("bd_id")
      .notNull()
      .references(() => bd.id, { onDelete: "cascade" }),
    personId: uuid("person_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    toAddress: text("to_address").notNull(),
    subject: text("subject").notNull(),
    // The text as typed; the signature is composed at send time, exactly like a normal send.
    body: text("body").notNull(),
    // Set only for a reply on an existing thread; headers are re-derived from stored messages at send time.
    replyThreadId: text("reply_thread_id"),
    sendAt: timestamp("send_at", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("scheduled"),
    error: text("error"),
    gmailMessageId: text("gmail_message_id"),
    // A contact reply after this instant puts the row on hold. Reset only when the BD edits a held row.
    replyBaselineAt: timestamp("reply_baseline_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // Moves on every status change; a 'sending' row whose updated_at is old belongs to a dead run.
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    // email-attachments-recipients: the OTHER "Para" contacts (person_id stays the primary one, to_address its address).
    // Re-validated against the same-company rule at dispatch time. No FK: a merged-away id resolves to its survivor.
    recipientPersonIds: uuid("recipient_person_ids").array().notNull().default(sql`'{}'::uuid[]`),
    // Internal colleagues (@avalith.net) in Cc; re-checked at dispatch.
    ccAddresses: text("cc_addresses").array().notNull().default(sql`'{}'::text[]`),
    // How many files this email was scheduled with. Dispatch refuses when fewer are still held, so an email meant to carry
    // files is never sent without them (a resend of a failed row whose files were already deleted included).
    attachmentCount: smallint("attachment_count").notNull().default(0),
  },
  (t) => ({
    // The dispatcher's due scan only ever looks at 'scheduled' rows.
    due: index("scheduled_email_due_idx").on(t.sendAt).where(sql`${t.status} = 'scheduled'`),
    byBdStatus: index("scheduled_email_bd_status_idx").on(t.bdId, t.status),
    byPerson: index("scheduled_email_person_idx").on(t.personId),
  }),
);

export type ScheduledEmail = typeof scheduledEmail.$inferSelect;

// email-attachments-recipients: one row per file a BD uploaded to the private `email-attachments` bucket. The CRM does
// not keep files: the object is deleted right after the send (removed_at is then set), so a row is bookkeeping for the
// sweeper and for the scheduled-email chips (filename + size), never a download. scheduled_email_id is set while a
// scheduled email holds the file; ON DELETE SET NULL (not CASCADE) so a deleted scheduled row turns its files into
// orphans the sweeper still finds, instead of losing track of objects that are still in Storage.
export const emailAttachment = pgTable(
  "email_attachment",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bdId: uuid("bd_id")
      .notNull()
      .references(() => bd.id, { onDelete: "cascade" }),
    // The Supabase auth user that uploaded it (the first folder of storage_path). The scheduled-send cron has no session, so
    // it checks this, together with bd_id, before it reads the object with the service role.
    ownerAuthUid: text("owner_auth_uid").notNull(),
    // `<auth uid>/<uuid>/<ascii file name>`; unique, so registering the same upload twice is a no-op.
    storagePath: text("storage_path").notNull().unique(),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    scheduledEmailId: uuid("scheduled_email_id").references(() => scheduledEmail.id, { onDelete: "set null" }),
    // Position of the file in the scheduled email's list (the order the BD attached them); files upload in any order.
    position: smallint("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // Set once the object is gone from Storage.
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (t) => ({
    byScheduled: index("email_attachment_scheduled_idx").on(t.scheduledEmailId),
    // The sweeper only reads files still in Storage.
    live: index("email_attachment_live_idx").on(t.createdAt).where(sql`${t.removedAt} is null`),
  }),
);

export type EmailAttachment = typeof emailAttachment.$inferSelect;

export type TaskDigestSend = typeof taskDigestSend.$inferSelect;
export type NewTaskDigestSend = typeof taskDigestSend.$inferInsert;

// Outreach Sequences (openspec/changes/outreach-sequences). Data model only:
// nothing reads or writes these tables until later PRs of the chain.
// `state`, `outcome` and similar status columns are free text validated at the
// write boundary, the repo convention (client_status, contact_type): no CHECK.
export const sequence = pgTable("sequence", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  ownerBdId: uuid("owner_bd_id")
    .notNull()
    .references(() => bd.id),
  // The mailbox this Sequence sends from (D3). No is_active column: "active"
  // is derived from members and drafts.
  emailAccountId: uuid("email_account_id")
    .notNull()
    .references(() => emailAccount.id),
  dailySendCap: integer("daily_send_cap").notNull().default(5),
  // { step1: { hour, timezone, offsetDays }, step2: { afterDays } }, read via parseSchedule().
  schedule: jsonb("schedule").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type Sequence = typeof sequence.$inferSelect;
export type NewSequence = typeof sequence.$inferInsert;

export const sequenceMember = pgTable(
  "sequence_member",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sequenceId: uuid("sequence_id")
      .notNull()
      .references(() => sequence.id, { onDelete: "cascade" }),
    personId: uuid("person_id")
      .notNull()
      .references(() => person.id),
    state: text("state").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    repliedAt: timestamp("replied_at", { withTimezone: true }),
    reminderDueAt: timestamp("reminder_due_at", { withTimezone: true }),
    discardReason: text("discard_reason"),
    discardedByBdId: uuid("discarded_by_bd_id").references(() => bd.id),
    discardedAt: timestamp("discarded_at", { withTimezone: true }),
    // A person's choice of the draft's language ("es" | "en"), with who and when. NULL = nobody chose: the audience's language
    // applies. The three are written and cleared together (languageChoice.ts, draftInput.ts).
    draftLanguage: text("draft_language"),
    draftLanguageByBdId: uuid("draft_language_by_bd_id").references(() => bd.id),
    draftLanguageAt: timestamp("draft_language_at", { withTimezone: true }),
    // A person's decision to let this member's drafts offer the move to the client's payroll (payrollConversionRule.ts), with who and when.
    // NULL = never decided, which resolves to OFF. Written one member at a time and never by a job; the step 2 reminder does not read it
    // (it inherits from the step 1 draft, payrollOffer.ts). The three are written and cleared together.
    offerPayrollConversion: boolean("offer_payroll_conversion"),
    offerPayrollConversionByBdId: uuid("offer_payroll_conversion_by_bd_id").references(() => bd.id),
    offerPayrollConversionAt: timestamp("offer_payroll_conversion_at", { withTimezone: true }),
    // A person's choice of the draft's Spanish REGISTER ("neutral" | "voseo"), with who and when. NULL = nobody chose:
    // the contact's own country decides (spanishRegister.ts), exactly as draft_language above defers to the audience.
    // Free text in the DB, validated at the write boundary, no CHECK - the same convention as draft_language and
    // person.preferred_language. The three are written and cleared together.
    draftRegister: text("draft_register"),
    draftRegisterByBdId: uuid("draft_register_by_bd_id").references(() => bd.id),
    draftRegisterAt: timestamp("draft_register_at", { withTimezone: true }),
    holdReason: text("hold_reason"),
    holdAt: timestamp("hold_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // "At most once per Sequence", enforced by the database.
    sequencePersonUnique: unique("sequence_member_sequence_person_unique").on(
      t.sequenceId,
      t.personId,
    ),
    bySequenceState: index("sequence_member_sequence_state_idx").on(t.sequenceId, t.state),
    byPerson: index("sequence_member_person_idx").on(t.personId),
    // The release runner's idle tick (every minute): the members that can be due are the few `approved` ones and the `sent` ones
    // with a reminder date, so an idle tick reads those two small slices instead of scanning every member.
    approved: index("sequence_member_approved_idx").on(t.id).where(sql`${t.state} = 'approved'`),
    reminderDue: index("sequence_member_reminder_due_idx").on(t.reminderDueAt).where(sql`${t.state} = 'sent'`),
  }),
);

export type SequenceMember = typeof sequenceMember.$inferSelect;
export type NewSequenceMember = typeof sequenceMember.$inferInsert;

// One row per (member, step). edited_at not null is the "BD owns this text"
// marker that every batch job must skip.
export const sequenceDraft = pgTable(
  "sequence_draft",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sequenceMemberId: uuid("sequence_member_id")
      .notNull()
      .references(() => sequenceMember.id, { onDelete: "cascade" }),
    step: smallint("step").notNull(),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    generatedAt: timestamp("generated_at", { withTimezone: true }).notNull().defaultNow(),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    editedByBdId: uuid("edited_by_bd_id").references(() => bd.id),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewedByBdId: uuid("reviewed_by_bd_id").references(() => bd.id),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    approvedByBdId: uuid("approved_by_bd_id").references(() => bd.id),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
    // The language this draft was composed in ("es" | "en"), written at generation. NULL = unknown (every row stored before the column):
    // never flagged as a wrong-language draft (languageMismatch.ts), and the step 2 reminder is pinned to step 1's.
    language: text("language"),
    // Whether this draft was generated with the payroll offer enabled, and the BD who enabled it and when (copied from the member for step 1,
    // from the step 1 draft for the reminder). Written with the draft on insert and on regenerate, so the trail outlives the member's own flag.
    // false for every row stored before the column and for every draft written without the offer.
    offerPayrollConversion: boolean("offer_payroll_conversion").notNull().default(false),
    offerPayrollConversionByBdId: uuid("offer_payroll_conversion_by_bd_id").references(() => bd.id),
    offerPayrollConversionAt: timestamp("offer_payroll_conversion_at", { withTimezone: true }),
    // The Spanish REGISTER this draft was WRITTEN with ("neutral" | "voseo"), stamped at generation. 'neutral' for every
    // row stored before the column, which is true: the register did not exist, and every one of them was written in
    // neutral Spanish (5 of them in voseo against the prompt's wishes, which is a different problem - see
    // spanishRegisterRule.ts).
    //
    // THE APPROVAL CHECK READS THIS AND NOT THE PERSON'S COUNTRY, which is the whole reason the column exists. A draft
    // must be judged against the register it was asked to be written in; resolving the register again at approval would
    // let a later edit to the contact's country retroactively refuse a draft that was correct when it was written. Same
    // call payrollOffer.ts makes for the reminder, which follows the step 1 DRAFT's record and not the member's flag.
    register: text("register").notNull().default("neutral"),
  },
  (t) => ({
    memberStepUnique: unique("sequence_draft_member_step_unique").on(t.sequenceMemberId, t.step),
  }),
);

export type SequenceDraft = typeof sequenceDraft.$inferSelect;
export type NewSequenceDraft = typeof sequenceDraft.$inferInsert;

// At-most-once send claim (D10), inserted ON CONFLICT DO NOTHING before the
// Gmail call. 'pending' (claimed) | 'sent' | 'failed'. A failed claim stays as
// history and the partial unique index lets a later run claim the step again.
export const sequenceSendClaim = pgTable(
  "sequence_send_claim",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sequenceMemberId: uuid("sequence_member_id")
      .notNull()
      .references(() => sequenceMember.id, { onDelete: "cascade" }),
    step: smallint("step").notNull(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }).notNull().defaultNow(),
    outcome: text("outcome").notNull().default("pending"),
    sendingAccountId: uuid("sending_account_id")
      .notNull()
      .references(() => emailAccount.id),
    // Set only on 'sent'; backs the daily cap count in one indexed read.
    miamiSendDate: date("miami_send_date"),
    gmailMessageId: text("gmail_message_id"),
    rfcMessageId: text("rfc_message_id"),
    gmailThreadId: text("gmail_thread_id"),
    error: text("error"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (t) => ({
    activeClaimUnique: uniqueIndex("sequence_send_claim_active_idx")
      .on(t.sequenceMemberId, t.step)
      .where(sql`${t.outcome} <> 'failed'`),
    sentByAccountDate: index("sequence_send_claim_sent_account_date_idx")
      .on(t.sendingAccountId, t.miamiSendDate)
      .where(sql`${t.outcome} = 'sent'`),
  }),
);

export type SequenceSendClaim = typeof sequenceSendClaim.$inferSelect;
export type NewSequenceSendClaim = typeof sequenceSendClaim.$inferInsert;

// Company-wide send suppression (CAN-SPAM opt-out). Deliberately has NO bd_id and is NOT email_never_log: that table
// is per BD and makes the classifier discard the whole message, which would hide a suppressed person's replies.
// `kind` 'address' | 'domain'; `value` is always normalized lowercase. `source` 'unsubscribe_link' | 'manual' |
// 'reply'. person_id / sequence_member_id are provenance only and SET NULL so the opt-out outlives them.
export const emailSuppression = pgTable(
  "email_suppression",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    value: text("value").notNull(),
    source: text("source").notNull(),
    recordedByBdId: uuid("recorded_by_bd_id").references(() => bd.id, { onDelete: "set null" }),
    personId: uuid("person_id").references(() => person.id, { onDelete: "set null" }),
    sequenceMemberId: uuid("sequence_member_id").references(() => sequenceMember.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    kindValueUnique: unique("email_suppression_kind_value_unique").on(t.kind, t.value),
  }),
);

export type EmailSuppression = typeof emailSuppression.$inferSelect;
export type NewEmailSuppression = typeof emailSuppression.$inferInsert;

// Only the SHA-256 of the unsubscribe token is stored, so a database read cannot be turned into working links.
// Bound to one member and one recipient address; used_at is set by the first confirmed POST.
export const sequenceUnsubscribeToken = pgTable(
  "sequence_unsubscribe_token",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tokenHash: text("token_hash").notNull(),
    sequenceMemberId: uuid("sequence_member_id")
      .notNull()
      .references(() => sequenceMember.id, { onDelete: "cascade" }),
    emailNormalized: text("email_normalized").notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    tokenHashUnique: unique("sequence_unsubscribe_token_token_hash_unique").on(t.tokenHash),
    byMember: index("sequence_unsubscribe_token_member_idx").on(t.sequenceMemberId),
  }),
);

export type SequenceUnsubscribeToken = typeof sequenceUnsubscribeToken.$inferSelect;
export type NewSequenceUnsubscribeToken = typeof sequenceUnsubscribeToken.$inferInsert;

// Generic signal/research data for leads/companies/contacts. Discriminated by
// source ('linkedin_apify' | 'manual_paste' | 'web_research' | etc.) and a
// single subject FK (leadId | companyKey | contactId). Same privacy/application-level
// enforcement as activity table.
export const signal = pgTable(
  "signal",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    leadId: uuid("lead_id").references(() => lead.id, { onDelete: "cascade" }),
    companyKey: text("company_key").references(() => company.companyKey, {
      onDelete: "cascade",
    }),
    contactId: uuid("contact_id"),
    // Unified-Contact subject FK (design D1) — see activity.personId comment.
    personId: uuid("person_id").references(() => person.id, {
      onDelete: "cascade",
    }),
    // Who captured this signal (e.g. who ran manual_paste); null for
    // system-triggered signals (linkedin_apify, web_research).
    actorBdId: uuid("actor_bd_id").references(() => bd.id, {
      onDelete: "set null",
    }),
    // 'linkedin_apify' | 'manual_paste' | 'web_research'
    source: text("source").notNull(),
    // Source-specific data: { profile, headline, connections, headline_history }
    // for linkedin_apify; { text, pastedAt } for manual_paste; { title, url, snippet,
    // publishedAt } for web_research.
    data: jsonb("data").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // drizzle/0070: set when the auto-prospecting consumer has worked this signal (drafted OR refused), so it never fires twice.
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  (t) => ({
    // One hiring signal per posting, enforced by the database: the producer's idempotency does not rely on its own SELECT.
    hiringPostingUnique: uniqueIndex("signal_hiring_posting_unique").on(sql`(${t.data}->>'postingId')`).where(sql`${t.source} = 'hiring'`),
    // One signal per judged LinkedIn post (drizzle/0078): re-polling a person must not record a post twice. Keyed by the post URL alone, which is safe BECAUSE only the person's own posts are recorded (buildPostSignalRows): one author per URL.
    linkedinPostUnique: uniqueIndex("signal_linkedin_post_unique").on(sql`(${t.data}->>'postUrl')`).where(sql`${t.source} = 'linkedin_post'`),
    // The consumer's read: unconsumed hiring signals, oldest first.
    hiringUnconsumed: index("signal_hiring_unconsumed_idx").on(t.createdAt).where(sql`${t.source} = 'hiring' and ${t.consumedAt} is null`),
    byLead: index("signal_lead_idx").on(t.leadId),
    byCompany: index("signal_company_idx").on(t.companyKey),
    byContact: index("signal_contact_idx").on(t.contactId),
    byPerson: index("signal_person_idx").on(t.personId),
    bySource: index("signal_source_idx").on(t.source),
  }),
);

export type Signal = typeof signal.$inferSelect;
export type NewSignal = typeof signal.$inferInsert;

/**
 * Sweep bookkeeping for the scheduled LinkedIn post poll (drizzle/0078, src/lib/hiring/postPollDb.ts). A MISSING ROW means "never
 * polled". A side table and not a column on `person`: person is a large hot table and this is not an attribute of a human.
 *
 * `polled_at` is the last ATTEMPT, success or not, and the poll orders stalest-first on it. Ordering on the last success would sort
 * a permanently failing person first forever and starve everyone behind it (the same bug src/lib/hiring/sync.ts documents).
 *
 * `pending_run_id` is the money-saving field: when the paid API run outlives our wall clock, the run still exists server-side and
 * is billed whether or not we read it. Keeping its id lets the next pass fetch that run instead of paying for the same work twice.
 * NULL once the run was read (or there never was one).
 *
 * `poll_error` is NULL when the last attempt succeeded, otherwise a short reason, so a failing person is visible, not retried silently.
 */
export const personPostPoll = pgTable(
  "person_post_poll",
  {
    personId: uuid("person_id")
      .primaryKey()
      .references(() => person.id, { onDelete: "cascade" }),
    polledAt: timestamp("polled_at", { withTimezone: true }).notNull().defaultNow(),
    pendingRunId: text("pending_run_id"),
    pollError: text("poll_error"),
  },
  (t) => ({
    byPolledAt: index("person_post_poll_polled_at_idx").on(t.polledAt),
  }),
);

/**
 * Discovery leads from the LinkedIn post poll (drizzle/0079, src/lib/hiring/postPollDb.ts): a hiring post a polled person RESHARED
 * (or whose author the URL does not name). The post is evidence; the lead is its AUTHOR, a hiring manager the title searches may never
 * have seen. One row per POST, keyed by the normalised post URL, exactly like signal_linkedin_post_unique, so re-polling the same
 * person or two people resharing one post never duplicates it.
 *
 * Whether the author is already in the CRM is NOT stored: it is resolved at read time by joining person.profile_key against
 * author_profile_key, because a copied flag goes stale the moment someone is added.
 *
 * `author_slug` and `author_profile_key` are NULL for the bare ugcPost URL form (no author exists); those rows are kept as evidence but
 * cannot be grouped by author. `found_via_person_id` is the person whose posts we were reading; ON DELETE SET NULL because the lead is about the
 * AUTHOR: deleting the person who happened to surface it must not erase the discovery.
 *
 * `status` is text, not a DB enum (house convention). 'new' | 'dismissed'. There is deliberately no 'added': whether the author joined
 * the CRM is the read-time join above, and a stored 'added' would be the same denormalised flag.
 */
export const hiringDiscoveryLead = pgTable(
  "hiring_discovery_lead",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    postUrl: text("post_url").notNull(),
    // Decoded slug, for DISPLAY only. NEVER join on it: it does not match an encoded person.profile_key.
    authorSlug: text("author_slug"),
    // The join key: normalizeProfileKey(linkedin.com/in/<raw slug>), made by the same function that made person.profile_key, so the two
    // are comparable by construction (accented and percent-encoded slugs included). NULL when the URL names no author.
    authorProfileKey: text("author_profile_key"),
    // 'reshare' | 'unknown' (src/lib/hiring/postJudge.ts Authorship minus 'own', which becomes a signal instead).
    authorship: text("authorship").notNull(),
    foundViaPersonId: uuid("found_via_person_id").references(() => person.id, { onDelete: "set null" }),
    postText: text("post_text").notNull(),
    reason: text("reason").notNull(),
    // 'new' | 'dismissed'
    status: text("status").notNull().default("new"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    postUrlUnique: uniqueIndex("hiring_discovery_lead_post_url_unique").on(t.postUrl),
    newByAuthor: index("hiring_discovery_lead_new_author_idx").on(t.authorProfileKey).where(sql`${t.status} = 'new' and ${t.authorProfileKey} is not null`),
  }),
);

export type HiringDiscoveryLead = typeof hiringDiscoveryLead.$inferSelect;
export type NewHiringDiscoveryLead = typeof hiringDiscoveryLead.$inferInsert;

// The outcome of the auto-prospecting consumer for ONE signal (drizzle/0070): a draft nobody has read yet, or a refusal with its
// reason. Never sent from here. `signal_id` is unique: a signal is worked once.
export const prospectDraft = pgTable(
  "prospect_draft",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    signalId: uuid("signal_id").notNull().unique().references(() => signal.id, { onDelete: "cascade" }),
    bdId: uuid("bd_id").references(() => bd.id, { onDelete: "set null" }),
    personId: uuid("person_id").references(() => person.id, { onDelete: "cascade" }),
    // The Sequence member this draft was written into (drafts since drizzle/0071). The text lives in sequence_draft, where it is reviewed and
    // sent; this row keeps WHICH signal caused it. Null on a refusal and on the drafts written before 0071, which still carry their own text.
    sequenceMemberId: uuid("sequence_member_id").references(() => sequenceMember.id, { onDelete: "set null" }),
    // 'drafted' | 'refused'
    outcome: text("outcome").notNull(),
    // Set on a refusal (see src/lib/prospecting/gates.ts); null on a draft.
    reason: text("reason"),
    subject: text("subject"),
    body: text("body"),
    language: text("language"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // The daily cap and the screen read by (bd, day).
    byBdCreated: index("prospect_draft_bd_created_idx").on(t.bdId, t.createdAt),
    byPerson: index("prospect_draft_person_idx").on(t.personId),
    byMember: index("prospect_draft_member_idx").on(t.sequenceMemberId),
  }),
);

// One LinkedIn scrape run via Apify, for observability — mirrors syncRun pattern.
export const linkedinScrapeJob = pgTable(
  "linkedin_scrape_job",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Null until the run is requested for a specific contact/lead/company;
    // for now, all runs are ad-hoc, so this is primarily for future batch-job
    // tracking if needed.
    contactId: uuid("contact_id"),
    // Unified-Contact subject FK (design D1) — see activity.personId comment.
    personId: uuid("person_id").references(() => person.id, {
      onDelete: "cascade",
    }),
    // Who requested this scrape run.
    actorBdId: uuid("actor_bd_id").references(() => bd.id, {
      onDelete: "set null",
    }),
    // Apify's own run ID; used to poll job status and retrieve dataset.
    apifyRunId: text("apify_run_id").notNull(),
    // 'queued' | 'running' | 'succeeded' | 'failed' | 'timed_out'
    status: text("status").notNull().default("queued"),
    // Number of profiles scraped (set when status = 'succeeded').
    profilesScraped: integer("profiles_scraped").default(0),
    // Last error or cause if status = 'failed'.
    errorMessage: text("error_message"),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => ({
    byContact: index("linkedin_scrape_job_contact_idx").on(t.contactId),
    byPerson: index("linkedin_scrape_job_person_idx").on(t.personId),
    byApifyRunId: index("linkedin_scrape_job_apify_run_idx").on(t.apifyRunId),
    byStatus: index("linkedin_scrape_job_status_idx").on(t.status),
  }),
);

export type LinkedinScrapeJob = typeof linkedinScrapeJob.$inferSelect;
export type NewLinkedinScrapeJob = typeof linkedinScrapeJob.$inferInsert;

// Per-BD daily follow-up queue (openspec/changes/follow-up-queue; decision
// brief "1. Follow-up cadence — decided", 2026-09-29). One row per contact
// selected into a BD's queue for a given Argentina calendar day
// (`src/lib/tasks/argentinaDate.ts#argentinaCalendarDate`). The day's rows
// are materialized ONCE, lazily, on first view (see
// src/lib/followUp/queueQueries.ts#ensureTodayFollowUpQueue) and never
// refill — a contact "worked" today (any note/call/meeting/email/discard
// activity logged today, derived at read time, never stored here) simply
// leaves the active view without changing this row.
//
// `dueStatus`/`lastTouchAt` are captured AT SELECTION TIME so the read page
// never has to re-aggregate `activity`/`person_bd_connection` just to
// render a "hace N d" line — only `person`/`company` are joined for the
// read (name/job title/company display name).
//
// `state` records "Posponer a mañana"/"Omitir hoy" (neither logs an
// activity nor needs a reason, per the approved mockup README decision 5):
// both leave the active list without being counted as worked, distinguished
// only for display/analytics. `snoozedUntil` is the ART calendar date this
// row becomes selectable again — defensive only: because a day's set never
// refills, a single materialization run never actually re-considers a
// snoozed row the same day; kept so the pure eligibility function
// (queueSelection.ts) can express and test the rule directly.
export const followUpQueueItem = pgTable(
  "follow_up_queue_item",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bdId: uuid("bd_id")
      .notNull()
      .references(() => bd.id, { onDelete: "cascade" }),
    personId: uuid("person_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    queueDate: date("queue_date").notNull(),
    // 1-based display order within (bdId, queueDate) — replied first, then
    // most-recent-last-touch first, tie-broken by company name ascending.
    position: integer("position").notNull(),
    // 'replied' | 'contacted' — whichever due rule selected this row.
    dueStatus: text("due_status").notNull(),
    lastTouchAt: timestamp("last_touch_at", { withTimezone: true }).notNull(),
    // 'pending' | 'postponed' | 'skipped'
    state: text("state").notNull().default("pending"),
    snoozedUntil: date("snoozed_until"),
    // follow-up-expiry: the ART calendar date this contact FIRST entered the queue in its current cadence cycle (equal to
    // `queue_date` of the row that opened the cycle; a cycle owns exactly one row). The expiry clock counts from it:
    // days 0-2 normal, 3-9 Vencido, 10 dropped. NULL on every row written before the feature: such a row belongs to no cycle,
    // never goes overdue and is never carried to another day.
    cycleStartedOn: date("cycle_started_on"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // Idempotent-insert target (race safety: concurrent first-loads for the
    // same BD/day converge on the same 10 rows via `ON CONFLICT ... DO
    // NOTHING` against this key — see ensureTodayFollowUpQueue's
    // pg_advisory_xact_lock, the primary race guard; this unique index is
    // the belt-and-suspenders backstop).
    byBdDatePerson: unique("follow_up_queue_item_bd_date_person_unique").on(t.bdId, t.queueDate, t.personId),
    // Serves the daily-list read and the sidebar badge count.
    byBdDate: index("follow_up_queue_item_bd_date_idx").on(t.bdId, t.queueDate),
  }),
);

export type FollowUpQueueItem = typeof followUpQueueItem.$inferSelect;
export type NewFollowUpQueueItem = typeof followUpQueueItem.$inferInsert;

// Lusha reveal ledger (lusha-reveal, PR 3): one row per paid or attempted Lusha event. It is the never-pay-twice cache,
// the input to the daily credit cap (sum(coalesce(credits_charged, credits_reserved)) over `at`, never Lusha's eventually consistent balance) and
// the spend audit trail. `field` 'search' | 'emails' | 'phones'; `state` 'reserved' (in flight) | 'settled' | 'failed'
// (a failed row keeps its reserved amount counting); `outcome` is null while reserved, then for a search row
// 'matched' | 'no_match' | 'match_rejected' and for a reveal row 'revealed' | 'no_value' | 'compliance_restricted'.
// Free text everywhere, validated at the write boundary (repo convention, no CHECK). `search_id` ties a field row to the
// search row that produced it (NULL on a search row; readers use coalesce(search_id, id)), so a re-search never reads
// a stale row. `payload` keeps the raw Lusha data: canReveal with prices on a search row, the raw emails[]/phones[]
// arrays on a reveal row. `at` is the RESERVATION time: a settle that crosses midnight never moves a charge.
export const lushaReveal = pgTable(
  "lusha_reveal",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    personId: uuid("person_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    searchId: uuid("search_id").references((): AnyPgColumn => lushaReveal.id, { onDelete: "cascade" }),
    field: text("field").notNull(),
    state: text("state").notNull().default("reserved"),
    outcome: text("outcome"),
    value: text("value"),
    valueNormalized: text("value_normalized"),
    creditsReserved: integer("credits_reserved").notNull(),
    creditsCharged: integer("credits_charged"),
    lushaContactId: text("lusha_contact_id"),
    payload: jsonb("payload").notNull().default(sql`'{}'::jsonb`),
    actorBdId: uuid("actor_bd_id").references(() => bd.id, { onDelete: "set null" }),
    rejectedByBdId: uuid("rejected_by_bd_id").references(() => bd.id, { onDelete: "set null" }),
    rejectedAt: timestamp("rejected_at", { withTimezone: true }),
    errorCode: text("error_code"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (t) => ({
    // The double-click guard and nothing else (D4): one in-flight row per (person, field); settled rows are unlimited.
    inFlightUnique: uniqueIndex("lusha_reveal_in_flight_unique")
      .on(t.personId, t.field)
      .where(sql`${t.state} = 'reserved'`),
    // DISTINCT ON (field) latest-row read.
    byPersonFieldAt: index("lusha_reveal_person_field_at_idx").on(t.personId, t.field, sql`${t.at} desc`),
    // The cap's daily sum.
    byAt: index("lusha_reveal_at_idx").on(t.at),
  }),
);

export type LushaReveal = typeof lushaReveal.$inferSelect;
export type NewLushaReveal = typeof lushaReveal.$inferInsert;

/**
 * A public tender from COMPR.AR (the national procurement portal), tracked from "worth a look" to "we bid / we pass".
 * Every signed-in BD sees every tender. `owner_bd_id` is who is working it (NULL = nobody yet, SET NULL when the BD is deleted):
 * the 08:30 digest warns the owner as the deadline nears, and warns EVERY BD about a relevant tender nobody owns.
 *
 * `process_number` ("Número de Proceso", e.g. 487-0018-LPR26) is the natural key and UNIQUE, so re-importing the portal's
 * Excel updates a row instead of duplicating it. The columns up to `financial_admin_service` mirror the export and are the
 * only ones an import may write; `triage_status` and `note` are ours and an import never touches them.
 * `triage_status`: 'a_revisar' | 'en_analisis' | 'vamos' | 'descartada' — validated by the app (src/lib/tenders/triage.ts),
 * no CHECK, same convention as sequence_draft.language. Days left is derived from `opening_at` on read, never stored.
 *
 * Relevance (is this a software job for Avalith?): `ai_relevant` + `ai_reason` are the model's verdict, written at import and
 * NULL when it never ran or failed (a NULL tender is shown, never hidden). `relevance_override` is a human's call (true =
 * "this IS relevant", false = "it is not", NULL = no call) and WINS over the model; an import never writes it, and a new
 * model verdict never replaces it. See src/lib/tenders/relevance.ts for the one definition of the effective value.
 */
export const tender = pgTable(
  "tender",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    processNumber: text("process_number").notNull(),
    fileNumber: text("file_number").notNull().default(""),
    name: text("name").notNull(),
    processType: text("process_type").notNull().default(""),
    openingAt: timestamp("opening_at", { withTimezone: true }).notNull(),
    portalStatus: text("portal_status").notNull().default(""),
    executingUnit: text("executing_unit").notNull().default(""),
    financialAdminService: text("financial_admin_service").notNull().default(""),
    triageStatus: text("triage_status").notNull().default("a_revisar"),
    note: text("note"),
    aiRelevant: boolean("ai_relevant"),
    aiReason: text("ai_reason"),
    aiClassifiedAt: timestamp("ai_classified_at", { withTimezone: true }),
    relevanceOverride: boolean("relevance_override"),
    ownerBdId: uuid("owner_bd_id").references(() => bd.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    processNumberUnique: uniqueIndex("tender_process_number_unique").on(t.processNumber),
    byOpeningAt: index("tender_opening_at_idx").on(t.openingAt),
  }),
);

export type Tender = typeof tender.$inferSelect;
export type NewTender = typeof tender.$inferInsert;

/**
 * The progress log of one tender: who changed its state, saved a note, uploaded a document or ran an analysis, and when.
 * Its own table rather than audit_log because the log is read on every ficha by tender (audit_log has no index on it) and
 * because these are routine work notes, not the consequential actions audit_log exists for.
 * `kind`: 'triage' (detail {from, to}) | 'note' (detail {text}, "" when cleared) | 'document' (detail {filename}) |
 * 'analysis' (detail {filename}) | 'relevance' (detail {to}) | 'owner' (detail {to: the owner's name, "" when released}) | 'requirement' (detail {key, to: 'pending'|'have'|'missing'}) | 'opening' (detail {from, to}: ISO instants; written by the daily portal run with no actor when COMPR.AR's date differs). `actor_bd_id` is nulled when a BD is deleted: the history outlives the person.
 */
export const tenderEvent = pgTable(
  "tender_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenderId: uuid("tender_id")
      .notNull()
      .references(() => tender.id, { onDelete: "cascade" }),
    actorBdId: uuid("actor_bd_id").references(() => bd.id, { onDelete: "set null" }),
    kind: text("kind").notNull(),
    detail: jsonb("detail").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    byTender: index("tender_event_tender_idx").on(t.tenderId, t.createdAt),
  }),
);

/**
 * A pliego uploaded for a tender (private bucket `tender-documents`, path `<auth uid>/<uuid>/<name>`). The AI reading
 * lives ON the document it read (`analysis`, `analyzed_at`), so the current document is the newest row and a later upload
 * starts with no analysis instead of inheriting the old one. Older rows stay as history.
 */
export const tenderDocument = pgTable(
  "tender_document",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenderId: uuid("tender_id")
      .notNull()
      .references(() => tender.id, { onDelete: "cascade" }),
    storagePath: text("storage_path").notNull(),
    filename: text("filename").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    uploadedByBdId: uuid("uploaded_by_bd_id").references(() => bd.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    analysis: jsonb("analysis"),
    analyzedAt: timestamp("analyzed_at", { withTimezone: true }),
    analyzedByBdId: uuid("analyzed_by_bd_id").references(() => bd.id, { onDelete: "set null" }),
  },
  (t) => ({
    byTender: index("tender_document_tender_idx").on(t.tenderId, t.createdAt),
    pathUnique: uniqueIndex("tender_document_storage_path_unique").on(t.storagePath),
  }),
);

/**
 * What COMPR.AR's public citizen view says about one tender, fetched without a login (src/lib/tenders/portalFetch.ts).
 * A MISSING ROW means "never fetched"; a NULL column means "fetched, and the portal does not state it" - keep them apart.
 * `fetch_error` is NULL when the last fetch succeeded; on a failed refresh only `fetched_at` and `fetch_error` change, so the
 * last good data stays. `fetch_error = 'not_found'` is a normal outcome (the process is not in the portal's search, as with
 * contrataciones directas), a row with no `portal_url` has never had data. Dates are real instants (Argentina wall clock on the portal).
 *
 * `pliego_checked_at` / `pliego_error` belong to the pliego DOWNLOAD (src/lib/tenders/pliegoRun.ts), not to the portal fetch: the last
 * attempt to bring the pliego and why it failed, so a tender whose organism has not published one is not retried every run. NULL
 * `pliego_checked_at` = never tried; set with NULL `pliego_error` = the last attempt succeeded. The download may create the row
 * itself (no portal fetch yet); it then stamps `fetched_at` with the epoch so the portal refresh still treats the tender as stale.
 */
export const tenderPortal = pgTable(
  "tender_portal",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenderId: uuid("tender_id")
      .notNull()
      .references(() => tender.id, { onDelete: "cascade" }),
    objeto: text("objeto"),
    currency: text("currency"),
    contractDuration: text("contract_duration"),
    offerValidity: text("offer_validity"),
    acceptsExtension: boolean("accepts_extension"),
    questionsUntil: timestamp("questions_until", { withTimezone: true }),
    openingAt: timestamp("opening_at", { withTimezone: true }),
    guaranteeOffer: text("guarantee_offer"),
    guaranteeContract: text("guarantee_contract"),
    guaranteeChallenge: text("guarantee_challenge"),
    circularCount: integer("circular_count"),
    portalUrl: text("portal_url"),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
    fetchError: text("fetch_error"),
    pliegoCheckedAt: timestamp("pliego_checked_at", { withTimezone: true }),
    pliegoError: text("pliego_error"),
  },
  (t) => ({
    tenderUnique: uniqueIndex("tender_portal_tender_unique").on(t.tenderId),
    byFetchedAt: index("tender_portal_fetched_at_idx").on(t.fetchedAt),
  }),
);

/**
 * What Avalith has, per requirement of a tender, as the administrative area answers. THREE states on purpose, not a checkbox:
 * 'pending' (nobody asked yet - stored as NO row), 'have', 'missing'. An unchecked box would mean both "not asked" and "they
 * said no", which are opposite facts (pending work vs a reason not to bid).
 *
 * A row is kept while the status is a decision OR the note says something - see keepsRequirementRow in
 * src/lib/tenders/requirementStatus.ts, which is the only place that rule lives. So `status` CAN hold 'pending' here,
 * on a row that exists only to carry a note ("administración lo está averiguando"). Raw SQL over this table that
 * assumes only 'have' and 'missing' is therefore wrong; read the status, do not infer it from the row's existence.
 * `requirement_key` is one of the keys of MUST_LIST_ROWS (src/lib/tenders/mustList.ts), NEVER the requirement's text: the text is
 * model output and changes on every re-analysis, the answer from administration must survive that. `note` is the answer in a few words.
 */
export const tenderRequirementStatus = pgTable(
  "tender_requirement_status",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenderId: uuid("tender_id")
      .notNull()
      .references(() => tender.id, { onDelete: "cascade" }),
    requirementKey: text("requirement_key").notNull(),
    status: text("status").notNull(),
    setByBdId: uuid("set_by_bd_id").references(() => bd.id, { onDelete: "set null" }),
    note: text("note"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    tenderKeyUnique: uniqueIndex("tender_requirement_status_tender_key_unique").on(t.tenderId, t.requirementKey),
  }),
);

export type TenderPortal = typeof tenderPortal.$inferSelect;

export type TenderEvent = typeof tenderEvent.$inferSelect;
export type TenderDocument = typeof tenderDocument.$inferSelect;
