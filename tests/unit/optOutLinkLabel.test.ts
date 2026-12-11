/**
 * The unsubscribe link rides on OPT_OUT_LINK_LABEL instead of a printed URL (owner request, 2026-12-11: the raw URL was
 * ~85 of the footer's ~220 characters and was what made it read as a mailing).
 *
 * Every test here guards a constraint that was found the hard way while designing it, not a preference. The round-trip
 * one is the point: footer -> HTML -> the text/plain alternative Gmail derives from that HTML -> the reply detector.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { htmlToOutboundText } from "@/lib/gmail/outboundText";
import { appendFooter, bodyHasFooter } from "@/lib/sequences/complianceFooter";
import { composeReleaseBody } from "@/lib/sequences/composeRelease";
import { ALL_OPT_OUT_TEXTS, COMPLIANCE_CONFIG, OPT_OUT_LINK_LABEL, OPT_OUT_TEXT, OPT_OUT_TEXTS_BY_LANGUAGE } from "@/lib/sequences/config";
import { detectOptOutPhrase } from "@/lib/sequences/optOutPhrases";
import type { AudienceLanguage, ComplianceAddress } from "@/lib/sequences/complianceAudience";

const URL = `https://crm.example.test/api/unsubscribe?t=${"a".repeat(43)}`;
const SIGNATURE = "<div>Someone<br>Avalith</div>";
const LANGUAGES: AudienceLanguage[] = ["es", "en"];
const ADDRESSES: ComplianceAddress[] = ["miami", "mdp"];

const footed = (language: AudienceLanguage, address: ComplianceAddress = "miami", message = "Message body.") => {
  const r = appendFooter(message, COMPLIANCE_CONFIG, address, language, URL);
  assert.equal(r.status, "ok");
  return r.status === "ok" ? r.body : "";
};
const html = (body: string) => {
  const c = composeReleaseBody(body, SIGNATURE, COMPLIANCE_CONFIG).content;
  assert.ok(c.bodyHtml, "a body with a signature must render as HTML");
  return c.bodyHtml!;
};

describe("the label itself", () => {
  // Constraint 1. htmlToOutboundText renders a labelled anchor as `label <href>`: anywhere but the end of the sentence,
  // the derived URL splits the sentence and the detector's verbatim strip stops matching it.
  it("is the last token of its own sentence, in every language", () => {
    for (const language of LANGUAGES) {
      assert.ok(OPT_OUT_TEXT[language].endsWith(OPT_OUT_LINK_LABEL[language]), `the ${language} sentence does not end on its label`);
    }
  });

  // Constraint 2. The label is what SURVIVES the strip, so it must not read as a fresh request on its own.
  it("is not a phrase the reply detector recognises", () => {
    for (const language of LANGUAGES) {
      assert.equal(detectOptOutPhrase(OPT_OUT_LINK_LABEL[language]), null, `the ${language} label trips the detector`);
    }
    // The words that were wanted first and cannot be used. If any of these stops tripping, the detector got WEAKER.
    for (const rejected of ["Darme de baja", "Desuscribirme", "Cancelar suscripción", "Unsubscribe", "Remove me"]) {
      assert.notEqual(detectOptOutPhrase(rejected), null, `"${rejected}" no longer trips the detector`);
    }
  });

  it("is still a sentence the send gate accepts, for every address", () => {
    for (const language of LANGUAGES) {
      for (const address of ADDRESSES) assert.ok(bodyHasFooter(footed(language, address), COMPLIANCE_CONFIG, address), `${language}/${address} fails the gate`);
      assert.ok(ALL_OPT_OUT_TEXTS.includes(OPT_OUT_TEXT[language]), "the current sentence must be in the strip list");
    }
  });
});

describe("the HTML part", () => {
  it("puts the link on the label and never prints the raw URL", () => {
    for (const language of LANGUAGES) {
      const out = html(footed(language));
      assert.ok(out.includes(`>${OPT_OUT_LINK_LABEL[language]}</a>`), `the ${language} label is not the anchor text`);
      assert.ok(out.includes(`href="${URL}"`), "the href must still be the real unsubscribe URL");
      assert.ok(!out.includes(`>${URL}</a>`), "the raw URL is still printed as the anchor text");
      // The URL appears exactly once, in the href. Printing it anywhere else is the thing being removed.
      assert.equal(out.split(URL).length - 1, 1, `the ${language} footer shows the URL more than once`);
    }
  });

  it("keeps printing the URL for a retired footer, which every draft generated before today still carries", () => {
    const retired = `Message body.\n\n--\n${COMPLIANCE_CONFIG.miami!.postalAddress} · Para no recibir más correos, usa el enlace o responde "baja". ${URL}`;
    const out = html(retired);
    assert.ok(out.includes(`>${URL}</a>`), "an unrecognised footer must still print a working mechanism");
    assert.ok(bodyHasFooter(retired, COMPLIANCE_CONFIG, "miami"), "the gate must still accept the retired sentence");
  });

  /**
   * Found by review before this shipped. A BD who saves a draft with a stray newline or space after the URL — an
   * ordinary textarea edit — made `endsWith` miss, and THAT draft alone went out with the raw URL printed while every
   * other one did not. The trailing whitespace is trimmed before the shape is matched, and the postal address must
   * survive the trim.
   */
  it("still hides the URL when the stored footer has trailing whitespace", () => {
    for (const trailing of [" ", "\n", "\n\n", "\t ", "\r\n"]) {
      const out = html(`${footed("es")}${trailing}`);
      assert.ok(out.includes(`>${OPT_OUT_LINK_LABEL.es}</a>`), `trailing ${JSON.stringify(trailing)} lost the label`);
      assert.ok(!out.includes(`>${URL}</a>`), `trailing ${JSON.stringify(trailing)} printed the raw URL`);
      assert.ok(out.includes(COMPLIANCE_CONFIG.miami!.postalAddress), `trailing ${JSON.stringify(trailing)} dropped the postal address`);
      assert.ok(out.includes(`href="${URL}"`), "the href must survive the trim");
    }
  });

  it("leaves the plain-text path untouched, where there is no anchor to put a label on", () => {
    const body = footed("es");
    assert.deepEqual(composeReleaseBody(body, null, COMPLIANCE_CONFIG).content, { body }, "a BD with no signature sends the body verbatim, URL included");
  });
});

