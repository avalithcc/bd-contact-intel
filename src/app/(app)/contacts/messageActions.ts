"use server";

/**
 * "Generar mensaje" on the `/contacts/[id]` record page. The generator itself is src/lib/outreach/generatePersonMessage.ts (shared
 * with the bulk action); this file only picks the job-ad source.
 */
import { fillCompanyPostingDescriptions } from "@/lib/hiring/postingDescriptionFill";
import { generatePersonOutreachMessage, type GenerateOutreachMessageResult } from "@/lib/outreach/generatePersonMessage";
import type { Locale } from "@/lib/i18n/locales";

export type { GenerateOutreachMessageResult };

/**
 * Bound with (personId, locale) from the client (see QuickActions.tsx / EmailForm); the (prevState, formData) signature is what
 * GenerateMessageButton's useActionState expects. `messageLanguage` and `channel` in formData pick the language and email vs linkedin.
 *
 * Job-ad text comes from fillCompanyPostingDescriptions, NOT readStoredPostingDescriptions: this path has no prefill step (prefill only
 * runs inside the auto run and the bulk action, for the companies they planned), so a stored-only read returns empty notes for any
 * company they never touched. The fill's fetches run concurrently under a 4s timeout, so the worst case is about one 4s wait. What a
 * fetch SUCCEEDS at is persisted, so the next draft pays nothing for it; a posting whose board 404s or times out stores nothing and
 * is re-fetched on every click.
 */
export async function generatePersonOutreachMessageAction(
  personId: string,
  locale: Locale,
  _prevState: GenerateOutreachMessageResult | null,
  formData: FormData,
): Promise<GenerateOutreachMessageResult> {
  return generatePersonOutreachMessage(personId, locale, formData, (companyKey) => fillCompanyPostingDescriptions(companyKey));
}
