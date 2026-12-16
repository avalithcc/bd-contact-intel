/**
 * The register a ONE-OFF message (the contact record dialogs, the reply dialog, bulk generation) starts in, from the person's OWN
 * country alone. The sequence path has the full audience chain and a stored override; these doors have neither, only the person
 * row, so they ask the same question of the same field: `person.country`, never the company's (spanishRegister.ts explains why).
 *
 * Goes through `resolvedRegister` with reason "person_country" rather than comparing to "AR" here, so the one house rule
 * (VOSEO_ISO) stays in one place and a one-off message cannot disagree with a sequence draft about the same contact.
 */
import type { SpanishRegister } from "@/lib/outreach/spanishRegisterRule";
import { resolveCountry } from "@/lib/sequences/countryNames";
import { resolvedRegister } from "@/lib/sequences/spanishRegister";

export function personRegisterDefault(personCountry: string | null | undefined): SpanishRegister {
  const iso = personCountry?.trim() ? resolveCountry(personCountry) : null;
  return resolvedRegister("person_country", iso);
}