describe("the text/plain alternative Gmail derives from the HTML", () => {
  // The whole reason the label has to sit last. A client without HTML sees this, and so does a reply that quotes it.
  it("still carries the URL, and the sentence survives verbatim so the detector strips it", () => {
    for (const language of LANGUAGES) {
      const derived = htmlToOutboundText(html(footed(language)));
      assert.ok(derived.includes(URL), `the ${language} derived text lost the unsubscribe URL`);
      assert.ok(derived.includes(OPT_OUT_TEXT[language]), `the ${language} sentence is no longer verbatim in the derived text`);
      assert.ok(derived.includes(COMPLIANCE_CONFIG.miami!.postalAddress), "the derived text lost the postal address");
    }
  });

  /**
   * Scoped deliberately to an UNQUOTED carry-back. `ownText` already drops every ">"-prefixed line and everything past
   * an Outlook boundary, so a normally quoted reply never reaches the phrase matching at all — a first version of this
   * test used "> " and passed for that reason, proving nothing. What the KNOWN_FOOTER_TEXT strip actually defends is
   * the reply those two filters miss: a client that carries our text back with no quote markers.
   */
  it("is not read as a fresh opt-out request when a reply carries it back unquoted", () => {
    for (const language of LANGUAGES) {
      const derived = htmlToOutboundText(html(footed(language)));
      const reply = `Gracias, lo miro la semana que viene.\n\n${derived}`;
      assert.equal(detectOptOutPhrase(reply), null, `a ${language} reply carrying our own footer raises a false opt-out`);
    }
  });

  it("would raise that false opt-out if the label were moved off the end of the sentence", () => {
    // The mutation this suite exists for, proven rather than asserted: with the URL inside the sentence the verbatim
    // strip misses, and the "baja" our own footer told them about reads as a fresh request. Built by splitting the real
    // sentence at its label, so it keeps tracking the configured wording instead of a copy of it.
    const label = OPT_OUT_LINK_LABEL.es;
    const moved = `${OPT_OUT_TEXT.es.slice(0, -label.length)}${URL} ${label}`;
    const broken = `${COMPLIANCE_CONFIG.miami!.postalAddress} · ${moved}`;
    assert.notEqual(detectOptOutPhrase(`Gracias.\n\n${broken}`), null, "the constraint this suite guards is no longer load-bearing");
  });
});

/**
 * The grouped export exists because a draft carries the wording it was GENERATED with. Reading only the current
 * sentence made scripts/measure/draft-language-mismatch.ts report 44 stored drafts as "unknown" the moment the
 * sentence changed — an instrument that would have said so with a straight face. Found by review.
 */
describe("OPT_OUT_TEXTS_BY_LANGUAGE", () => {
  it("holds every sentence ever sent in that language, current first", () => {
    for (const language of LANGUAGES) {
      assert.equal(OPT_OUT_TEXTS_BY_LANGUAGE[language][0], OPT_OUT_TEXT[language], `${language}: the current sentence must come first`);
      assert.ok(OPT_OUT_TEXTS_BY_LANGUAGE[language].length > 1, `${language}: the retired sentences are missing`);
    }
  });

  it("flattens to exactly ALL_OPT_OUT_TEXTS, so the gate and the detector cannot drift from it", () => {
    assert.deepEqual([...ALL_OPT_OUT_TEXTS].sort(), Object.values(OPT_OUT_TEXTS_BY_LANGUAGE).flat().sort());
  });

  it("keeps the two languages disjoint, or a footer would name both", () => {
    const es = new Set(OPT_OUT_TEXTS_BY_LANGUAGE.es);
    for (const sentence of OPT_OUT_TEXTS_BY_LANGUAGE.en) assert.ok(!es.has(sentence), `"${sentence.slice(0, 30)}" is in both languages`);
  });
});
