-- Rollback for drizzle/0076_sequence_payroll_conversion_offer.sql.
--
-- NOT part of the drizzle journal on purpose: inert until run by hand. Deploy the code that no longer declares the
-- offer_payroll_conversion columns BEFORE running this, or every Sequence screen selects columns that no longer exist.
-- After it, no member has the offer enabled and nobody can tell which drafts were written with it. Save the record first:
--   SELECT id, offer_payroll_conversion, offer_payroll_conversion_by_bd_id, offer_payroll_conversion_at FROM sequence_member WHERE offer_payroll_conversion IS NOT NULL;
--   SELECT id, step, offer_payroll_conversion_by_bd_id, offer_payroll_conversion_at FROM sequence_draft WHERE offer_payroll_conversion;
-- Also remove the journal entry (idx 76, tag 0076_sequence_payroll_conversion_offer), drizzle/meta/0076_snapshot.json and the
-- drizzle.__drizzle_migrations row for it.
SET LOCAL lock_timeout = '3s';
ALTER TABLE "sequence_draft" DROP CONSTRAINT IF EXISTS "sequence_draft_offer_payroll_conversion_by_bd_id_bd_id_fk";
ALTER TABLE "sequence_draft" DROP COLUMN IF EXISTS "offer_payroll_conversion_at";
ALTER TABLE "sequence_draft" DROP COLUMN IF EXISTS "offer_payroll_conversion_by_bd_id";
ALTER TABLE "sequence_draft" DROP COLUMN IF EXISTS "offer_payroll_conversion";
ALTER TABLE "sequence_member" DROP CONSTRAINT IF EXISTS "sequence_member_offer_payroll_conversion_by_bd_id_bd_id_fk";
ALTER TABLE "sequence_member" DROP COLUMN IF EXISTS "offer_payroll_conversion_at";
ALTER TABLE "sequence_member" DROP COLUMN IF EXISTS "offer_payroll_conversion_by_bd_id";
ALTER TABLE "sequence_member" DROP COLUMN IF EXISTS "offer_payroll_conversion";
SET LOCAL lock_timeout = DEFAULT;
