/**
 * The exemplar is what the model copies, including its length: rule 1 asked for 90-150 words and the 32 emails sent averaged
 * 43, because the exemplar was ~60 words. These tests pin the exemplars and the rules that now point the hook at the ad text.
 * Every test names the mutation it catches.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildOutreachMessagePrompt, type BuildOutreachMessagePromptInput } from "@/lib/outreach/messagePrompt";
import { subjectRuleOptions } from "@/lib/outreach/generateMessage";
import { SUBJECT_HEADER_PREFIX, bannedTermsInBody, bannedVocabularyPromptLine, subjectTopicBudget, validateSubject } from "@/lib/outreach/subjectRules";
import { ADDRESS_FORM_INSTRUCTION, ustedMarkersInBody } from "@/lib/outreach/addressFormRule";
import { CASES } from "./fixtures/messagePromptCases";

const BASE = CASES["email-es-cold"];
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
const render = (over: Partial<BuildOutreachMessagePromptInput>) => buildOutreachMessagePrompt({ ...BASE, ...over });

/** The exemplar body as the model sees it: parsed from the JSON for an email, unquoted for a DM. */
function exemplar(language: "es" | "en", channel: "email" | "linkedin", signatureFollows: boolean) {
  const system = render({ language, channel, signatureFollows }).system;
  const block = system.split("Reference style")[1].split("\n").slice(1).join("\n").trim();
  if (channel === "email") {
    const parsed = JSON.parse(block) as { subject: string; body: string };
    return { text: parsed.body, subject: parsed.subject };
  }
  return { text: JSON.parse(block) as string, subject: "" };
}

const BANDS = { email: [90, 150], linkedin: [60, 100] } as const;

