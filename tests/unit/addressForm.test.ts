/**
 * The Spanish address-form rule. Measured 2026-12-11 over the 44 Spanish drafts then stored: 30 addressed the reader as
 * tú, 0 as usted, 1 used both - and that one was written by the automatic path that morning and was already waiting in
 * the approval queue. The prompt had never said which second person to use.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { ADDRESS_FORM_INSTRUCTION, USTED_MARKERS, repairAddressForm, ustedMarkersInBody } from "@/lib/outreach/addressFormRule";
import { checkBodyAddressForm } from "@/lib/sequences/approvalChecks";
import { en } from "@/lib/i18n/dictionaries/en";
import { es } from "@/lib/i18n/dictionaries/es";
import { appendFooter } from "@/lib/sequences/complianceFooter";
import { COMPLIANCE_CONFIG } from "@/lib/sequences/config";

const URL = `https://crm.example.test/api/unsubscribe?t=${"a".repeat(43)}`;
const footed = (message: string) => {
  const r = appendFooter(message, COMPLIANCE_CONFIG, "miami", "es", URL);
  assert.equal(r.status, "ok");
  return r.status === "ok" ? r.body : "";
};

// The two sentences the 2026-12-11 draft actually carried, four lines apart. Kept verbatim because the pair is the
// whole point: the ONLY tú marker in that email was the verb "Tendrías" - no "tu", no "te" anywhere - so a check built
// on pronouns alone would have passed it. The usted side is what is detectable, and it is what this rule reads.
const SHIPPED_USTED = "En Avalith integramos ingenieros senior a equipos como el suyo, o armamos un equipo dedicado.";
const SHIPPED_TU = "¿Tendrías 15 minutos la semana próxima para conversar?";

describe("ustedMarkersInBody", () => {
  it("finds the possessive the 2026-12-11 draft shipped with", () => {
    assert.deepEqual(ustedMarkersInBody(`${SHIPPED_USTED}\n\n${SHIPPED_TU}`), ["suyo"]);
  });

  it('does not flag "ustedes", which is the ordinary plural of tú in Latin America', () => {
    // A first pass at this check counted a November draft as mixed for exactly this, and the draft was correct.
    // "usted" must not match inside "ustedes" either, which is what the whole-word boundary is for.
    assert.deepEqual(ustedMarkersInBody("Vi que ustedes tienen dos búsquedas abiertas y que te interesa el tema."), []);
  });

  it("does not flag the third person, which is not an address form", () => {
    assert.deepEqual(ustedMarkersInBody("La empresa y su CEO abrieron dos búsquedas; sus equipos crecen. Le escribí al CTO."), []);
    assert.deepEqual(ustedMarkersInBody("El rol tiene dueño técnico y la empresa puede esperar, porque quiere perfiles senior."), []);
    // The first-person conditional is spelled like the usted conditional, so it is deliberately out of the list.
    assert.deepEqual(ustedMarkersInBody("Yo podría mostrarte dos perfiles y tendría el equipo listo esta semana."), []);
  });

  it("ignores case and accents, and matches whole words", () => {
    assert.deepEqual(ustedMarkersInBody("Usted decide."), ["usted"]);
    assert.deepEqual(ustedMarkersInBody("Las búsquedas suyas y las nuestras."), ["suyas"]);
    assert.deepEqual(ustedMarkersInBody("Trabajamos con Rioja y con Suyoshi, sin pisar a nadie."), []);
  });

  it("is empty for a consistently tú body and for one that addresses nobody", () => {
    assert.deepEqual(ustedMarkersInBody("Vi tu búsqueda de backend y creo que te puede servir sumar manos."), []);
    assert.deepEqual(ustedMarkersInBody("Avalith integra ingenieros senior en equipos que ya están en marcha."), []);
  });

  it("returns the markers in list order, so the retry feedback is stable", () => {
    const found = ustedMarkersInBody("Usted y los equipos suyos, lo suyo y lo nuestro.");
    assert.deepEqual(found, ["usted", "suyo", "suyos"]);
    assert.ok(found.every((m) => (USTED_MARKERS as readonly string[]).includes(m)));
  });
});

describe("ADDRESS_FORM_INSTRUCTION", () => {
  it("names every marker the check refuses, so the model is told what will be rejected", () => {
    const text = ADDRESS_FORM_INSTRUCTION.toLowerCase();
    // Only the singular forms are quoted in the sentence; the plurals are the same word and would only add noise.
    for (const marker of ["usted", "suyo", "suya"]) assert.ok(text.includes(marker), `the instruction never mentions "${marker}"`);
    assert.ok(text.includes("tú"), "the instruction never names the form to use");
  });
});

describe("checkBodyAddressForm", () => {
  it("refuses a Spanish body that addresses the reader as usted", () => {
    const r = checkBodyAddressForm(footed(SHIPPED_USTED), "es", COMPLIANCE_CONFIG);
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.reason, "usted_address_form");
      assert.deepEqual(r.markers, ["suyo"]);
    }
  });

  it("reads the message and not the compliance footer", () => {
    // Proven against a footer that DOES carry a marker, so the pass is the splitter working, not the real footer
    // happening to be clean. The real one is asserted clean just below.
    const cfg = { ...COMPLIANCE_CONFIG, miami: { ...COMPLIANCE_CONFIG.miami!, postalAddress: `${COMPLIANCE_CONFIG.miami!.postalAddress}, a su entera disposición suya` } };
    const r = appendFooter("Vi tu búsqueda de backend.", cfg, "miami", "es", URL);
    assert.equal(r.status, "ok");
    assert.deepEqual(checkBodyAddressForm(r.status === "ok" ? r.body : "", "es", cfg), { ok: true });
    assert.deepEqual(ustedMarkersInBody(footed("Vi tu búsqueda.").split("\n--\n")[1]!), []);
  });

  it("checks the whole text when the footer was edited away", () => {
    const r = checkBodyAddressForm("Los equipos como el suyo, sin pie legal", "es", COMPLIANCE_CONFIG);
    assert.equal(r.ok, false);
  });

  it("judges only Spanish: English and an unstored language are left alone", () => {
    // "suyo" in an English body is not an address form, and a null language is the rows written before the column
    // existed - unknown is not evidence of a defect, the same rule the wrong-language check already follows.
    assert.deepEqual(checkBodyAddressForm(footed(SHIPPED_USTED), "en", COMPLIANCE_CONFIG), { ok: true });
    assert.deepEqual(checkBodyAddressForm(footed(SHIPPED_USTED), null, COMPLIANCE_CONFIG), { ok: true });
  });

  it("passes the clean Spanish body the same path writes most of the time", () => {
    assert.deepEqual(checkBodyAddressForm(footed("Vi tu búsqueda de backend y creo que te puede servir sumar manos."), "es", COMPLIANCE_CONFIG), { ok: true });
  });

  // The refusal is useless if it renders as the generic "no se pudo completar la acción": reasonText (SequenceDetailScreen)
  // looks the reason up in reviewErrors and falls back to `failed` for a key that is not there. Mutation: renaming the
  // reason on one side only. Both dictionaries are asserted because the es/en key sets are pinned to each other
  // elsewhere (sequencesGoLiveComposition), which catches a MISSING key but not one that resolves to nothing useful.
  it("has copy in both dictionaries, so the refusal does not render as the generic failure", () => {
    const reason: Extract<ReturnType<typeof checkBodyAddressForm>, { ok: false }>["reason"] = "usted_address_form";
    for (const dict of [es, en]) {
      const text = (dict.sequences.reviewErrors as Record<string, string>)[reason];
      assert.ok(text && text.length > 0, `no reviewErrors copy for ${reason}`);
      assert.notEqual(text, dict.sequences.reviewErrors.failed);
    }
    // The es side is internal CRM copy, so it is voseo, and it names the form to use rather than only the one to avoid.
    assert.match(es.sequences.reviewErrors.usted_address_form, /Cambiá/);
    assert.match(es.sequences.reviewErrors.usted_address_form, /tú/);
  });
});

/**
 * The repair, added 2026-12-11 at the owner's request: a check that can name the fix should apply it rather than hand
 * it back. Same call addSpanishOpeningMarks already makes for the missing "¿" — the substitution cannot change what the
 * sentence says. The line it exists for is the one the automatic path wrote that morning.
 */
