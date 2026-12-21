-- person_post_poll: sweep bookkeeping for the scheduled LinkedIn post poll (last attempt, a paid run still going server-side, last error),
-- plus signal_linkedin_post_unique: one signal per judged post URL, so re-polling a person never records a post twice.
-- ADDITIVE ONLY: a new empty table and a partial unique index over a source no row has yet. No backfill, nothing existing is touched.
-- A missing person_post_poll row = "never polled". It is a side table on purpose: person is large and hot.
-- Deploy order: apply this BEFORE the code that reads or writes it; old code never references either object.
-- RLS is enabled like every table here (the app connects as the owner with BYPASSRLS; the anon key must see nothing).
-- Rerun-safe: IF NOT EXISTS / duplicate_object guards make a second run a no-op.
-- Rollback: 0078_linkedin_post_poll_rollback.sql
SET LOCAL lock_timeout = '3s';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "person_post_poll" (
	"person_id" uuid PRIMARY KEY NOT NULL,
	"polled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"pending_run_id" text,
	"poll_error" text
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "person_post_poll" ADD CONSTRAINT "person_post_poll_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "person_post_poll_polled_at_idx" ON "person_post_poll" USING btree ("polled_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "signal_linkedin_post_unique" ON "signal" USING btree (("data"->>'postUrl')) WHERE "signal"."source" = 'linkedin_post';
--> statement-breakpoint
ALTER TABLE "public"."person_post_poll" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
SET LOCAL lock_timeout = DEFAULT;
