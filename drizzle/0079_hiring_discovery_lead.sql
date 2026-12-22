-- hiring_discovery_lead: the durable home of the discovery leads the LinkedIn post sweep finds (a hiring post a polled person RESHARED,
-- so SOMEONE ELSE is hiring). One row per post, keyed by the normalised post URL (hiring_discovery_lead_post_url_unique), so a re-poll or
-- two people resharing one post never duplicate it. Whether the author is already in the CRM is NOT stored: it is joined at read time
-- (person.profile_key = author_profile_key). status is plain text: 'new' | 'dismissed'.
-- author_profile_key is normalizeProfileKey('linkedin.com/in/<raw slug>'), built by the SAME function that built person.profile_key, so the two
-- are comparable by construction (an accented or percent-encoded slug would miss a plain concatenation). author_slug is display only.
-- ADDITIVE ONLY: a new empty table, nothing existing is touched, no backfill. found_via_person_id is ON DELETE SET NULL: the lead is about
-- the AUTHOR, so deleting the person who surfaced it must not erase the discovery.
-- Deploy order: apply this BEFORE the code that writes it. Until then the sweep logs the lead and counts it as unsaved; nothing else breaks.
-- RLS is enabled like every table here (the app connects as the owner with BYPASSRLS; the anon key must see nothing).
-- Rerun-safe: IF NOT EXISTS / duplicate_object guards make a second run a no-op.
-- Rollback: 0079_hiring_discovery_lead_rollback.sql
SET LOCAL lock_timeout = '3s';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hiring_discovery_lead" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_url" text NOT NULL,
	"author_slug" text,
	"author_profile_key" text,
	"authorship" text NOT NULL,
	"found_via_person_id" uuid,
	"post_text" text NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "hiring_discovery_lead" ADD CONSTRAINT "hiring_discovery_lead_found_via_person_id_person_id_fk" FOREIGN KEY ("found_via_person_id") REFERENCES "public"."person"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "hiring_discovery_lead_post_url_unique" ON "hiring_discovery_lead" USING btree ("post_url");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "hiring_discovery_lead_new_author_idx" ON "hiring_discovery_lead" USING btree ("author_profile_key") WHERE "hiring_discovery_lead"."status" = 'new' and "hiring_discovery_lead"."author_profile_key" is not null;
--> statement-breakpoint
ALTER TABLE "public"."hiring_discovery_lead" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
SET LOCAL lock_timeout = DEFAULT;