describe("repairAddressForm", () => {
  it("fixes the possessive the live draft shipped with, leaving the rest of the sentence alone", () => {
    assert.equal(
      repairAddressForm(SHIPPED_USTED),
      "En Avalith integramos ingenieros senior a equipos como el tuyo, o armamos un equipo dedicado.",
    );
  });

  it("covers all four forms and keeps the capital of a sentence-initial one", () => {
    // Deliberately not "lo suyo": that is the idiom the repair must NOT touch, pinned in its own test below.
    assert.equal(repairAddressForm("el suyo, la suya, los suyos, las suyas"), "el tuyo, la tuya, los tuyos, las tuyas");
    assert.equal(repairAddressForm("Suyo es el equipo. Suyas son las vacantes."), "Tuyo es el equipo. Tuyas son las vacantes.");
  });

  it("clears the check it exists for, and is idempotent", () => {
    const once = repairAddressForm(`${SHIPPED_USTED}\n\n${SHIPPED_TU}`);
    assert.deepEqual(ustedMarkersInBody(once), []);
    assert.equal(repairAddressForm(once), once, "running it twice must not keep rewriting");
  });

  // The whole reason the refusal still exists. Dropping the pronoun leaves the verb in the wrong person, and
  // conjugating it is rewriting, not substituting - so this one still goes to a human with the message naming it.
  it("does NOT touch `usted`, so that draft is still refused rather than silently rewritten", () => {
    const body = "¿Tendría usted quince minutos la semana próxima?";
    assert.equal(repairAddressForm(body), body);
    assert.deepEqual(ustedMarkersInBody(repairAddressForm(body)), ["usted"]);
    const r = checkBodyAddressForm(footed(body), "es", COMPLIANCE_CONFIG);
    assert.equal(r.ok, false);
  });

  it("leaves words that merely contain the letters alone", () => {
    for (const text of ["Trabajamos con Suyoshi.", "El ensuyo no existe.", "supuesto, suyuntuy"]) {
      assert.equal(repairAddressForm(text), text, text);
    }
  });

  it("leaves a clean body byte-identical", () => {
    const clean = "Vi tu búsqueda de backend y creo que te puede servir sumar manos.";
    assert.equal(repairAddressForm(clean), clean);
  });
});

