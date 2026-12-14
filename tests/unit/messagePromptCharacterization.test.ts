/**
 * Characterization test: pins, byte for byte, what buildOutreachMessagePrompt renders for the Spanish inputs the
 * live callers send (no `purpose`). The prompt is shared by five callers that generate the app's outreach
 * messages in production, and a regression there has no other test watching it.
 *
 * Goldens in tests/unit/fixtures/messagePromptGolden/ were re-captured on 2026-12-11 for an intentional,
 * owner-approved change to the SYSTEM prompt only: the Spanish ADDRESS FORM. Rule 2 now states it
 * (ADDRESS_FORM_INSTRUCTION, src/lib/outreach/addressFormRule.ts) and the Spanish EMAIL exemplar stops breaking it —
 * it said "no voy a proponerte eso" (tú) and then "integrados al suyo ... mientras sus ingenieros Staff" (usted)
 * inside one paragraph, so the one thing the prompt actually demonstrated was the mix. The automatic path copied it
 * into a live draft for a Chilean CEO that morning, found unapproved in the queue. Exactly two lines moved per email
 * golden (rule 2 and the exemplar) and one per LinkedIn golden (rule 2 only — that exemplar was already consistently
 * tú); `system` is the only field that changed in any of the five, every `prompt` is byte-identical, and no English
 * golden moved at all, which is the scope of a Spanish-only rule. The rule is also ENFORCED, not merely stated, at
 * generation and again at approval, and the exemplar is now run through the same checker by
 * tests/unit/messagePromptExemplars.test.ts rather than read.
 *
 * Previously re-captured on 2026-12-03 for an intentional, owner-approved change to the SYSTEM
 * prompt only: rule 4's "One hook, never a list: do not enumerate every role or every area" CONTRADICTED the
 * cross-ad-pattern sentence two clauses earlier in the SAME rule, which asks for "what they share, what they all
 * stress" and calls it stronger than one ad's detail. A pattern across several ads cannot be shown without naming the
 * ads it spans, so the rule at once demanded and forbade the strongest hook available. It now permits the roles as the
 * EVIDENCE for one shared pattern inside a single clause, and forbids the job-board catalogue (a clause per role, or a
 * list of what they are hiring for). Found by reading a real draft for a company whose five open ads all said
 * "hands-on": the draft named the five as proof of that pattern, which read well and broke the old wording.
 * The limit on AREAS is scoped to the BODY, and says so: unscoped, it contradicted rule 12, which REQUIRES the
 * subject to name what they are hiring for and whose own shape examples enumerate areas ("Backend y Salesforce en
 * LATAM y España"). The first draft of this very fix shipped that second contradiction and a review caught it.
 * The rule's shape example carries no count ("all of the open roles", not "all five"), because a digit in an
 * example is a fact the model can copy onto a company with three ads - the same lesson as the exemplars.
 * Re-captured AGAIN on 2026-12-03, same day, for a second intentional, owner-approved change to the SYSTEM prompt
 * only: the email subject is now "Avalith <-> {their company}: {topic}" in both languages. It REVERSES two of his earlier calls, the
 * 2026-11-17 noun fragment and "NEVER name Avalith in the subject", and he made it knowing that. Rule 12's subject section
 * states the mandatory header, the 30-character topic limit and "Avalith must not appear anywhere after the header", and the
 * Spanish exemplar's subject carries the header; the old shape examples were replaced. Only those lines moved
 * (verified per fixture: the three email goldens differ in nothing else; the two LinkedIn goldens have no subject and are
 * byte-identical, and every `prompt` is unchanged). The shape is also ENFORCED, not just requested: src/lib/outreach/subjectRules.ts.
 * Re-captured a THIRD time on 2026-12-03 for the exemplar body only: it enumerated "the four open searches across Card, Fraud,
 * Identity and Payments", the count and whole set rule 4 forbids and the model copies. It now names one area and no count.
 * One line of the system prompt moved per fixture (the Spanish exemplar body); every `prompt` is byte-identical.
 * Re-captured a FOURTH time on 2026-12-03 for the subject rule only: the topic limit and whole-line ceiling are computed from the
 * company name (subjectTopicBudget / subjectHeaderCeiling), so the length sentence now states the topic budget and says the whole subject "lands at 50 characters or fewer on its own" for Affirm (it was "never over 72"; the ceiling is a consequence of the topic limit, not a second rule); the
 * unreachable "company name is not on file" sentence left the header rule; the shape examples fit the 20-character floor.
 * Only the three email goldens moved, three lines each (the length line moved again afterwards, still within those three lines); the LinkedIn goldens and every `prompt` are byte-identical.
 * Re-captured 2026-12-14 for RULE 5 only, and this one is a defect, not a preference: the rule ordered "Staff Augmentation
 * or a Dedicated Team, senior-only" while rule 12, generated from SUBJECT_BANNED_PHRASES, rejects "staff augmentation".
 * The prompt was asking for the term its own checker refuses, so every generation could spend a retry on it. It now says
 * "in plain words, senior-only: a dedicated team on a defined workstream, or senior engineers embedded in their team",
 * the same wording rule 4 and the facts block already used. ALL FIVE goldens moved, one line each, LinkedIn included,
 * because rule 5 is in every system prompt; every `prompt` is byte-identical. Re-captured with
 * scripts/capture-message-prompt-goldens.ts. tests/unit/messagePromptExemplars.test.ts now asserts the rendered system
 * prompt carries no banned term outside the one sentence that enumerates them, so this cannot come back silently.
 * Re-captured 2026-12-14 for the FORM of the hook, the third change that day, after the rule 5 fix above and the
 * recipient-company vocabulary fix (acdcb901, which touched no prompt and so has no entry here). Measured over the 45
 * stored Spanish drafts: 18 of 41 openings started with a research verb ("Vi", "Leí", "Noté", "Revisé") and 25 of 41 named
 * the open roles in the first sentence, which reads as an analyst's report about the recipient. The hook itself is
 * unchanged and still comes from the job ads; only how it enters moved. The owner: "el gancho está bueno, pero no me gusta
 * la forma". Rule 4 lost "it shows the ads were read together", the very effect to avoid, and gained a FORM constraint.
 *
 * The exemplar's OPENING SENTENCE is now one of THREE variants per channel and language (EXEMPLAR_OPENINGS in
 * messagePrompt.ts), chosen by a deterministic string fold over the contact's first name, last name and company name
 * (exemplarOpeningIndex). Two rounds of review got it here: the first rewrite opened from the reader's situation but still
 * named the role and the Staff/Lead level in its opening clause, which rule 4's own new FORM text forbids; the second
 * showed that ONE fully worded exemplar is a template whatever it says, so the opening varies instead. No variant names a
 * role, a title or a level, and none says or implies the ads were read. The concession, the integrations/APIs evidence,
 * the offer and the ask stay byte-identical in every variant - the owner kept those himself - so what varies is the
 * lead-in, not the message. The concession sentence names its own subject ("Decidir sobre riesgo pide criterio de nivel
 * Staff o Lead") because an earlier "Lo delicado" took its antecedent from one opening and dangled after the other two.
 * The bridge no longer calls the prospect's integration work "repetitivo", and the repeated "frente"/"eso"/"manos" and the
 * ambiguous English "which" are gone.
 *
 * TWO lines moved per golden against the previous commit (rule 4 and the exemplar line); every `prompt` is byte-identical.
 * The goldens pin only the variant their own input selects (Ana|Gomez|Affirm, which picks index 2) and there is no English
 * golden at all, so tests/unit/messagePromptExemplars.test.ts loops every variant x channel x language instead. This was
 * the sixth time the exemplar taught what a rule did not want, after the register mix, the "oportunidad" ask, the
 * enumerated roles, the subject shape and rule 5 - and the seventh and eighth were caught inside this very change.
 * Re-captured once more for the exemplar subject only: the Spanish exemplar topic "Perfiles Staff en Card" (22 characters) became
 * "Roles Staff en Card" (19), so it fits the 20-character floor the rule beside it can state. One line moved in each email golden.
 * Previously re-captured on 2026-12-02 for an intentional, owner-approved change to the SYSTEM
 * prompt only: the four exemplars now teach the researched shape and the 90-150 / 60-100 word lengths, rule 4 takes the hook from the
 * research notes (postings data as fallback), rule 14 describes job-ad text, and the subject rule may draw on the notes. The five
 * `prompt` assertions are unchanged. Previously re-captured on 2026-12-01 for an intentional, owner-approved prompt
 * change: the history block NAMES ITS OWN CHANNEL. It said "Prior LinkedIn conversation" for every caller, but two of
 * the three pass EMAIL (getRecentEmailHistory, used by the contact record and by Sequences since 2026-12-01) and only
 * /outreach passes LinkedIn messages. A step 2 reminder — whose job is to follow up on a specific email — was being
 * told that email was a LinkedIn chat. `historySource` now travels with the messages (withEmailHistory sets it, so the
 * label cannot drift from the data) and `email-es-full` pins the email label. The empty branch also stopped naming a
 * channel it has no data for, and no longer tells a REMINDER it is "a first outreach", which contradicted the reminder
 * rule above it. `linkedin-es-full` is deliberately unchanged. Previously re-captured on 2026-11-20 for an intentional, owner-approved prompt
 * change: Spanish now REQUIRES the opening marks "¿" and "¡" on every channel, where the rule used to ban them, and
 * the exemplar's closing ask became the conditional "¿Tendrías 15 minutos...?". The ban was the cause of the missing
 * "¿" the owner reported on 2026-11-19; addSpanishOpeningMarks had been added to repair the output while this prompt
 * went on ordering the omission. Previously re-captured 2026-11-17 for an intentional, owner-approved prompt
 * change: the subject is now a NOUN FRAGMENT and the headline-shaped example was removed. The owner received
 * "Getnet abre backend y Salesforce en LATAM y España" and found it strange to read - a news bulletin about him
 * rather than a line written to him - and the first shape example was "Affirm suma backend en Card y Fraud", which
 * taught exactly that. Previously re-captured 2026-10-28 (sign-off removal with a signature, the first subject rule,
 * company-name absence instead of "unknown").
 * Do not regenerate them to make an unintended change pass: if this fails, the existing path moved.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { buildOutreachMessagePrompt } from "@/lib/outreach/messagePrompt";
import { CASES } from "./fixtures/messagePromptCases";

const golden = (name: string) =>
  JSON.parse(readFileSync(join("tests", "unit", "fixtures", "messagePromptGolden", `${name}.json`), "utf8")) as {
    system: string;
    prompt: string;
  };

for (const name of Object.keys(CASES)) {
  test(`existing Spanish caller "${name}" renders the pinned system and user prompt`, () => {
    const rendered = buildOutreachMessagePrompt(CASES[name]);
    const expected = golden(name);
    assert.equal(rendered.system, expected.system);
    assert.equal(rendered.prompt, expected.prompt);
  });
}

/**
 * A contact with no name at all. Production holds 232 of them (measured 2026-10-28, all with an email), and the old
 * code rendered `- First name: the contact` — a placeholder presented AS the name, which the model cannot tell apart
 * from a real one, so a draft could open "Hola the contact,". The two name lines are now dropped entirely instead of
 * being filled with a stand-in, because any sentinel ("unknown" included) has the same defect one word further on.
 * None of those contacts had reached a Sequence, so nothing went out; this keeps it that way.
 */
test("a contact with no name gets no name line, and no placeholder the model could echo", () => {
  const { prompt } = buildOutreachMessagePrompt({ ...CASES["email-es-cold"], contact: { ...CASES["email-es-cold"].contact, firstName: null, lastName: null } });
  assert.ok(!prompt.includes("the contact"), "the old placeholder must not survive anywhere in the prompt");
  assert.ok(!prompt.includes("- First name:"), "a name we do not have must be absent, not filled in");
  assert.ok(!prompt.includes("- Full name:"));
  assert.match(prompt, /- Name: not on file\. Open without a name in the greeting/);
  // The rest of the prompt is unchanged: the section it sits in still reads as a contact block.
  assert.match(prompt, /Contact:\n- Name: not on file[^\n]*\n- Position:/);
});

test("a contact with only a last name still gets both name lines, as before", () => {
  const { prompt } = buildOutreachMessagePrompt({ ...CASES["email-es-cold"], contact: { ...CASES["email-es-cold"].contact, firstName: null, lastName: "Piccolo" } });
  assert.match(prompt, /- First name: Piccolo\n- Full name: Piccolo\n/);
  assert.ok(!prompt.includes("not on file"));
});
