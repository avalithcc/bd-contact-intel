-- Rollback for drizzle/0077_sequence_spanish_register.sql.
--
-- NOT part of the drizzle journal on purpose: inert until run by hand. Deploy the code that no longer declares the
-- draft_register / register columns BEFORE running this, or every Sequence screen selects columns that no longer exist.
-- After it, no member has a chosen register and nobody can tell which register each stored draft was written in - which
-- is what APPROVAL judges a draft against, so every past draft becomes unjudgeable. Save the record first:
--   SELECT id, draft_register, draft_register_by_bd_id, draft_register_at FROM sequence_member WHERE draft_register IS NOT NULL;
--   SELECT id, step, register FROM sequence_draft WHERE register <> 'neutral';
-- Also remove the journal entry (idx 77, tag 0077_sequence_spanish_register), drizzle/meta/0077_snapshot.json and the
-- drizzle.__drizzle_migrations row for it.
SET LOCAL lock_timeout = '3s';
ALTER TABLE "sequence_member" DROP CONSTRAINT IF EXISTS "sequence_member_draft_register_by_bd_id_bd_id_fk";
ALTER TABLE "sequence_member" DROP COLUMN IF EXISTS "draft_register_at";
ALTER TABLE "sequence_member" DROP COLUMN IF EXISTS "draft_register_by_bd_id";
ALTER TABLE "sequence_member" DROP COLUMN IF EXISTS "draft_register";
ALTER TABLE "sequence_draft" DROP COLUMN IF EXISTS "register";
SET LOCAL lock_timeout = DEFAULT;
