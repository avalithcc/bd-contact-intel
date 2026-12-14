-- payroll-conversion offer in Sequences: a person may let ONE member's drafts offer the move to the client's own payroll, and the
-- decision is remembered on the member (who and when, the draft_language idiom). The step 1 draft records that it was written with the
-- offer, and who enabled it and when, so the trail survives a regenerate and a later change of the member's flag.
-- ADDITIVE ONLY: no backfill, no rewrite. Member columns are NULLABLE with no default; NULL means "never decided" and resolves to OFF.
-- sequence_draft.offer_payroll_conversion is NOT NULL DEFAULT false (a constant default is catalog-only on Postgres 11+), so every
-- stored draft reads as "written without the offer", which is true: the offer did not exist before this migration.
-- NO DATA IS WRITTEN HERE. Nothing is enabled for anybody until a BD does it on a member.
-- Deploy order: apply this BEFORE deploying the code (it selects the member columns on every draft read); the old code ignores them.
-- Rerun-safe: IF NOT EXISTS and the duplicate_object guard make a second run a no-op.
-- Rollback: 0076_sequence_payroll_conversion_offer_rollback.sql (deploy the code that no longer declares the columns first).
SET LOCAL lock_timeout = '3s';
--> statement-breakpoint
ALTER TABLE "sequence_member" ADD COLUMN IF NOT EXISTS "offer_payroll_conversion" boolean;
--> statement-breakpoint
ALTER TABLE "sequence_member" ADD COLUMN IF NOT EXISTS "offer_payroll_conversion_by_bd_id" uuid;
--> statement-breakpoint
ALTER TABLE "sequence_member" ADD COLUMN IF NOT EXISTS "offer_payroll_conversion_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "sequence_draft" ADD COLUMN IF NOT EXISTS "offer_payroll_conversion" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "sequence_draft" ADD COLUMN IF NOT EXISTS "offer_payroll_conversion_by_bd_id" uuid;
--> statement-breakpoint
ALTER TABLE "sequence_draft" ADD COLUMN IF NOT EXISTS "offer_payroll_conversion_at" timestamp with time zone;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "sequence_member" ADD CONSTRAINT "sequence_member_offer_payroll_conversion_by_bd_id_bd_id_fk" FOREIGN KEY ("offer_payroll_conversion_by_bd_id") REFERENCES "public"."bd"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "sequence_draft" ADD CONSTRAINT "sequence_draft_offer_payroll_conversion_by_bd_id_bd_id_fk" FOREIGN KEY ("offer_payroll_conversion_by_bd_id") REFERENCES "public"."bd"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
SET LOCAL lock_timeout = DEFAULT;
