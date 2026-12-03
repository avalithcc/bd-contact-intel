"use server";

/**
 * "Generar mensaje" on the `/contacts/[id]` record page (task 13.3, PR
 * 13c; email-first per owner direction 2026-09-26). Reuses the same
 * prompt/generator as `/outreach`'s generateOutreachMessage
 * (src/app/outreach/actions.ts), but builds the input from the unified
 * `person` record instead of the legacy `contact` table
 * (src/lib/outreach/personMessageInput.ts) — so it works for ANY person,
 * including a teammate-only Contact the calling BD has no
 * `person_bd_connection` row for. Never reads message content (R6): only
 * the calling BD's own connection counts/dates and the company's job-ad text
 * (job_posting descriptions) feed the prompt.
 */
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { person, personBdConnection } from "@/db/schema";
import { getCurrentBd } from "@/lib/queries";
import { getRecentEmailHistory } from "@/lib/outreach/queries";
import { getCompanyPostingsForKey } from "@/lib/hiring/queries";
import { fillCompanyPostingDescriptions } from "@/lib/hiring/postingDescriptionFill";
import { loadPostingNotes } from "@/lib/outreach/postingNotes";
import { signatureWillFollow } from "@/lib/signature/compose";
import { buildPersonMessageInput } from "@/lib/outreach/personMessageInput";
import { withEmailHistory } from "@/lib/outreach/emailHistory";
import { runGenerateOutreachMessage, type GenerateOutreachMessageResult } from "@/lib/outreach/generateMessage";
import type { RoleGroupKey } from "@/lib/roleGroups";
import type { Locale } from "@/lib/i18n/locales";
import { isMessageLanguage, type MessageLanguage } from "@/lib/outreach/messageLanguage";
import { isOutreachChannel, DEFAULT_OUTREACH_CHANNEL } from "@/lib/outreach/channel";

export type { GenerateOutreachMessageResult };

/**
 * Bound with (personId, locale) from the client (see QuickActions.tsx /
 * EmailForm), same convention as generateOutreachMessage — the
 * (prevState, formData) signature is what GenerateMessageButton's
 * useActionState expects; `messageLanguage` in formData picks the
 * generated message's actual language, independent of the UI locale.
 * `channel` in formData picks email vs linkedin (the dialog's "Canal"
 * select) — defaults to `email` (owner direction 2026-09-26: "The AI
 * message generator becomes email-first").
 */
export async function generatePersonOutreachMessageAction(
  personId: string,
  locale: Locale,
  _prevState: GenerateOutreachMessageResult | null,
  formData: FormData,
): Promise<GenerateOutreachMessageResult> {
  const me = await getCurrentBd();

  const rawMessageLanguage = formData.get("messageLanguage");
  const messageLanguage: MessageLanguage =
    typeof rawMessageLanguage === "string" && isMessageLanguage(rawMessageLanguage)
      ? rawMessageLanguage
      : locale;

  const rawChannel = formData.get("channel");
  const channel = typeof rawChannel === "string" && isOutreachChannel(rawChannel) ? rawChannel : DEFAULT_OUTREACH_CHANNEL;

  const [row] = await db.select().from(person).where(eq(person.id, personId));
  if (!row || row.mergedIntoId) return { ok: false, errorKey: "notFound" };

  const [connectionRow] = await db
    .select({
      connectedOn: personBdConnection.connectedOn,
      messageCount: personBdConnection.messageCount,
      reciprocal: personBdConnection.reciprocal,
      lastMessageAt: personBdConnection.lastMessageAt,
    })
    .from(personBdConnection)
    .where(and(eq(personBdConnection.personId, personId), eq(personBdConnection.bdId, me.id)));

  // Job-ad text for the prompt. fillCompanyPostingDescriptions, NOT readStoredPostingDescriptions: the manual path has no
  // prefill step (prefill only runs inside the auto run, for the companies it planned), so a stored-only read returns empty
  // notes for any company the auto run never touched. The fill's fetches run concurrently under a 4s timeout, so the worst
  // case here is about one 4s wait, and it persists what it fetched so the next draft pays nothing. loadPostingNotes swallows
  // every failure and returns [], so the ad text can never fail a draft.
  const companyKey = row.companyKey;
  const signalBodies = companyKey ? await loadPostingNotes(() => fillCompanyPostingDescriptions(companyKey)) : [];

  const company = row.companyKey ? await getCompanyPostingsForKey(row.companyKey) : null;

  const senderName = me.name?.trim() || "Cristian Civita";
  const senderTitle = senderName === "Cristian Civita" ? "COO de Avalith" : undefined;

  const built = buildPersonMessageInput({
    person: {
      firstName: row.firstName,
      lastName: row.lastName,
      jobTitle: row.jobTitle,
      roleGroup: (row.roleGroup ?? null) as RoleGroupKey | null,
      industry: row.industry,
      companyKey: row.companyKey,
      company: row.company,
    },
    connection: connectionRow ?? null,
    signalBodies,
    company,
    senderName,
    senderTitle,
    language: messageLanguage,
    channel,
  });
  // The signature is appended after generation on the one-off send path too (composeEmailBody), email only.
  // History is read HERE, not in buildPersonMessageInput (which has no DB access and never touches message content,
  // R6): the BD's OWN mailbox with this person only (bd_id = me.id), so a second mail is a follow-up, not another
  // cold one. The LinkedIn variant of the same pattern is outreach/actions.ts.
  // Read for either channel: prior email is context for a LinkedIn DM too.
  const history = await getRecentEmailHistory(me.id, personId);
  const input = { ...withEmailHistory(built, history), signatureFollows: channel === "email" && signatureWillFollow(me.signatureHtml) };

  return runGenerateOutreachMessage(input, history.length);
}
