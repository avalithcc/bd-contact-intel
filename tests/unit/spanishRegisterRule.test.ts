/**
 * The tuteo/voseo register check (src/lib/outreach/spanishRegisterRule.ts).
 *
 * WHY THIS FILE EXISTS. The owner's voseo ban ("es muy muy informal eso. NO lo quiero en ningun correo saliente") was
 * written into the prompt and the glossary and CHECKED nowhere, and 5 of the 91 stored drafts carry a voseo form
 * anyway (scripts/measure/register-markers-in-stored-drafts.ts, 2026-12-14). The reverse direction is new: the owner
 * scoped voseo back on for Argentine contacts the same day.
 *
 * Two of these tests exist because the obvious implementations are wrong, and both were caught before shipping:
 * suffix matching on "-ás" refuses ordinary Spanish, and accent-stripping (what every other check in this folder does)
 * collapses the only difference -ar verbs have.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { wrongRegisterMarkersInBody, registerInstruction, VOSEO_MARKERS, TUTEO_MARKERS } from "@/lib/outreach/spanishRegisterRule";
import { COMPLIANCE_CONFIG, OPT_OUT_TEXTS_BY_LANGUAGE } from "@/lib/sequences/config";
import { appendFooter, splitFooter } from "@/lib/sequences/complianceFooter";

const VOSEO_BODY = "Hola Mariano, ¿cómo andás? Vi que en Lemon Cash tienen dos búsquedas abiertas. Si querés, te cuento cómo podés cubrirlas.";
const NEUTRAL_BODY = "Hola Mariano, ¿cómo estás? Vi que en Lemon Cash tienen dos búsquedas abiertas. Si quieres, te cuento cómo puedes cubrirlas.";

test("a voseo body is refused when the draft asked for neutral, and named back", () => {
  const found = wrongRegisterMarkersInBody(VOSEO_BODY, "neutral");
  assert.deepEqual(found, ["podés", "querés", "andás"]);
});

test("a neutral body is refused when the draft asked for voseo", () => {
  const found = wrongRegisterMarkersInBody(NEUTRAL_BODY, "voseo");
  assert.deepEqual(found, ["puedes", "quieres"]);
});

test("each body passes the register it was written in", () => {
  assert.deepEqual(wrongRegisterMarkersInBody(VOSEO_BODY, "voseo"), []);
  assert.deepEqual(wrongRegisterMarkersInBody(NEUTRAL_BODY, "neutral"), []);
});

test("a body with no second-person present indicative passes BOTH registers", () => {
  // This is the exemplar's own shape: `proponerte`, `al tuyo`, `tus ingenieros`, `¿Tendrías 15 minutos?` are identical
  // in tuteo and voseo, which is why the exemplar teaches neither and why the instruction had to carry the lesson.
  const neither = "Hola Gonzalo, no voy a proponerte eso. Un equipo integrado al tuyo podría avanzar mientras tus ingenieros Staff se concentran. ¿Tendrías 15 minutos la semana próxima?";
  assert.deepEqual(wrongRegisterMarkersInBody(neither, "neutral"), []);
  assert.deepEqual(wrongRegisterMarkersInBody(neither, "voseo"), []);
});

test("ordinary Spanish words ending in -ás are not voseo", () => {
  // The reason VOSEO_MARKERS is enumerated instead of matched by suffix. Every one of these belongs in a professional
  // email, and a "-ás" rule would have refused the draft.
  const trap = "Además, quizás no haya más que eso; el resto quedó atrás y detrás de otras prioridades, y jamás se usó. Ya estás al tanto.";
  assert.deepEqual(wrongRegisterMarkersInBody(trap, "neutral"), []);
});

test("estás, vas, das and ves are not markers in either direction", () => {
  const shared = "Ya estás al tanto, vas a ver que das con el equipo y ves la diferencia.";
  assert.deepEqual(wrongRegisterMarkersInBody(shared, "neutral"), []);
  assert.deepEqual(wrongRegisterMarkersInBody(shared, "voseo"), []);
});

test("the accent is the whole difference for -ar verbs, so it must survive the match", () => {
  // `normalizeSubject` would strip these to the same string. This is the one check in the folder that must not use it.
  assert.deepEqual(wrongRegisterMarkersInBody("Si buscás un equipo", "neutral"), ["buscás"]);
  assert.deepEqual(wrongRegisterMarkersInBody("Si buscas un equipo", "voseo"), ["buscas"]);
  assert.deepEqual(wrongRegisterMarkersInBody("Si buscás un equipo", "voseo"), []);
  assert.deepEqual(wrongRegisterMarkersInBody("Si buscas un equipo", "neutral"), []);
});

test("a marker inside a longer word is not a match", () => {
  assert.deepEqual(wrongRegisterMarkersInBody("contenés", "neutral"), []);
  assert.deepEqual(wrongRegisterMarkersInBody("mantienes", "voseo"), []);
});

test("the CURRENT footer carries no register marker, so a new voseo draft is not refused for its boilerplate", () => {
  // Built with the REAL producer, not a hand-written footer: a helper that assembles the input differently than
  // production hides exactly this kind of defect.
  const appended = appendFooter(VOSEO_BODY, COMPLIANCE_CONFIG, "mdp", "es", "https://crm.avalith.net/baja/abc");
  assert.equal(appended.status, "ok");
  const withFooter = appended.status === "ok" ? appended.body : "";
  assert.match(withFooter, /Para no recibir más correos/, "the real footer must be in there, or this test proves nothing");
  assert.deepEqual(wrongRegisterMarkersInBody(withFooter, "voseo"), []);
});

test("THE RETIRED footer DOES collide, and stored drafts still carry it", () => {
  // "Si prefieres no recibir más correos nuestros" is a retired opt-out sentence, and `prefieres` is a TUTEO marker.
  // Drafts written before the rewording still hold it, so at approval time a correct voseo body would be refused for
  // its own footer. Hence the split, which is why that line is load-bearing rather than tidy. The repo has been bitten
  // by exactly this before: a measure script stopped recognising 44 stored drafts when the sentence last changed.
  const retired = OPT_OUT_TEXTS_BY_LANGUAGE.es.find((t) => t.includes("prefieres"));
  assert.ok(retired, "the retired sentence this test is about has been deleted; delete the test or pick the new collision");

  const withOldFooter = `${VOSEO_BODY}\n\n--\n${COMPLIANCE_CONFIG.mdp!.postalAddress} · ${retired}`;
  assert.deepEqual(wrongRegisterMarkersInBody(withOldFooter, "voseo"), ["prefieres"], "the collision must be real, or this test is guarding nothing");

  const message = splitFooter(withOldFooter, COMPLIANCE_CONFIG)?.message ?? withOldFooter;
  assert.notEqual(message, withOldFooter, "splitFooter must actually find the footer, or the next assertion passes for the wrong reason");
  assert.deepEqual(wrongRegisterMarkersInBody(message, "voseo"), [], "with the footer split off, the same body passes");
});

test("the instruction is empty for neutral, so the neutral prompt stays byte-identical", () => {
  assert.equal(registerInstruction("neutral"), "");
  assert.match(registerInstruction("voseo"), /"vos"/);
});

test("the instruction names forms the check actually refuses", () => {
  // A sentence that promises the model something the checker does not enforce is how the subject rule drifted. Every
  // voseo form quoted in the instruction must be in VOSEO_MARKERS, and every tú form in TUTEO_MARKERS.
  const text = registerInstruction("voseo");
  for (const quoted of text.match(/"([a-záéíóúñ]+)"/g) ?? []) {
    const word = quoted.replaceAll('"', "");
    if (word === "vos" || word === "tú") continue;
    assert.ok(
      (VOSEO_MARKERS as readonly string[]).includes(word) || (TUTEO_MARKERS as readonly string[]).includes(word),
      `the instruction quotes "${word}" but no marker list carries it, so nothing enforces it`,
    );
  }
});

test("no form appears in both lists", () => {
  const both = (VOSEO_MARKERS as readonly string[]).filter((m) => (TUTEO_MARKERS as readonly string[]).includes(m));
  assert.deepEqual(both, []);
});

test("the PRONOUN is a marker, and the possessive is not", () => {
  // Spanish is pro-drop, so an explicit pronoun is the loud case. `tu`/`tuyo` are correct in BOTH registers, which is
  // why the usted guard needed no change for this feature - and why this check must keep accents: `tú` and `tu` are the
  // same string once diacritics are stripped.
  assert.deepEqual(wrongRegisterMarkersInBody("¿vos tenés tiempo?", "neutral"), ["vos", "tenés"]);
  assert.deepEqual(wrongRegisterMarkersInBody("¿tú tienes tiempo?", "voseo"), ["tú", "tienes"]);
  assert.deepEqual(wrongRegisterMarkersInBody("tu equipo y el tuyo", "voseo"), []);
  assert.deepEqual(wrongRegisterMarkersInBody("tu equipo y el tuyo", "neutral"), []);
});

test("vosotros does not match the vos pronoun", () => {
  // Word boundaries, not substrings. `decidís` IS flagged, and that is the documented vosotros collision: these
  // messages are written to one named reader, so vosotros has no reason to appear, and a refusal sends it to a human.
  assert.deepEqual(wrongRegisterMarkersInBody("vosotros decidís", "neutral"), ["decidís"]);
});
