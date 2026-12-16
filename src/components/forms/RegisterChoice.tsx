"use client";

import { useId, useState } from "react";
import type { GenerateMessageLabels } from "@/lib/outreach/messageLabels";
import { REGISTER_FIELD } from "@/lib/outreach/personMessageForm";
import type { MessageLanguage } from "@/lib/outreach/messageLanguage";
import type { SpanishRegister } from "@/lib/outreach/spanishRegisterRule";
import { fill } from "@/lib/sequences/viewText";

/**
 * "Registro" (openspec/changes/argentine-register/mockups/registro-voseo.html, state 6): the BD's per-message choice between writing
 * to a contact as "tú" (neutral) or as "vos". Sits right after "Idioma" and submits through the enclosing form's native FormData, like
 * the payroll checkbox beside it; the server reads it STRICTLY (readRegisterChoice).
 *
 * It starts on `defaultRegister`, which the page resolved from the person's OWN country (personRegisterDefault), so the select opens on
 * what the contact record says rather than on a guess made here. `language` hides it: the register is a Spanish-only question, so for
 * English and Portuguese the field is ABSENT, not disabled (state 5's rule, applied to the dialog). An absent field is harmless: the
 * server then resolves the register itself, and the prompt builder turns any non-Spanish language back into neutral.
 *
 * `variant="compact"` is the /outreach chooser, where the language is picked by the submit button AFTER this field is seen, so it cannot
 * hide on language and carries the short help instead.
 */
export function RegisterChoice({
  labels,
  variant,
  defaultRegister,
  personName,
  language,
  disabled = false,
}: {
  labels: GenerateMessageLabels;
  variant: "full" | "compact";
  defaultRegister: SpanishRegister;
  personName: string;
  language?: MessageLanguage;
  disabled?: boolean;
}) {
  const id = useId();
  const [register, setRegister] = useState<SpanishRegister>(defaultRegister);
  if (language !== undefined && language !== "es") return null;
  const help =
    variant === "compact"
      ? labels.generateMessageRegisterHelpShort
      : fill(defaultRegister === "voseo" ? labels.generateMessageRegisterHelpVoseo : labels.generateMessageRegisterHelpNeutral, { name: personName });
  return (
    <div className="field">
      <label className="label" htmlFor={id}>
        {labels.generateMessageRegisterLabel}
      </label>
      <select
        id={id}
        className="select"
        name={REGISTER_FIELD}
        value={register}
        onChange={(e) => setRegister(e.target.value === "voseo" ? "voseo" : "neutral")}
        disabled={disabled}
        aria-describedby={`${id}-help`}
      >
        <option value="voseo">{labels.generateMessageRegisterVoseo}</option>
        <option value="neutral">{labels.generateMessageRegisterNeutral}</option>
      </select>
      <span className="help" id={`${id}-help`}>
        {help}
      </span>
    </div>
  );
}
