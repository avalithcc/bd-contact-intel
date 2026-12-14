/**
 * The per-person "Generar mensaje" generator, shared by the single-click server action (messageActions.ts) and the bulk one
 * (bulkMessageActions.ts). It lives here, not in the "use server" file, because every export there becomes a client-callable action
 * and `adSource` must not be one. Builds the input from the unified `person` record, never reads message content (R6): only the
 * calling BD's own connection counts/dates and the company's job-ad text feed the prompt.
 */
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { person, personBdConnection } from "@/db/schema";
import { getCurrentBd } from "@/lib/queries";
import { getRecentEmailHistory } from "@/lib/outreach/queries";
import { getCompanyPostingsForKey } from "@/lib/hiring/queries";
import { signatureWillFollow } from "@/lib/signature/compose";
import { buildPersonMessageInput } from "@/lib/outreach/personMessageInput";
import { withEmailHistory } from "@/lib/outreach/emailHistory";
import { runGenerateOutreachMessage, type GenerateOutreachMessageResult } from "@/lib/outreach/generateMessage";
import type { RoleGroupKey } from "@/lib/roleGroups";
import type { Locale } from "@/lib/i18n/locales";
import { DEFAULT_OUTREACH_CHANNEL } from "@/lib/outreach/channel";
import { parsePersonMessageForm, type PersonMessageRequest } from "@/lib/outreach/personMessageForm";
import type { PostingTextSource } from "@/lib/outreach/personNotes";
import { loadPersonNotesLive } from "@/lib/outreach/personNotesDb";
import { personRegisterDefault } from "@/lib/outreach/personRegister";

export type { GenerateOutreachMessageResult };

export async function generatePersonOutreachMessage(
  personId: string,
  locale: Locale,
  formData: FormData,
  adSource: PostingTextSource,
): Promise<GenerateOutreachMessageResult> {
  return generateForRequest(personId, parsePersonMessageForm(formData, locale), adSource);
}

/**
 * The bulk entry point. It takes no form and no offer flag, and passes `mayOfferPayrollConversion: false` itself, so bulk generation
 * cannot be switched into a commercial commitment by editing a caller: the offer is a one-message decision made in a dialog.
 * It carries no register either: `generateForRequest` resolves one from the person's own country when the request has none.
 */
export async function generateBulkPersonOutreachMessage(
  personId: string,
  locale: Locale,
  adSource: PostingTextSource,
): Promise<GenerateOutreachMessageResult> {
  return generateForRequest(
    personId,
    { messageLanguage: locale, channel: DEFAULT_OUTREACH_CHANNEL, mayOfferPayrollConversion: false },
    adSource,
  );
}

async function generateForRequest(
  personId: string,
  request: PersonMessageRequest,
  adSource: PostingTextSource,
): Promise<GenerateOutreachMessageResult> {
  const me = await getCurrentBd();
  const { messageLanguage, channel, mayOfferPayrollConversion } = request;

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

  const signalBodies = await loadPersonNotesLive({ personId, companyKey: row.companyKey }, adSource);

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
    mayOfferPayrollConversion,
    // The dialog's choice when it sent one; otherwise (bulk, a malformed form) the person's OWN country decides. Never the company's.
    register: request.register ?? personRegisterDefault(row.country),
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