/**
 * The two defects an adversarial review found in the first version of the repair, before it ran against anything.
 * Both are here because neither was caught by any other guard: `normalizeSubject` lowercases, so the mojibake passed
 * the address-form check, and it preserved length, so the one-off script's equal-length guard passed too.
 */
describe("repairAddressForm, the cases review caught", () => {
  it("writes ALL CAPS as all caps, not as TuyO", () => {
    assert.equal(repairAddressForm("SUYO"), "TUYO");
    assert.equal(repairAddressForm("SUYAS son las vacantes"), "TUYAS son las vacantes");
    // The three casings together, so a fix to one cannot silently break another.
    assert.deepEqual(["suyo", "Suyo", "SUYO"].map(repairAddressForm), ["tuyo", "Tuyo", "TUYO"]);
  });

  it("leaves the idioms alone, so they stay a refusal instead of a silent guess", () => {
    // "lo suyo" is their own thing and "de suyo" is by its nature: neither addresses the reader, so rewriting them
    // changes what the sentence SAYS. The check still refuses both, which sends them to a human.
    for (const idiom of ["lo suyo es claro", "De suyo evidente", "respetamos lo suyo"]) {
      assert.equal(repairAddressForm(idiom), idiom, idiom);
      assert.deepEqual(ustedMarkersInBody(repairAddressForm(idiom)), ["suyo"], `${idiom} must stay refused`);
    }
    // And the address form is still repaired in the same sentence as an idiom.
    assert.equal(repairAddressForm("Lo suyo es el producto; el equipo suyo crece."), "Lo suyo es el producto; el equipo tuyo crece.");
  });
});