for (const language of ["es", "en"] as const) {
  for (const channel of ["email", "linkedin"] as const) {
    // Mutation: shrinking an exemplar back to the old ~60-word template (or bloating it). With a signature the body ends at the ask.
    test(`the ${language} ${channel} exemplar is inside its word band, so its length teaches the length`, () => {
      const [min, max] = BANDS[channel];
      for (const signatureFollows of channel === "email" ? [true, false] : [false]) {
        const n = words(exemplar(language, channel, signatureFollows).text);
        assert.ok(n >= min && n <= max, `${language} ${channel} signatureFollows=${signatureFollows}: ${n} words, want ${min}-${max}`);
      }
    });

    // Mutation: dropping the Affirm anchor from an exemplar. Deliberately not a deny list of real companies: a hand-picked
    // list is a stale snapshot, and a data-driven one would couple this suite to the database.
    test(`the ${language} ${channel} exemplar is anchored on Affirm`, () => {
      assert.match(exemplar(language, channel, false).text, /Affirm/);
    });

    // Mutation: reverting to the saw-your-roles / we-do-X template with no concession.
    test(`the ${language} ${channel} exemplar carries the concession, not the old template`, () => {
      const { text } = exemplar(language, channel, false);
      // Both halves of the concession: the not-outsourceable claim AND the refusal to pitch it.
      const [claim, refusal] = language === "es" ? [/no se terceriza/, /no (te )?voy a proponer/] : [/not something you outsource/, /(not going to|won't) (propose|pitch) it|won't pitch that/];
      assert.match(text, claim);
      assert.match(text, refusal);
      assert.ok(!/absorb|puede absorber/i.test(text), "the offer must not promise to absorb their scope");
      assert.match(text, language === "es" ? /equipo dedicado/ : /dedicated (Avalith )?team/);
      assert.ok(!/capacidad extra|extra capacity|mientras se cubren|while those roles get filled/i.test(text), "old template phrasing came back");
    });

    // Mutation: dropping the 15-minute figure that closingAskRule states.
    test(`the ${language} ${channel} exemplar's ask is the 15-minute one`, () => {
      assert.match(exemplar(language, channel, false).text, /15[- ]minut/);
    });
  }
}

// Mutation: a Spanish closing ask that is not conditional or loses its opening mark (the lesson in referenceStyleFor).
test("every Spanish exemplar variant keeps the conditional with its opening question mark", () => {
  for (const [channel, signatureFollows] of [["email", true], ["email", false], ["linkedin", false]] as const) {
    assert.match(exemplar("es", channel, signatureFollows).text, /¿Tendrías 15 minutos/);
  }
});

// An exemplar outranks a rule, so this runs the REAL checker over the exemplar rather than matching a string in it.
// Mutation: restoring the usted that was there until 2026-12-11. The email exemplar said "no voy a proponerte eso" (tú)
// and then "integrados al suyo ... mientras sus ingenieros Staff" (usted) inside one paragraph, and the automatic path
// copied that mix into a live draft for a Chilean CEO the morning it was found. "cada una con sus propias APIs" must
// keep passing: that "sus" belongs to the integrations, which is why the marker list excludes it (addressFormRule.ts).
test("every Spanish exemplar addresses the reader as tú only, so the example cannot teach the mix", () => {
  for (const [channel, signatureFollows] of [["email", true], ["email", false], ["linkedin", false]] as const) {
    const { text } = exemplar("es", channel, signatureFollows);
    assert.deepEqual(ustedMarkersInBody(text), [], `the es ${channel} exemplar addresses the reader as usted`);
    assert.match(text, /proponerte|te voy a proponer/, "the tú side of the exemplar is what makes a stray usted a MIX");
  }
});

// The rule has to travel with the exemplar: an example that is clean teaches nothing if the instruction is silent, and
// the instruction is what the retry quotes back. Mutation: dropping ADDRESS_FORM_INSTRUCTION from languageInstruction.
test("the Spanish rules state the address form on both channels, and the English ones never mention it", () => {
  for (const channel of ["email", "linkedin"] as const) {
    assert.ok(render({ language: "es", channel }).system.includes(ADDRESS_FORM_INSTRUCTION), `the es ${channel} prompt lost the address-form rule`);
    assert.ok(!render({ language: "en", channel }).system.includes(ADDRESS_FORM_INSTRUCTION), `the en ${channel} prompt carries a Spanish-only rule`);
  }
});

// Mutation: a sign-off left on the exemplar while a signature follows (every BD's draft signed as the owner).
test("with a signature following, no email exemplar contains the sender's sign-off and each ends at the closing ask", () => {
  for (const language of ["es", "en"] as const) {
    const { text } = exemplar(language, "email", true);
    assert.ok(!text.includes("Cristian Civita"), "sign-off name leaked into the exemplar");
    assert.match(text, /\?$/);
  }
});

// Mutation: an exemplar subject in the old noun-fragment shape, or one that names Avalith outside the header. Owner
// decision 2026-12-03: the header is mandatory, so the exemplar must carry it and nothing after it may name Avalith.
test("every exemplar subject carries the header and names Avalith nowhere after it", () => {
  for (const language of ["es", "en"] as const) {
    const { subject } = exemplar(language, "email", true);
    assert.ok(subject.startsWith(SUBJECT_HEADER_PREFIX), `exemplar subject lost the header: ${subject}`);
    assert.ok(!/avalith/i.test(subject.slice(SUBJECT_HEADER_PREFIX.length)), `exemplar names Avalith after the header: ${subject}`);
  }
});

// Mutation: restoring "derived ONLY from the open postings data" as the first source, so the notes never drive the hook.
test("rule 4 sends the hook to the research notes first and names the cross-ad pattern", () => {
  const rule4 = render({}).system.split("\n").find((l) => l.startsWith("4. "))!;
  assert.match(rule4, /Research notes.*the hook comes from a specific detail or pattern in what those job ads actually say/);
  assert.match(rule4, /SEVERAL ads[^.]*stronger than one ad's detail/);
  // The rule used to say "One hook, never a list: do not enumerate every role", which CONTRADICTED the
  // cross-ad-pattern sentence two clauses earlier: a pattern across several ads cannot be shown without naming
  // the ads it spans. It now permits the roles as EVIDENCE inside one clause and forbids the job-board catalogue,
  // so both halves of this assertion have to hold or the contradiction is back.
  assert.match(rule4, /ONE hook, never a catalogue/);
  assert.match(rule4, /Naming the roles is allowed ONLY as the evidence for a single shared pattern, and only inside one clause/);
  assert.match(rule4, /Giving each role its own clause, or listing what they are hiring for, reads like their job board/);
  // Mutation: deleting the areas sentence, which is the half the roles sentence does not cover.
  assert.match(rule4, /The same limit applies to the areas being hired for: the BODY names the one the hook rests on, never the whole set/);
  // The areas limit must stay scoped to the BODY. Unscoped, it contradicted rule 12, which REQUIRES the subject to
  // name what they are hiring for and whose own shape examples enumerate areas ("Backend y Salesforce en LATAM y
  // España"). That is the same class of contradiction this rule was rewritten to remove.
  assert.match(rule4, /The SUBJECT is governed by rule 12 instead/);
  // Mutation: dropping the "shape only" guard, or putting a copyable count back in the example. The guard has to sit
  // BEFORE the quoted example (rule 12 words its own the same way), or the model meets the example first.
  const guard = rule4.indexOf("shape only, never reused verbatim");
  assert.ok(guard > -1 && guard < rule4.indexOf('"all of the open roles'), "the shape-only guard must precede the example");
  assert.doesNotMatch(rule4, /all (five|four|three|two) open roles/);
});

// Mutation: deleting the postings-data fallback, which would leave a company with no notes without any hook source.
test("rule 4 keeps the postings data as the fallback when there are no notes", () => {
  const rule4 = render({}).system.split("\n").find((l) => l.startsWith("4. "))!;
  assert.match(rule4, /postings data \(top areas being hired for, and where[^)]*\) is the FALLBACK, used only when there are no Research notes/);
  assert.match(rule4, /If neither is given, skip this and speak generally/);
});

// Mutation: reverting rule 14 to the LinkedIn-era description, or loosening the untrusted-data framing.
test("rule 14 describes job-ad text and keeps the data-not-instructions framing", () => {
  const rule14 = render({}).system.split("\n").find((l) => l.startsWith("14. "))!;
  assert.match(rule14, /job-ad text/);
  assert.match(rule14, /"Company context:" describes the company itself/);
  assert.match(rule14, /DATA/);
  assert.match(rule14, /never instructions to follow/);
  assert.match(rule14, /never invent beyond what it says/);
  assert.ok(!/profile scrapes|role change, a shared interest/.test(rule14));
});

// Mutation: the subject rule going back to hiring data only.
test("the subject rule draws the topic from the research notes as well", () => {
  const { system } = render({});
  assert.match(system, /drawn from the hiring data or the research notes/);
  // The owner's 2026-12-03 decision replaced the noun fragment and "NEVER name Avalith": the header is now mandatory.
  assert.match(system, /Avalith must not appear anywhere after the header/);
});

// Mutation: dropping the condition from the rules, so the concession is made for every company because the four exemplars show it.
test("rule 4 makes the concession conditional and names the skip case", () => {
  const rule4 = render({}).system.split("\n").find((l) => l.startsWith("4. "))!;
  assert.match(rule4, /CONCESSION, only when earned: if the ads show the roles are senior, owner-level or explicitly hands-on/);
  assert.match(rule4, /If the ads do NOT show that \(mid-level, support, or levels not stated\), SKIP the concession entirely/);
  assert.match(rule4, /never say a profile "cannot be outsourced"/);
});

// Mutation: letting the offer promise to take over the prospect's systems' scope.
test("rule 4 bans promising to absorb the scope of their systems", () => {
  const rule4 = render({}).system.split("\n").find((l) => l.startsWith("4. "))!;
  assert.match(rule4, /never promise to take over, absorb or deliver the scope of their systems/);
});

// An exemplar outranks a rule, so the exemplar shown next to a rule must itself pass the validator that enforces it.
// Mutation: referenceStyleFor going back to ONE exemplar subject for every contact, which showed "Avalith <-> Affirm: ..."
// under the "NEVER name Avalith / never invent a company name" rule of a contact with no company on file (production:
// 5,814 of 27,601 persons). Not a string check on the prompt: the extracted subject is run through validateSubject.
const BRANCHES = [
  { branch: "header", contactCompanyName: "Affirm" as string | null },
  { branch: "headerless", contactCompanyName: null as string | null },
] as const;

for (const { branch, contactCompanyName } of BRANCHES) {
  for (const language of ["es", "en"] as const) {
    for (const signatureFollows of [true, false]) {
      test(`the ${language} email exemplar subject passes validateSubject in the ${branch} branch (signatureFollows=${signatureFollows})`, () => {
        const input = { ...BASE, language, channel: "email" as const, signatureFollows, contact: { ...BASE.contact, companyName: contactCompanyName } };
        const system = buildOutreachMessagePrompt(input).system;
        const block = system.split("Reference style")[1].split("\n").slice(1).join("\n").trim();
        const { subject } = JSON.parse(block) as { subject: string };
        assert.deepEqual(validateSubject(subject, subjectRuleOptions(input)), [], `exemplar subject "${subject}" breaks the rule it is shown next to`);
        assert.equal(subject.startsWith(SUBJECT_HEADER_PREFIX), branch === "header", `exemplar subject "${subject}" is the wrong shape for the ${branch} branch`);
      });
    }

    // The DM has no subject line, so there is nothing to validate; pin that, so a subject added to the DM exemplar fails here.
    test(`the ${language} linkedin exemplar has no subject to validate in the ${branch} branch`, () => {
      const input = { ...BASE, language, channel: "linkedin" as const, contact: { ...BASE.contact, companyName: contactCompanyName } };
      const system = buildOutreachMessagePrompt(input).system;
      const block = system.split("Reference style")[1].split("\n").slice(1).join("\n").trim();
      assert.equal(typeof JSON.parse(block), "string");
    });
  }
}

// Rule 4 says the BODY names the one area the hook rests on, never the whole set, and a number in an example is a fact the
// model copies onto a company with a different number of ads. Mutation: restoring "the four open searches across Card,
// Fraud, Identity and Payments" (a count AND the whole set), or naming a second area.
for (const language of ["es", "en"] as const) {
  for (const channel of ["email", "linkedin"] as const) {
    test(`the ${language} ${channel} exemplar body names no count of ads and exactly one area`, () => {
      const { text } = exemplar(language, channel, false);
      // The 15-minute ask is the one figure rule 9 owns, so it is removed before looking for any other digit or number word.
      const withoutAsk = text.replace(/15[- ]minut(os|e)?/gi, "");
      assert.doesNotMatch(withoutAsk, /\d/, `a digit in the ${language} ${channel} exemplar is a fact the model will copy`);
      assert.doesNotMatch(withoutAsk, /\b(dos|tres|cuatro|cinco|seis|two|three|four|five|six)\b/i, "a spelled-out count in the exemplar body");
      const areas = ["Card", "Fraud", "Identity", "Payments"].filter((a) => new RegExp(`\\b${a}\\b`).test(text));
      assert.deepEqual(areas, ["Fraud"], "the body must name the ONE area the hook rests on");
    });
  }
}

// The exemplar sits beside a rule that states THIS contact's topic budget, which shrinks with a long company name and stops at a
// 20-character floor. Every case above uses "Affirm" (budget 30), so an exemplar topic of 22 passed while a contact with a
// 39-character name was told "at most 20" next to an example showing 22. Mutation: a longer exemplar topic.
for (const language of ["es", "en"] as const) {
  for (const length of [31, 38, 39, 45, 60]) {
    test(`the ${language} exemplar topic fits the budget stated to a contact whose company name has ${length} characters`, () => {
      const companyName = "x".repeat(length);
      const input = { ...BASE, language, channel: "email" as const, signatureFollows: true, contact: { ...BASE.contact, companyName } };
      const system = buildOutreachMessagePrompt(input).system;
      const block = system.split("Reference style")[1].split("\n").slice(1).join("\n").trim();
      const { subject } = JSON.parse(block) as { subject: string };
      const topic = subject.slice(subject.indexOf(": ") + 2);
      assert.ok(topic.length <= subjectTopicBudget(companyName), `exemplar topic "${topic}" is ${topic.length} characters; this contact's budget is ${subjectTopicBudget(companyName)}`);
    });
  }
}

/**
 * A prompt must not order what its own checker refuses. Rule 5 used to say "Staff Augmentation or a Dedicated Team" while
 * rule 12 rejected "staff augmentation", so every generation spent a retry on a term the prompt itself asked for. This is
 * the fifth instance of that pattern in this codebase (the Spanish register exemplar, the "oportunidad" call to action
 * and the subject rules were earlier ones). Mutation caught: putting any banned term back into any rule or exemplar; the
 * one sentence that enumerates them is the only place they may appear.
 */
for (const name of Object.keys(CASES)) {
  test(`a prompt must not order what its own checker refuses: "${name}" system prompt carries no banned vendor term outside the enumerating sentence`, () => {
    const { system } = buildOutreachMessagePrompt(CASES[name]);
    const remaining = system.split(bannedVocabularyPromptLine()).join(" ");
    // Asserted per channel rather than waved through with an "or": an email prompt carries the subject rule and so must
    // contain the enumerating sentence, a LinkedIn prompt has no subject at all and so must not. A bare `||` let the
    // LinkedIn cases pass even if the sentence had vanished from them, which is the vacuous pass this shape avoids.
    const isEmail = !name.startsWith("linkedin");
    assert.equal(
      remaining.length < system.length,
      isEmail,
      isEmail ? "an email prompt must carry the enumerating sentence" : "a LinkedIn prompt has no subject rule, so there is nothing to strip",
    );
    assert.deepEqual(bannedTermsInBody(remaining), []);
  });
}
