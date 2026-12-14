/**
 * The body half of the vendor-vocabulary rule. Measured 2026-11-17: 28 of 37 persisted bodies said "staff augmentation"
 * while only the subject was checked, so the rule was a request to the model and nothing more.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { bannedTermsInBody, SUBJECT_BANNED_PHRASES } from "@/lib/outreach/subjectRules";
import { bannedVocabularyReason, checkBodyVocabulary, parseBannedVocabularyReason } from "@/lib/sequences/approvalChecks";
import { appendFooter } from "@/lib/sequences/complianceFooter";
import { COMPLIANCE_CONFIG } from "@/lib/sequences/config";

const URL = `https://crm.example.test/api/unsubscribe?t=${"a".repeat(43)}`;
const footed = (message: string) => {
  const r = appendFooter(message, COMPLIANCE_CONFIG, "miami", "en", URL);
  assert.equal(r.status, "ok");
  return r.status === "ok" ? r.body : "";
};

describe("bannedTermsInBody", () => {
  it("finds the term that was measured in 28 live bodies, accents and case aside", () => {
    assert.deepEqual(bannedTermsInBody("Ofrecemos Staff Augmentation senior."), ["staff augmentation"]);
    assert.deepEqual(bannedTermsInBody("Tenemos una propuesta y un servicio de soluciones"), ["soluciones", "propuesta"]);
  });
  it("matches whole words only, so engineering vocabulary is not refused", () => {
    assert.deepEqual(bannedTermsInBody("We run microservices and a Data Solutionsmith team."), []);
    assert.deepEqual(bannedTermsInBody("Backend en Card y Fraud, sin pisar a RRHH"), []);
  });
});

describe("checkBodyVocabulary", () => {
  it("refuses a body with the term and names it in the reason", () => {
    const r = checkBodyVocabulary(footed("We do staff augmentation for you."), COMPLIANCE_CONFIG);
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(parseBannedVocabularyReason(r.reason), "staff augmentation");
  });
  it("does not read the compliance footer", () => {
    const footer = footed("Clean text").split("\n--\n")[1]!;
    const words = footer.toLowerCase();
    for (const term of SUBJECT_BANNED_PHRASES) assert.ok(!words.includes(term), `the real footer carries "${term}"`);
    // A footer that DID carry a term must still not refuse: simulate by checking the split, with a config whose address holds a term.
    const cfg = { ...COMPLIANCE_CONFIG, miami: { ...COMPLIANCE_CONFIG.miami!, postalAddress: `${COMPLIANCE_CONFIG.miami!.postalAddress} services` } };
    const r = appendFooter("Clean text", cfg, "miami", "en", URL);
    assert.equal(r.status, "ok");
    assert.deepEqual(checkBodyVocabulary(r.status === "ok" ? r.body : "", cfg), { ok: true });
  });
  it("passes a clean body and is stable on repeat calls", () => {
    const body = footed("Vi que tienen búsquedas abiertas de backend.");
    assert.deepEqual(checkBodyVocabulary(body, COMPLIANCE_CONFIG), { ok: true });
    assert.deepEqual(checkBodyVocabulary(body, COMPLIANCE_CONFIG), { ok: true });
  });
  it("checks the whole text when the footer was edited away", () => {
    const r = checkBodyVocabulary("nearshore squads, no footer", COMPLIANCE_CONFIG);
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(parseBannedVocabularyReason(r.reason), "squads, nearshore");
  });
  it("round-trips the reason", () => {
    assert.equal(parseBannedVocabularyReason(bannedVocabularyReason(["a", "b"])), "a, b");
    assert.equal(parseBannedVocabularyReason("missing_footer"), null);
  });
});

describe("the recipient's own company name is exempt from the body scan", () => {
  const body = "Hola Federico,\n\nLeí las búsquedas abiertas de ASSERT Solutions y me llamó la atención el foco en backend.";
  it("a body naming ASSERT Solutions is not refused for the word in the company's own name (the dead-end draft)", () => {
    assert.deepEqual(bannedTermsInBody(body), ["solutions"]);
    assert.deepEqual(bannedTermsInBody(body, ["ASSERT Solutions"]), []);
  });
  it("the same word used as vendor vocabulary elsewhere still fails, so the exemption is the name and not the term", () => {
    assert.deepEqual(bannedTermsInBody(`${body} Ofrecemos solutions a medida.`, ["ASSERT Solutions"]), ["solutions"]);
  });
  it("a company named exactly 'Soluciones' is NOT exempted: the name and the vendor word cannot be told apart", () => {
    assert.deepEqual(bannedTermsInBody("Trabajamos con Soluciones hace años", ["Soluciones"]), ["soluciones"]);
  });
  it("the no-argument call behaves exactly as before, and null or blank names change nothing", () => {
    assert.deepEqual(bannedTermsInBody("Ofrecemos Staff Augmentation senior."), ["staff augmentation"]);
    assert.deepEqual(bannedTermsInBody("Ofrecemos Staff Augmentation senior.", [null, undefined, "", "   "]), ["staff augmentation"]);
  });
  it("a name with regex metacharacters is exempted and does not throw", () => {
    assert.deepEqual(bannedTermsInBody("Vi que A+ Solutions (LATAM) abre roles.", ["A+ Solutions (LATAM)"]), []);
  });
  it("a banned term NEXT TO the name is still refused: only a hit inside the name is forgiven", () => {
    assert.deepEqual(bannedTermsInBody("la Acme Solutions propuesta", ["Acme Solutions"]), ["propuesta"]);
    assert.deepEqual(bannedTermsInBody("Acme Solutions nearshore", ["Acme Solutions"]), ["nearshore"]);
    assert.deepEqual(bannedTermsInBody("nearshore Acme Solutions", ["Acme Solutions"]), ["nearshore"]);
  });
  it("accepts either spelling when two names are supplied", () => {
    assert.deepEqual(bannedTermsInBody("Hablamos con Acme Services hoy", ["Acme Solutions", "Acme Services"]), []);
  });
  it("checkBodyVocabulary with the company clears a footed body that names it, and still refuses a real vendor term", () => {
    assert.equal(checkBodyVocabulary(footed("Leí las búsquedas de ASSERT Solutions."), COMPLIANCE_CONFIG).ok, false);
    assert.equal(checkBodyVocabulary(footed("Leí las búsquedas de ASSERT Solutions."), COMPLIANCE_CONFIG, ["ASSERT Solutions"]).ok, true);
    const r = checkBodyVocabulary(footed("Leí las búsquedas de ASSERT Solutions. Hacemos staff augmentation."), COMPLIANCE_CONFIG, ["ASSERT Solutions"]);
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(parseBannedVocabularyReason(r.reason), "staff augmentation");
  });
  it("planners do not mutate the supplied names: two calls with the same input agree", () => {
    const names = ["ASSERT Solutions"];
    const a = bannedTermsInBody(body, names);
    const b = bannedTermsInBody(body, names);
    assert.deepEqual(a, b);
    assert.deepEqual(names, ["ASSERT Solutions"]);
  });
});

/**
 * The defect the first version of the exemption shipped with, found by adversarial review before it was committed: the
 * name was removed as a RAW SUBSTRING, so a company name that is a fragment of a banned phrase deleted part of the
 * phrase and the scan then found nothing. That INVERTS the guard — it does not merely fail to refuse, it lets a body
 * carrying the exact vendor vocabulary this list exists to stop pass both the generation loop and approval, and be sent
 * to a prospect. Every case below returned [] before the fix and was verified by running the real function.
 *
 * Two things close it: whole-word removal on containsWord's own boundary, and a carve-out for a name that IS a word of
 * the banned vocabulary. The second costs exactly one production company ("Soluciones"), the same one the narrower
 * phrase-only carve-out already cost.
 */
