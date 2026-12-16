/**
 * The per-draft approval decision (approvalDecision.ts). Every input here is produced by the real check functions the approve()
 * transaction calls, never written by hand, so a check that stops being consumed shows up as a different decision.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkRegister, checkBodyAddressForm, checkBodyVocabulary, checkTimeframeStated, timeframeStatedReason, wrongRegisterReason, parseWrongRegisterReason } from "@/lib/sequences/approvalChecks";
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

// The same computation approve() does for one stored draft. Every check is computed from the real helper on the real
// text, not stubbed: a helper that assembles the input differently than production hides a dropped column.
// `register` defaults to what sequence_draft.register defaults to, so an unspecified draft reads as neutral here too.
function inputFor(subject: string, body: string, over: Partial<DraftRejectionInput> = {}, register = "neutral"): DraftRejectionInput {
  return {
    step: 1,
    found: true,
    approvable: true,
    draft: { subject },
    bodyCheck: checkBodyVocabulary(body, COMPLIANCE_CONFIG, []),
    addressCheck: checkBodyAddressForm(body, "es", COMPLIANCE_CONFIG),
    registerCheck: checkRegister(body, "es", register, COMPLIANCE_CONFIG),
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

describe("the register refusal", () => {
it("a stored draft in the wrong register is REFUSED, and the reason names the forms", () => {
  // The half that makes generation's log-and-keep safe. Generation retries and then KEEPS a wrong register rather than
  // refusing, because on the automatic path a refusal permanently spends the company's hiring signal. That is only
  // defensible because this refuses the same body.
  const voseoBody = footed("Hola Mariano, ¿cómo andás? Si querés, te cuento cómo podés avanzar con el equipo.");
  const reason = draftRejectionReason(inputFor("Avalith <-> Lemon Cash: ingeniería", voseoBody, {}, "neutral"));
  assert.equal(reason, wrongRegisterReason(["podés", "querés", "andás"]));
  assert.equal(parseWrongRegisterReason(String(reason)), "podés, querés, andás");
});

it("the same body is APPROVED when the draft was written for voseo", () => {
  // Judged against the draft's OWN stored register, never the contact's country today.
  const voseoBody = footed("Hola Mariano, ¿cómo andás? Si querés, te cuento cómo podés avanzar con el equipo.");
  assert.equal(draftRejectionReason(inputFor("Avalith <-> Lemon Cash: ingeniería", voseoBody, {}, "voseo")), null);
});

it("a tuteo body is refused on a draft written for voseo", () => {
  const tuteoBody = footed("Hola Mariano, ¿cómo estás? Si quieres, te cuento cómo puedes avanzar con el equipo.");
  assert.equal(draftRejectionReason(inputFor("Avalith <-> Lemon Cash: ingeniería", tuteoBody, {}, "voseo")), wrongRegisterReason(["puedes", "quieres"]));
});

it("usted is named BEFORE a register mismatch when a body carries both", () => {
  // Order is behaviour: a BD sees one reason per member, and usted is the worse defect - wrong in either register.
  const both = footed("Hola Mariano, equipos como el suyo. ¿Usted querés avanzar?");
  assert.equal(draftRejectionReason(inputFor("Avalith <-> Lemon Cash: ingeniería", both, {}, "neutral")), "usted_address_form");
});

it("the footer alone never refuses a voseo draft", () => {
  // A retired opt-out sentence carries "prefieres", a tuteo marker, and 17 of the 91 stored drafts still hold it.
  const clean = footed("Hola Mariano, ¿cómo andás? Te cuento en dos líneas.");
  assert.equal(draftRejectionReason(inputFor("Avalith <-> Lemon Cash: ingeniería", clean, {}, "voseo")), null);
});
});
