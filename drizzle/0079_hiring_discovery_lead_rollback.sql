-- Rollback for drizzle/0079_hiring_discovery_lead.sql.
--
-- NOT part of the drizzle journal on purpose: inert until run by hand. Deploy the code that no longer writes hiring_discovery_lead BEFORE
-- running this. Dropping the table deletes every discovery lead and every dismissal for good; save them first if anyone worked them:
--   SELECT * FROM hiring_discovery_lead;
-- Also remove the journal entry (idx 79, tag 0079_hiring_discovery_lead), drizzle/meta/0079_snapshot.json and the
-- drizzle.__drizzle_migrations row for it.
SET LOCAL lock_timeout = '3s';
DROP TABLE IF EXISTS "hiring_discovery_lead";
SET LOCAL lock_timeout = DEFAULT;
