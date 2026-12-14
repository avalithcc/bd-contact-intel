"use server";

import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { contact } from "@/db/schema";
import { getCurrentBd } from "@/lib/queries";
import { getCompanyPostingsForKey } from "@/lib/hiring/queries";
import { getRecentOutreachHistory, isLeadershipRoleGroup } from "@/lib/outreach/queries";
import { runGenerateOutreachMessage, type GenerateOutreachMessageResult } from "@/lib/outreach/generateMessage";
import type { RoleGroupKey } from "@/lib/roleGroups";
import type { Locale } from "@/lib/i18n/locales";
import { isMessageLanguage, type MessageLanguage } from "@/lib/outreach/messageLanguage";
import { legacyContactRegister } from "@/lib/outreach/legacyContactRegister";
import { readPayrollConversionOffer, readRegisterChoice } from "@/lib/outreach/personMessageForm";

export type { GenerateOutreachMessageResult };

/**
 * Generates one outreach LinkedIn DM for `contactId`, grounded in that
 * contact's real profile data and their company's real open IT postings —
 * see src/lib/outreach/messagePrompt.ts for the prompt itself. Scoped to the
 * signed-in BD via getCurrentBd()+bdId, same as every other contact read in
 * this app — a contactId belonging to another BD resolves to "not found",
 * never leaks another BD's data.
 *
 * Bound with (contactId, locale) from the client (see
 * GenerateMessageButton.tsx) so useActionState's (prevState, formData)
 * signature is all that's left for the form to supply. `locale` here is
 * only the UI-locale fallback: the actual message language comes from the
 * "messageLanguage" field the client submits (the inline language choice in
 * GenerateMessageButton), validated server-side against LOCALES and falling
 * back to `locale` if it's missing or invalid.
 */
export async function generateOutreachMessage(
  contactId: string,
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

  const row = await db.query.contact.findFirst({
    where: and(eq(contact.id, contactId), eq(contact.bdId, me.id)),
  });
  if (!row) return { ok: false, errorKey: "notFound" };

  const company = row.companyKey ? await getCompanyPostingsForKey(row.companyKey) : null;
  const history = await getRecentOutreachHistory(me.id, row.profileKey);

  // "Display name if the app has one, otherwise Cristian Civita, COO" — this
  // app's `bd.name` defaults to the email's local part at first sign-in (see
  // getCurrentBd in src/lib/queries.ts), so it's the closest thing to a
  // display name the app has. The COO title only applies to the fallback
  // identity; another BD's own name is used as-is, untitled.
  const senderName = me.name?.trim() || "Cristian Civita";
  const senderTitle = senderName === "Cristian Civita" ? "COO de Avalith" : undefined;

  return runGenerateOutreachMessage(
    {
      contact: {
        firstName: row.firstName,
        lastName: row.lastName,
        position: row.position,
        roleGroup: (row.roleGroup ?? null) as RoleGroupKey | null,
        isLeadership: isLeadershipRoleGroup(row.roleGroup),
        connectedOn: row.connectedOn,
        companyName: row.company,
      },
      company,
      history,
      senderName,
      senderTitle,
      language: messageLanguage,
      // /outreach is the LinkedIn-triage view (owner direction, 2026-09-26:
      // "BDs use LinkedIn only for the first touch") — email-channel
      // generation lives on the record page and the bulk action instead.
      channel: "linkedin",
      mayOfferPayrollConversion: readPayrollConversionOffer(formData),
      // The legacy `contact` table has no country column, so this door resolved to neutral for everybody until
      // legacyContactRegister went through person_id_map to the mapped person's own country. A form value still wins,
      // but no door renders the select yet, so in practice the resolution is what decides.
      //
      // THIS DOOR GENERATES FOR LINKEDIN, and on LinkedIn a register the model will not obey makes generation REFUSE
      // rather than log and keep, because a DM has no retry loop behind it and no approval gate. So turning the
      // register on here can make this button fail where it always produced something: only after the retry also came
      // back wrong, and the BD sees a reason and can press again. That is the trade the refusal was chosen for - a DM
      // is copied and sent by hand, with nothing downstream to catch it.
      register: readRegisterChoice(formData) ?? (await legacyContactRegister(contactId)),
    },
    history.length,
  );
}
