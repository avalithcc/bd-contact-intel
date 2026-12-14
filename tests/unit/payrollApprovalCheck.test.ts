/**
 * The approval-time half of the payroll-offer period rule. Generation refuses what the MODEL wrote (generateMessage.ts); approval refuses
 * what is STORED, which a BD can have edited since and which the generator never saw. Both read the one rule, timeframeClaimsInBody.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { timeframeClaimsInBody } from "@/lib/outreach/payrollConversionRule";
import { checkTimeframeStated, parseTimeframeStatedReason, timeframeStatedReason } from "@/lib/sequences/approvalChecks";
import { appendFooter } from "@/lib/sequences/complianceFooter";
import { COMPLIANCE_CONFIG } from "@/lib/sequences/config";
import { en } from "@/lib/i18n/dictionaries/en";
import { es } from "@/lib/i18n/dictionaries/es";

const URL = `https://crm.example.test/api/unsubscribe?t=${"a".repeat(43)}`;
const footed = (message: string) => {
  const r = appendFooter(message, COMPLIANCE_CONFIG, "mdp", "es", URL);
  assert.equal(r.status, "ok");
  return r.status === "ok" ? r.body : "";
};
const STATED = "Hola Ana, a los seis meses pasan a tu nómina sin costo.";
const OPEN = "Hola Ana, después de unos meses pasan a tu nómina sin costo.";

describe("checkTimeframeStated", () => {
  it("refuses a stored body that states a period near the payroll cue and names the fragment", () => {
    const r = checkTimeframeStated("Perfiles senior", footed(STATED), COMPLIANCE_CONFIG);
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.deepEqual(r.fragments, ["seis meses"]);
      assert.equal(parseTimeframeStatedReason(r.reason), "seis meses");
    }
  });

  it("is the SAME rule generation applies: whatever timeframeClaimsInBody flags, approval refuses, with the same fragments", () => {
    for (const text of [STATED, "In 6 months they join your payroll.", "A los TRES meses pasan a tu nómina; luego, in 6 months they join your payroll."]) {
      const r = checkTimeframeStated("Asunto", footed(text), COMPLIANCE_CONFIG);
      assert.equal(r.ok, false);
      if (!r.ok) assert.deepEqual(r.fragments, timeframeClaimsInBody(text));
    }
  });

  it("passes a body that keeps the period open and one with a period nowhere near a payroll cue", () => {
    assert.deepEqual(checkTimeframeStated("Asunto", footed(OPEN), COMPLIANCE_CONFIG), { ok: true });
    assert.deepEqual(checkTimeframeStated("Asunto", footed("Hola Ana, tenemos 10 años de experiencia en fintech."), COMPLIANCE_CONFIG), { ok: true });
  });

  it("checks the subject too, as generation does", () => {
    const r = checkTimeframeStated("Nómina propia a los 6 meses", footed("Hola Ana."), COMPLIANCE_CONFIG);
    assert.equal(r.ok, false);
  });

  it("does not read the compliance footer", () => {
    const body = footed("Hola Ana, un gusto saludarte.");
    assert.deepEqual(checkTimeframeStated("Asunto", body, COMPLIANCE_CONFIG), { ok: true });
  });

  it("builds and parses its reason through one pair", () => {
    assert.equal(parseTimeframeStatedReason(timeframeStatedReason(["6 months", "seis meses"])), "6 months, seis meses");
    assert.equal(parseTimeframeStatedReason("banned_vocabulary:x"), null);
  });
});

describe("the refusal reaches the BD", () => {
  it("has internal-register copy in both dictionaries that names the period, so it never renders as the generic failure", () => {
    for (const dict of [es, en]) {
      const text = (dict.sequences.reviewErrors as Record<string, string>).timeframe_stated;
      assert.ok(text && text.includes("{period}"), "the copy has the period slot");
      assert.notEqual(text, dict.sequences.reviewErrors.failed);
    }
    assert.match(es.sequences.reviewErrors.timeframe_stated, /reescribí/);
  });

  it("is wired where approval decides, and the screen words the reason", () => {
    // The decision itself is tested through draftRejectionReason (approvalDecision.test.ts). What only a source match can pin is
    // that the transaction computes the check from the stored subject and body and hands it to that function.
    const approval = readFileSync("src/lib/sequences/approvalQueries.ts", "utf8");
    assert.match(approval, /const timeframeCheck = d \? checkTimeframeStated\(d\.subject, d\.body, COMPLIANCE_CONFIG\) : null;/);
    // registerCheck joined this list on 2026-12-14 (the Argentine voseo register) and sits between the address form and
    // the timeframe, which is the refusal ORDER a BD sees. Keep the names, not the count: the point is that each
    // computed check is handed over as itself rather than a stand-in.
    assert.match(approval, /draftRejectionReason\(\{[^}]*\bbodyCheck, addressCheck, registerCheck, timeframeCheck, refusal \}\)/, "each computed check is passed as itself, never a stand-in");
    assert.match(readFileSync("src/app/(app)/sequences/[id]/SequenceDetailScreen.tsx", "utf8"), /parseTimeframeStatedReason\(reason\)/);
  });
});

describe("nothing but a person enables the offer", () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []));

  it("outside the schema, only draftQueries and the payrollOffer record builder assign the offer columns anywhere in src (detailQueries only maps a row to the card's read-only field)", () => {
    const assigning = files("src").filter((f) => !f.startsWith("src/db/") && /\bofferPayrollConversion:/.test(readFileSync(f, "utf8"))).sort();
    assert.deepEqual(assigning, ["src/lib/sequences/detailQueries.ts", "src/lib/sequences/draftQueries.ts", "src/lib/sequences/payrollOffer.ts"]);
  });

  it("the member row is written by one owner-checked function, from a person's choice and the signed-in BD", () => {
    const q = readFileSync("src/lib/sequences/draftQueries.ts", "utf8");
    const setter = q.slice(q.indexOf("export async function setMemberOfferPayrollConversion"));
    const body = setter.slice(0, setter.indexOf("\n}\n"));
    assert.match(body, /loadFacts\(bdId, memberId\)/, "owner-checked read first");
    assert.match(body, /offerPayrollConversionByBdId: bdId/);
    assert.match(body, /\.update\(sequenceMember\)\.set\(record\)/, "the write itself");
    for (const f of ["releaseQueries.ts", "approvalQueries.ts", "seedQueries.ts"]) {
      assert.doesNotMatch(readFileSync(`src/lib/sequences/${f}`, "utf8"), /offerPayrollConversion/, f);
    }
  });
});
