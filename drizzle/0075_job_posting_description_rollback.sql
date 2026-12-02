-- Rollback for drizzle/0075_job_posting_description.sql.
--
-- NOT part of the drizzle journal on purpose: inert until run by hand. Deploy the code that no longer reads or writes
-- job_posting.description BEFORE running it. Dropping loses the stored descriptions; the next sync per ATS refills them.
-- Remove the journal entry (idx 75), drizzle/meta/0075_snapshot.json and the drizzle.__drizzle_migrations row.
SET LOCAL lock_timeout = '3s';
ALTER TABLE "job_posting" DROP COLUMN IF EXISTS "description";
SET LOCAL lock_timeout = DEFAULT;
