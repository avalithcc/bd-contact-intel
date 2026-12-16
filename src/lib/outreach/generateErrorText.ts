/**
 * The text of a failed generation: the dictionary entry for its key, with the refused period quoted back for `timeframeStated`
 * (mockup state 5). The fragments are accent-stripped and lowercased, as timeframeClaimsInBody returns them; that is acceptable for naming
 * a period to the BD, and mapping back to the original wording would be a guess. Type-only import: this runs in client components.
 */
import type { GenerateOutreachErrorKey } from "@/lib/outreach/generateMessage";
import { fillTemplate } from "@/lib/i18n/template";

export function generateErrorText(
  errors: Record<GenerateOutreachErrorKey, string>,
  result: { errorKey: GenerateOutreachErrorKey; timeframes?: readonly string[]; registerForms?: readonly string[] },
): string {
  const text = errors[result.errorKey];
  // The slot is filled even when no fragment travelled (the automatic path), so a raw "{period}" can never reach the screen.
  if (result.errorKey === "timeframeStated") return fillTemplate(text, { period: result.timeframes?.join(", ") || "?" });
  // Same guarantee for the register forms, and the same fallback. These keep their accents, unlike the periods above:
  // for this check the accent IS the difference between the two registers, so stripping it would print the wrong word.
  if (result.errorKey === "wrongRegister") return fillTemplate(text, { forms: result.registerForms?.join(", ") || "?" });
  return text;
}
