/**
 * The per-draft approval decision (approvalDecision.ts). Every input here is produced by the real check functions the approve()
 * transaction calls, never written by hand, so a check that stops being consumed shows up as a different decision.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkBodyAddressForm, checkBodyVocabulary, checkTimeframeStated, timeframeStatedReason } from "@/lib/sequences/approvalChecks";
import { draftRejectionReason, type DraftRejectionInput } from "@/lib/sequences/approvalDecision";
import { appendFooter } from "@/lib/sequences/complianceFooter";
import { complianceRefusal } from "@/lib/sequences/complianceGate";
import { COMPLIANCE_CONFIG } from "@/lib/sequences/config";
import { SUBJECT_BANNED_PHRASES } from "@/lib/outreach/subjectRules";

const URL = `https://crm.example.test/api/unsubscribe?t=${"a".repeat(43)}`;
const footed = (message: string) => {
  const r = appendFooter(message, COMPLIANCE_CONFIG, "mdp", "es", URL);
  assert.equal(r.status, "ok");
  return r.status === "ok" ? r.body : "";
};

// The same computation approve() does for one stored draft.
function inputFor(subject: string, body: string, over: Partial<DraftRejectionInput> = {}): DraftRejectionInput {
  return {
    step: 1,
    found: true,
    approvable: true,
    draft: { subject },
    bodyCheck: checkBodyVocabulary(body, COMPLIANCE_CONFIG, []),
    addressCheck: checkBodyAddressForm(body, "es", COMPLIANCE_CONFIG),
    timeframeCheck: checkTimeframeStated(subject, body, COMPLIANCE_CONFIG),
    refusal: complianceRefusal("mdp", body, COMPLIANCE_CONFIG, { draft: "es", today: "es" }),
    ...over,
  };
}

const CLEAN = footed("Hola Ana, después de unos meses pasan a tu nómina sin costo.");
const STATED = footed("Hola Ana, a los seis meses pasan a tu nómina sin costo.");
const USTED = footed("En Avalith integramos ingenieros senior a equipos como el suyo.");

describe("draftRejectionReason", () => {
  it("lets a clean stored draft through", () => {
    assert.equal(draftRejectionReason(inputFor("Perfiles senior", CLEAN)), null);
  });

  it("refuses a stored body that states a payroll period, with the reason the screen parses", () => {
    assert.equal(draftRejectionReason(inputFor("Perfiles senior", STATED)), timeframeStatedReason(["seis meses"]));
  });

  it("refuses a period stated only in the stored subject", () => {
    assert.equal(draftRejectionReason(inputFor("Nómina propia a los 6 meses", footed("Hola Ana."))), timeframeStatedReason(["6 meses"]));
  });

  it("refuses a stated period on a step 2 reminder too", () => {
    assert.equal(draftRejectionReason(inputFor("Re: Perfiles senior", STATED, { step: 2 })), timeframeStatedReason(["seis meses"]));
  });

  it("keeps the order: reply prefix, banned vocabulary, usted, timeframe, then the compliance refusal", () => {
    const banned = SUBJECT_BANNED_PHRASES[0];
    const bannedAndStated = footed(`Hola Ana, ${banned}. A los seis meses pasan a tu nómina.`);
    assert.equal(checkBodyVocabulary(bannedAndStated, COMPLIANCE_CONFIG, []).ok, false, "fixture trips the vocabulary check");
    assert.equal(draftRejectionReason(inputFor("Re: Perfiles", bannedAndStated)), "reply_prefix_subject");
    assert.match(draftRejectionReason(inputFor("Perfiles", bannedAndStated)) ?? "", /^banned_vocabulary:/);

    const ustedAndStated = footed("Equipos como el suyo. A los seis meses pasan a tu nómina.");
    assert.equal(checkBodyAddressForm(ustedAndStated, "es", COMPLIANCE_CONFIG).ok, false, "fixture trips the usted check");
    assert.equal(draftRejectionReason(inputFor("Perfiles", ustedAndStated)), "usted_address_form");
    assert.equal(draftRejectionReason(inputFor("Perfiles", USTED)), "usted_address_form");

    // A period stated in a body with no footer: the timeframe refusal wins over missing_footer.
    const noFooter = "Hola Ana, a los seis meses pasan a tu nómina.";
    assert.equal(complianceRefusal("mdp", noFooter, COMPLIANCE_CONFIG, { draft: "es", today: "es" }), "missing_footer");
    assert.equal(draftRejectionReason(inputFor("Perfiles", noFooter)), timeframeStatedReason(["seis meses"]));
    assert.equal(draftRejectionReason(inputFor("Perfiles", "Hola Ana, sin pie.")), "missing_footer");
  });

  it("answers membership and draft questions first", () => {
    assert.equal(draftRejectionReason(inputFor("x", STATED, { found: false })), "not_found");
    assert.equal(draftRejectionReason(inputFor("x", STATED, { approvable: false })), "not_approvable");
    assert.equal(draftRejectionReason(inputFor("x", STATED, { draft: null })), "no_draft");
  });

  it("never mutates its input and answers the same twice", () => {
    const input = Object.freeze(inputFor("Perfiles senior", STATED));
    const first = draftRejectionReason(input);
    assert.equal(draftRejectionReason(input), first);
    assert.deepEqual(input, inputFor("Perfiles senior", STATED));
  });
});
