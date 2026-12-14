"use client";

import { useId, useState } from "react";
import { InfoIcon } from "@/components/icons";
import type { GenerateMessageLabels } from "@/lib/outreach/messageLabels";
import { PAYROLL_OFFER_FIELD, PAYROLL_OFFER_ON } from "@/lib/outreach/personMessageForm";

/**
 * "Ofrecer el pase a nómina, sin fee" (openspec/changes/payroll-conversion-offer/mockups/ofrecer-pase-a-nomina.html): the BD's
 * per-message decision to let a draft offer the payroll conversion. Always starts unchecked and its state is local, so reopening
 * a dialog or reshowing the /outreach chooser starts off again. It submits through the enclosing form's native FormData, so it
 * rides along with whichever submit button is pressed.
 *
 * `variant="compact"` is the /outreach chooser (mockup state 4: short help, no notice); `"full"` is the two dialogs (states 1-2).
 */
export function PayrollConversionOffer({
  labels,
  variant,
  disabled = false,
}: {
  labels: GenerateMessageLabels;
  variant: "full" | "compact";
  disabled?: boolean;
}) {
  const id = useId();
  const [checked, setChecked] = useState(false);
  return (
    <>
      <div className="field">
        <label className="check" htmlFor={id}>
          <input
            id={id}
            type="checkbox"
            name={PAYROLL_OFFER_FIELD}
            value={PAYROLL_OFFER_ON}
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
            disabled={disabled}
            aria-describedby={`${id}-help`}
          />{" "}
          <span>{labels.payrollOfferLabel}</span>
          {checked && <span className="badge badge-info">{labels.payrollOfferEnabledBadge}</span>}
        </label>
        <span className="help" id={`${id}-help`}>
          {variant === "full" ? labels.payrollOfferHelp : labels.payrollOfferHelpShort}
        </span>
      </div>
      {variant === "full" && checked && (
        <div className="alert alert-info" role="status">
          <InfoIcon className="icon" />
          <div>
            {labels.payrollOfferNoticeLead}
            <strong>{labels.payrollOfferNoticeEmphasis}</strong>
            {labels.payrollOfferNoticeTail}
          </div>
        </div>
      )}
    </>
  );
}
