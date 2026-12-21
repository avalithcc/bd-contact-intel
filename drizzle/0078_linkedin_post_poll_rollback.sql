-- Rollback for drizzle/0078_linkedin_post_poll.sql.
--
-- NOT part of the drizzle journal on purpose: inert until run by hand. Deploy the code that no longer reads or writes
-- person_post_poll or records 'linkedin_post' signals BEFORE running this.
-- Dropping person_post_poll forgets when each person was last polled and any paid run still pending server-side (that run is billed
-- anyway and becomes unreadable by us). Dropping the index removes the dedupe, so a re-poll would then record a post twice.
-- The signals themselves are NOT deleted here (they are evidence a human may have read). To remove them too, after saving them:
--   SELECT id, person_id, data FROM signal WHERE source = 'linkedin_post';
--   DELETE FROM signal WHERE source = 'linkedin_post';
-- Also remove the journal entry (idx 78, tag 0078_linkedin_post_poll), drizzle/meta/0078_snapshot.json and the
-- drizzle.__drizzle_migrations row for it.
SET LOCAL lock_timeout = '3s';
DROP INDEX IF EXISTS "signal_linkedin_post_unique";
DROP TABLE IF EXISTS "person_post_poll";
SET LOCAL lock_timeout = DEFAULT;
