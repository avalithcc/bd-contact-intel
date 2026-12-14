-- Spanish REGISTER in Sequences: which second person a draft addresses the reader with, tuteo ("tienes") or voseo ("tenés").
-- The owner reversed his own voseo ban on 2026-12-14, scoped to contacts whose OWN country field says Argentina (3.004 of 28.062);
-- everyone else keeps the neutral Spanish they get today. spanishRegisterRule.ts holds the instruction and the check.
-- A person may override the resolution on ONE member, remembered with who and when, the draft_language idiom.
-- ADDITIVE ONLY: no backfill, no rewrite. Member columns are NULLABLE with no default; NULL means "nobody chose", which defers to the
-- contact's own country, exactly as draft_language defers to the audience.
-- sequence_draft.register is NOT NULL DEFAULT 'neutral' (a constant default is catalog-only on Postgres 11+), so every stored draft reads
-- as "written in neutral", which is TRUE: the register did not exist before this migration. That column is what APPROVAL judges a draft
-- against, never the contact's current country - a later edit to the country must not retroactively refuse a draft that was right when
-- it was written.
-- Free text with no CHECK, the convention of draft_language and person.preferred_language; validated at the write boundary.
-- NO DATA IS WRITTEN HERE. Nothing changes for anybody until the resolution ships and a BD generates.
-- Deploy order: apply this BEFORE deploying the code (it selects the member columns on every draft read); the old code ignores them.
-- Rerun-safe: IF NOT EXISTS and the duplicate_object guard make a second run a no-op.
-- Rollback: 0077_sequence_spanish_register_rollback.sql (deploy the code that no longer declares the columns first).
SET LOCAL lock_timeout = '3s';
--> statement-breakpoint
ALTER TABLE "sequence_draft" ADD COLUMN IF NOT EXISTS "register" text DEFAULT 'neutral' NOT NULL;
--> statement-breakpoint
ALTER TABLE "sequence_member" ADD COLUMN IF NOT EXISTS "draft_register" text;
--> statement-breakpoint
ALTER TABLE "sequence_member" ADD COLUMN IF NOT EXISTS "draft_register_by_bd_id" uuid;
--> statement-breakpoint
ALTER TABLE "sequence_member" ADD COLUMN IF NOT EXISTS "draft_register_at" timestamp with time zone;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "sequence_member" ADD CONSTRAINT "sequence_member_draft_register_by_bd_id_bd_id_fk" FOREIGN KEY ("draft_register_by_bd_id") REFERENCES "public"."bd"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
SET LOCAL lock_timeout = DEFAULT;
