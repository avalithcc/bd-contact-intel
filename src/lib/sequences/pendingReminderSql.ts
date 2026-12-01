/**
 * "A pending step 2 reminder": a member in the sent state with no APPROVED reminder, whether or not the draft was ever
 * written (a missing step 2 draft yields a null approved_at on a left join). `sent` is the only state with a reminder
 * still pending: step 1 went out and step 2 has not.
 *
 * The ONE SQL definition, used by the Sequences list (pageQueries.ts) and the Follow-ups section
 * (pendingRemindersQuery.ts). stats.ts (toStatMember) states the same rule in TypeScript and the two change together.
 * `d2` must be a LEFT join on sequence_draft with step = 2.
 */
import { sql, type SQL } from "drizzle-orm";

export const pendingReminderSql = (memberAlias: string, step2DraftAlias: string): SQL =>
  sql`(${sql.raw(memberAlias)}.state = 'sent' and ${sql.raw(step2DraftAlias)}.approved_at is null)`;
