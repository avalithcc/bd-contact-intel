/**
 * Pure parsing of the manual "Generar mensaje" form. Kept free of `db` so the client dialogs can import the field name and the
 * server actions can share one reader.
 *
 * The payroll-conversion offer is a commercial commitment decided by the BD per message. It is read STRICTLY: only the exact value the
 * checkbox submits turns it on; a missing, empty or unexpected value is off, so a malformed request can never enable it.
 */
import type { Locale } from "@/lib/i18n/locales";
import { isMessageLanguage, type MessageLanguage } from "@/lib/outreach/messageLanguage";
import { isOutreachChannel, DEFAULT_OUTREACH_CHANNEL, type OutreachChannel } from "@/lib/outreach/channel";

export const PAYROLL_OFFER_FIELD = "offerPayrollConversion";
export const PAYROLL_OFFER_ON = "true";

export function readPayrollConversionOffer(formData: FormData): boolean {
  return formData.get(PAYROLL_OFFER_FIELD) === PAYROLL_OFFER_ON;
}

export interface PersonMessageRequest {
  messageLanguage: MessageLanguage;
  channel: OutreachChannel;
  mayOfferPayrollConversion: boolean;
}

export function parsePersonMessageForm(formData: FormData, locale: Locale): PersonMessageRequest {
  const rawLanguage = formData.get("messageLanguage");
  const rawChannel = formData.get("channel");
  return {
    messageLanguage: typeof rawLanguage === "string" && isMessageLanguage(rawLanguage) ? rawLanguage : locale,
    channel: typeof rawChannel === "string" && isOutreachChannel(rawChannel) ? rawChannel : DEFAULT_OUTREACH_CHANNEL,
    mayOfferPayrollConversion: readPayrollConversionOffer(formData),
  };
}
