/**
 * The payroll-conversion offer is a per-draft commercial commitment, so the form field that turns it on is read strictly:
 * only the exact value the checkbox submits means on, everything else (absent, empty, "on", "false", a File) means off.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  PAYROLL_OFFER_FIELD,
  PAYROLL_OFFER_ON,
  parsePersonMessageForm,
  readPayrollConversionOffer,
} from "@/lib/outreach/personMessageForm";

const form = (entries: Record<string, string | Blob>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
};

test("an absent payroll field reads as off", () => {
  assert.equal(readPayrollConversionOffer(new FormData()), false);
});

test("the exact checkbox value reads as on", () => {
  assert.equal(readPayrollConversionOffer(form({ [PAYROLL_OFFER_FIELD]: PAYROLL_OFFER_ON })), true);
});

test("an unparsable payroll value reads as off", () => {
  for (const value of ["", "on", "false", "0", "TRUE", " true", "yes"]) {
    assert.equal(readPayrollConversionOffer(form({ [PAYROLL_OFFER_FIELD]: value })), false, value);
  }
  assert.equal(readPayrollConversionOffer(form({ [PAYROLL_OFFER_FIELD]: new Blob(["true"]) })), false);
});

test("the person form parser carries the payroll flag next to language and channel", () => {
  const on = parsePersonMessageForm(
    form({ messageLanguage: "pt", channel: "linkedin", [PAYROLL_OFFER_FIELD]: PAYROLL_OFFER_ON }),
    "es",
  );
  assert.deepEqual(on, { messageLanguage: "pt", channel: "linkedin", mayOfferPayrollConversion: true });
  const empty = parsePersonMessageForm(new FormData(), "en");
  assert.equal(empty.mayOfferPayrollConversion, false);
  assert.equal(empty.messageLanguage, "en");
});

test("the bulk path cannot enable the offer: its wrapper takes no flag and hard-codes false", () => {
  const person = readFileSync("src/lib/outreach/generatePersonMessage.ts", "utf8");
  const bulkWrapper = person.slice(person.indexOf("export async function generateBulkPersonOutreachMessage"));
  assert.match(bulkWrapper, /mayOfferPayrollConversion: false/);
  assert.doesNotMatch(bulkWrapper.split("{")[0], /mayOfferPayrollConversion|FormData/);
  const bulk = readFileSync("src/app/(app)/contacts/bulkMessageActions.ts", "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  assert.match(bulk, /generateBulkPersonOutreachMessage\(/);
  assert.doesNotMatch(bulk, /generatePersonOutreachMessage\b|FormData|PAYROLL_OFFER|mayOfferPayrollConversion/);
});
