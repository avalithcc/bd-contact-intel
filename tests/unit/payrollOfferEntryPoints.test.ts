/**
 * The three manual surfaces that can turn the payroll-conversion offer on, and the server reads behind them. There is no DOM
 * test runner here, so these read the source the same way the other markup guards do.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { buildPersonMessageInput } from "@/lib/outreach/personMessageInput";

const src = (p: string) => readFileSync(p, "utf8");
const DIALOG = "src/app/(app)/contacts/[id]/GenerateMessageDialog.tsx";
const REPLY = "src/app/(app)/contacts/[id]/ReplyDialog.tsx";
const CHOOSER = "src/app/(app)/outreach/GenerateMessageButton.tsx";

const baseArgs = {
  person: { firstName: "A", lastName: "B", jobTitle: null, roleGroup: null, industry: null, companyKey: null, company: null },
  connection: null,
  signalBodies: [],
  company: null,
  senderName: "S",
  language: "es" as const,
  channel: "email" as const,
};

test("the person prompt input is off when the flag is not given", () => {
  assert.equal(buildPersonMessageInput(baseArgs).mayOfferPayrollConversion, false);
});

test("the person prompt input is on when the flag is true", () => {
  assert.equal(buildPersonMessageInput({ ...baseArgs, mayOfferPayrollConversion: true }).mayOfferPayrollConversion, true);
});

test("GenerateMessageDialog renders the checkbox inside its form, between the selects and the draft", () => {
  const s = src(DIALOG);
  const form = s.indexOf("<form id={formId}");
  const box = s.indexOf("<PayrollConversionOffer");
  assert.ok(form !== -1 && box > form, "checkbox inside the form");
  assert.ok(box > s.indexOf('name="messageLanguage"'), "after Idioma");
  assert.ok(box < s.indexOf("<textarea"), "before the draft textarea");
});

test("ReplyDialog renders the checkbox inside the generate form", () => {
  const s = src(REPLY);
  const form = s.indexOf("<form action={genAction}");
  const box = s.indexOf("<PayrollConversionOffer");
  assert.ok(form !== -1 && box > form && box < s.indexOf("</form>", form));
});

test("the /outreach chooser puts the checkbox in the same form, above both language submit buttons", () => {
  const s = src(CHOOSER);
  const form = s.indexOf("<form action={submitWithLanguage}");
  const box = s.indexOf("<PayrollConversionOffer");
  const es = s.indexOf('value="es"');
  const en = s.indexOf('value="en"');
  assert.ok(form !== -1 && box > form && box < es && es < en && en < s.indexOf("</form>", form));
});

test("the checkbox starts unchecked and submits the strict field name and value", () => {
  const s = src("src/components/forms/PayrollConversionOffer.tsx");
  assert.match(s, /useState\(false\)/);
  assert.match(s, /name=\{PAYROLL_OFFER_FIELD\}/);
  assert.match(s, /value=\{PAYROLL_OFFER_ON\}/);
  assert.doesNotMatch(s, /defaultChecked/);
});

test("/outreach action and the person generator read the field from the submitted form", () => {
  assert.match(src("src/app/(app)/outreach/actions.ts"), /mayOfferPayrollConversion: readPayrollConversionOffer\(formData\)/);
  const person = src("src/lib/outreach/generatePersonMessage.ts");
  assert.match(person, /generateForRequest\(personId, parsePersonMessageForm\(formData, locale\), adSource\)/);
  assert.match(person, /^\s+mayOfferPayrollConversion,$/m);
});
