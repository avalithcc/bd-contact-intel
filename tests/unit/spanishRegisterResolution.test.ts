/**
 * Which contacts get voseo (src/lib/sequences/spanishRegister.ts).
 *
 * The owner's rule is "prendemos si el pais es ARG", and the whole value of this module is in what that rule REFUSES to
 * read. Each case below is a measured population of the 28.062 live persons as of 2026-12-14, so a change that looks
 * harmless has a number attached to it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { registerFor, registerPick, resolvedRegister } from "@/lib/sequences/spanishRegister";

test("the contact's OWN country decides: 3.004 contacts", () => {
  assert.equal(resolvedRegister("person_country", "AR"), "voseo");
  assert.equal(resolvedRegister("person_country", "MX"), "neutral");
});

test("an Argentine at a non-Argentine company still gets voseo: 523 contacts", () => {
  // The chain already resolves these on the person, not the employer, which is why the register rides on its answer.
  // A company-country rule would have written to all 523 in neutral, or in English.
  assert.equal(resolvedRegister("person_country", "AR"), "voseo");
});

test("NO link but the person's own decides voseo, whatever country it names", () => {
  // The 2.168 contacts with no own country at an Argentine company are the headline case: the company link resolves to
  // AR and must NOT turn on the register. The others are here because every one of them is about somewhere else -
  // a roster consensus, an employer's filing, a hiring market, a phone number.
  for (const reason of ["company_country", "roster_consensus", "posting_markets", "phone"] as const) {
    assert.equal(resolvedRegister(reason, "AR"), "neutral", `${reason} must not decide the register`);
  }
  assert.equal(resolvedRegister(null, "AR"), "neutral");
  assert.equal(resolvedRegister("person_country", null), "neutral");
});

test("a BD's choice wins over the resolution, and reports itself as chosen", () => {
  const argentine = { reason: "person_country" as const, iso: "AR" };
  assert.deepEqual(registerFor({ ...argentine, choice: "neutral" }), { register: "neutral", source: "chosen", baseline: "voseo" });

  const uruguayan = { reason: "person_country" as const, iso: "UY" };
  assert.deepEqual(registerFor({ ...uruguayan, choice: "voseo" }), { register: "voseo", source: "chosen", baseline: "neutral" });
});

test("junk in the choice column reads as nobody chose", () => {
  // Free text in the DB, the draft_language convention, so the parse is the boundary.
  for (const junk of ["", "VOSEO", "es-AR", "true", null, undefined]) {
    assert.equal(registerFor({ reason: "person_country", iso: "AR", choice: junk }).source, "resolved", `${JSON.stringify(junk)} was treated as a choice`);
  }
});

test("clicking the register the system already resolves CLEARS the override instead of storing it", () => {
  // The redundant-choice rule lives HERE and nowhere else, so one mutation can fail it. A second copy inside registerFor
  // would make the rule untestable, which is how the timeframe guard ended up unfalsifiable.
  const argentine = registerFor({ reason: "person_country", iso: "AR", choice: null });
  assert.deepEqual(registerPick(argentine, "voseo"), { kind: "noop" }, "clicking what is already on should not write");
  assert.deepEqual(registerPick(argentine, "neutral"), { kind: "set", register: "neutral" });

  const overridden = registerFor({ reason: "person_country", iso: "AR", choice: "neutral" });
  assert.deepEqual(registerPick(overridden, "voseo"), { kind: "reset" }, "clicking back to the resolved value clears the override");
});