describe("a company name that is part of the banned vocabulary cannot erase it", () => {
  const hidden: ReadonlyArray<readonly [string, string, string]> = [
    ["Staff", "Te propongo Staff Augmentation para el equipo.", "staff augmentation"],
    ["Service", "We do services for you.", "services"],
    ["Capacity", "We bring senior capacity to the team.", "senior capacity"],
    ["Senior", "Senior aporta senior capacity al equipo.", "senior capacity"],
    ["Augmentation", "Hacemos staff augmentation senior.", "staff augmentation"],
  ];
  for (const [name, text, term] of hidden) {
    it(`a company named "${name}" does not hide "${term}"`, () => {
      assert.deepEqual(bannedTermsInBody(text, [name]), [term]);
    });
  }

  it("a one or two letter name cannot erase the letters of three different terms at once", () => {
    const text = "Ofrecemos nearshore squads y soluciones.";
    assert.deepEqual(bannedTermsInBody(text), ["squads", "nearshore", "soluciones"]);
    assert.deepEqual(bannedTermsInBody(text, ["S"]), ["squads", "nearshore", "soluciones"]);
    assert.deepEqual(bannedTermsInBody(text, ["ar"]), ["squads", "nearshore", "soluciones"]);
  });

  it("the name still has to match as a whole word, not inside a longer one", () => {
    // "microservices" was always allowed (the body check is whole-word); removing the name must not change that, and a
    // name buried inside another token is not an occurrence of the name.
    assert.deepEqual(bannedTermsInBody("Trabajamos sobre microservices y colas.", ["Acme Solutions"]), []);
    assert.deepEqual(bannedTermsInBody("Hablamos de solutionsware interno.", ["Acme Solutions"]), []);
  });

  it("two consecutive occurrences of the name are both removed, not just the first", () => {
    // The trailing boundary is a lookahead for exactly this: with it consumed, the two hits would share the space
    // between them and the second one would survive the pass.
    assert.deepEqual(bannedTermsInBody("Acme Solutions Acme Solutions Acme Solutions", ["Acme Solutions"]), []);
  });

  it("whitespace inside the stored name does not have to match the body's", () => {
    assert.deepEqual(bannedTermsInBody("Leí las búsquedas de ASSERT Solutions.", ["ASSERT  Solutions"]), []);
    assert.deepEqual(bannedTermsInBody("Leí las búsquedas de ASSERT Solutions.", [" ASSERT Solutions "]), []);
  });

  it("punctuation on the name does not defeat the carve-out", () => {
    // The carve-out reads the name's punctuation-stripped WORDS. Comparing the whole name by equality let "Solutions."
    // slip past it and then erase a vendor "solutions." at the end of a sentence, which was never a company mention.
    for (const name of ["Solutions.", "Solutions!", " Soluciones, ", "Servicios."]) {
      const term = name.toLowerCase().includes("servicios") ? "servicios" : name.toLowerCase().includes("soluciones") ? "soluciones" : "solutions";
      assert.deepEqual(bannedTermsInBody(`Avalith ofrece ${term}.`, [name]), [term], name);
    }
  });

  it("a name made only of banned words is carved out however many words it has", () => {
    // The set holds the WORDS, so a two-word name of banned words needs no entry of its own.
    assert.deepEqual(bannedTermsInBody("Hacemos staff augmentation senior.", ["Staff Augmentation"]), ["staff augmentation"]);
    assert.deepEqual(bannedTermsInBody("We bring senior capacity.", ["Senior Capacity"]), ["senior capacity"]);
  });

  it("the name must match on BOTH edges, so a fragment of a banned word exempts nothing", () => {
    // The leading edge: "ervices" is not a word of "services", so it never matches and the term stays refused.
    assert.deepEqual(bannedTermsInBody("We sell services.", ["ervices"]), ["services"]);
    assert.deepEqual(bannedTermsInBody("We sell services.", ["service"]), ["services"]);
  });
});

