/** Thin DB layer for the Follow-ups reminders section: one statement, read-only. Touches `@/db`. */
import { db } from "@/db";
import { buildPendingRemindersQuery, toPendingReminderRows, type PendingReminderRow } from "./pendingRemindersQuery";

export async function listPendingRemindersBySequence(bdId: string): Promise<PendingReminderRow[]> {
  return toPendingReminderRows((await db.execute(buildPendingRemindersQuery(bdId))) as unknown as Record<string, unknown>[]);
}