/**
 * The SECOND leak adversarial review found, after whole-word removal had already replaced the raw substring: the name
 * was still removed from the text before scanning, so a banned PHRASE that merely STARTED or ENDED inside the name ran
 * past its boundary and vanished with it. "Acme Staff augmentation", for a company called "Acme Staff", came back
 * clean. Fixed by inverting the design - the phrase is found in the untouched text, and the name only decides whether
 * that one hit is forgiven - so a hit is exempt ONLY where it lies entirely inside an occurrence of the name.
 */
describe("a banned phrase that runs past the end of the company name is still refused", () => {
  const spanning: ReadonlyArray<readonly [string, string, string[]]> = [
    ["Acme Staff", "Acme Staff augmentation para el equipo", ["staff augmentation"]],
    ["Heritage Senior", "Heritage Senior capacity on the team", ["senior capacity"]],
    ["Augmentation Corp", "we do staff Augmentation Corp work", ["staff augmentation"]],
    ["Nearshore Staff", "Nearshore Staff augmentation today", ["staff augmentation", "nearshore"]],
  ];
  for (const [name, text, terms] of spanning) {
    it(`a company named "${name}" does not erase ${JSON.stringify(terms)}`, () => {
      assert.deepEqual(bannedTermsInBody(text, [name]), terms);
      // The same text with no exemption must find the same terms, or the case proves nothing.
      assert.deepEqual(bannedTermsInBody(text), terms);
    });
  }

  it("the name is still exempt where the hit really is inside it", () => {
    assert.deepEqual(bannedTermsInBody("Vi las búsquedas de Acme Solutions hoy", ["Acme Solutions"]), []);
    // And a company whose name merely CONTAINS a banned word keeps its exemption, which the alternative fix would have cost.
    assert.deepEqual(bannedTermsInBody("Vi las búsquedas de Senior Living Solutions hoy", ["Senior Living Solutions"]), []);
  });
});
