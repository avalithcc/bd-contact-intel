/**
 * Three defects of the outreach prompt, measured in production on 2026-10-28:
 * (1) every email was double-signed (body sign-off + the BD's appended signature), (2) every subject was one template
 * describing what WE sell, (3) four subjects sold Avalith to Avalith because the prompt never learned the recipient's
 * company name. Each test names the mutation it catches.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { closingTextFor } from "@/lib/outreach/closingRule";
import { buildOutreachMessagePrompt, type BuildOutreachMessagePromptInput } from "@/lib/outreach/messagePrompt";
import { SUBJECT_HEADER_PREFIX, SUBJECT_NO_HEADER_MAX_CHARS, subjectHeaderCeiling, subjectTopicBudget, validateSubject } from "@/lib/outreach/subjectRules";
import { buildSequenceDraftInput } from "@/lib/sequences/draftInput";
import { signatureWillFollow } from "@/lib/signature/compose";
import { CASES } from "./fixtures/messagePromptCases";

const EMAIL = CASES["email-es-cold"];
const SIGN_OFF_LINE = "Cristian Civita, COO de Avalith";
const exemplarBody = (system: string) => system.slice(system.indexOf("Reference style"));
/**
 * One numbered rule, INCLUDING its indented continuation lines: rules 12 and 13 both carry `   - ` sub-bullets, so a
 * one-line `find` silently returned just the lead-in and every assertion about a sub-bullet passed vacuously.
 */
const rule = (system: string, n: number) => {
  const lines = system.split("\n");
  const start = lines.findIndex((l) => l.startsWith(`${n}. `));
  if (start === -1) return "";
  const end = lines.findIndex((l, i) => i > start && /^\d+\. /.test(l));
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
};

test("email with signatureFollows: rule 11 requires the closing, forbids a name line, and the exemplar ends at the closing", () => {
  const { system } = buildOutreachMessagePrompt({ ...EMAIL, signatureFollows: true });
  assert.ok(rule(system, 11).includes(closingTextFor("es")), "rule 11 must carry the closing text from CLOSING_LINES");
  assert.match(rule(system, 11), /Do NOT write any closing name, title or company line/);
  assert.doesNotMatch(rule(system, 11), /Do NOT sign off|do not add a closing salutation/);
  assert.ok(!rule(system, 11).includes(SIGN_OFF_LINE), "rule 11 must not hand the model a name line to write");
  assert.ok(!exemplarBody(system).includes(SIGN_OFF_LINE), "the exemplar must not end with a sender name line");
  assert.match(exemplarBody(system), /en alguna oportunidad\?\\n\\nQuedo a la espera de tu respuesta\.\\n\\nSaludos,"\}/);
  assert.match(rule(system, 12), /ending with the closing salutation\./);
  // Mutation caught: leaving rule 11 or the exemplar on the sign-off path while the flag is on.
});

test("email with signatureFollows in English: the English exemplar also ends at the English closing", () => {
  const { system } = buildOutreachMessagePrompt({ ...EMAIL, language: "en", senderTitle: "COO at Avalith", signatureFollows: true });
  assert.ok(!exemplarBody(system).includes("Cristian Civita, COO at Avalith"));
  assert.match(exemplarBody(system), /make sense\?\\n\\nLooking forward to hearing from you\.\\n\\nBest regards,"\}/);
  // Mutation caught: only the Spanish exemplar threaded with the flag.
});

for (const flag of [false, undefined]) {
  test(`email with signatureFollows ${flag === undefined ? "absent" : "false"}: rule 11 and the exemplar keep the sign-off`, () => {
    const { system } = buildOutreachMessagePrompt({ ...EMAIL, signatureFollows: flag });
    assert.ok(rule(system, 11).includes(closingTextFor("es")), "rule 11 must carry the closing text from CLOSING_LINES");
    assert.ok(rule(system, 11).endsWith(`sign off with the sender's name only: "${SIGN_OFF_LINE}".`), "the name follows the closing");
    assert.match(exemplarBody(system), /Saludos,\\n\\nCristian Civita, COO de Avalith"\}/);
    assert.match(rule(system, 12), /ending with the sender's name after the closing salutation\./);
    // Mutation caught: defaulting the flag to true, or dropping the sign-off for every email.
  });
}

test("signatureFollows on a LinkedIn DM renders exactly what the LinkedIn default renders", () => {
  for (const name of ["linkedin-es-cold", "linkedin-es-full"]) {
    const base = CASES[name];
    assert.deepEqual(buildOutreachMessagePrompt({ ...base, signatureFollows: true }), buildOutreachMessagePrompt(base));
  }
  const { system } = buildOutreachMessagePrompt({ ...CASES["linkedin-es-cold"], signatureFollows: true });
  assert.match(rule(system, 11), /Sign off with the sender's name only/);
  // Mutation caught: honouring the flag on a channel that never gets a signature appended.
});

test("the planner-style call is pure: the same input rendered twice gives the same prompt and the input is untouched", () => {
  const input: BuildOutreachMessagePromptInput = { ...EMAIL, signatureFollows: true, notes: ["a note"] };
  const before = JSON.stringify(input);
  assert.deepEqual(buildOutreachMessagePrompt(input), buildOutreachMessagePrompt(input));
  assert.equal(JSON.stringify(input), before);
});

test("no company name and no postings: no Company line, no 'unknown' token, and Avalith's name is barred as the recipient's", () => {
  const input: BuildOutreachMessagePromptInput = { ...EMAIL, contact: { ...EMAIL.contact, companyName: null }, company: null };
  const { prompt } = buildOutreachMessagePrompt(input);
  assert.ok(!/^Company:/m.test(prompt), "a company we do not know must be absent, not a stand-in");
  assert.match(prompt, /company name is not on file/);
  assert.match(prompt, /never use Avalith's own name as if it were the recipient's company/);
  // Scoped to the hiring block on purpose. Asserting no "unknown" over the WHOLE prompt passed only because this
  // fixture fills position and connectedOn — those lines print their own "unknown" and are unrelated to this fix, so
  // the broad version would fail for the wrong reason the day a fixture drops a position.
  const block = prompt.slice(prompt.indexOf("Company hiring signal:"), prompt.indexOf("No prior LinkedIn conversation"));
  assert.ok(block.length > 0, "the hiring block moved: this test can no longer see it");
  assert.ok(!/unknown/i.test(block), "no sentinel the model could echo as a company name");
  // Mutation caught: restoring `?? "unknown"`, or emitting an empty `Company:` line.
});

test("the Lemon Cash case: a person with a company name but no postings lookup renders that real name", () => {
  const input: BuildOutreachMessagePromptInput = { ...EMAIL, contact: { ...EMAIL.contact, companyName: "Lemon Cash" }, company: null };
  const { prompt } = buildOutreachMessagePrompt(input);
  assert.match(prompt, /Company hiring signal:\nCompany: Lemon Cash\nNo open IT job posting data/);
  assert.ok(!prompt.includes("not on file"));
  // Mutation caught: ignoring contact.companyName when the postings lookup returns null (the four-email bug).
});

test("postings data wins over the person's recorded company name", () => {
  const { prompt } = buildOutreachMessagePrompt({ ...CASES["email-es-full"], contact: { ...CASES["email-es-full"].contact, companyName: "Some Other Name" } });
  assert.match(prompt, /Company: Affirm\n/);
  assert.ok(!prompt.includes("Some Other Name"));
  // Mutation caught: swapping the precedence of the two names.
});

test("a blank displayName falls through to the person's company, then to absence, with and without postings", () => {
  const full = CASES["email-es-full"];
  const blank = { ...full.company!, displayName: "   " };
  const fallsToPerson = buildOutreachMessagePrompt({ ...full, company: blank, contact: { ...full.contact, companyName: "Lemon Cash" } }).prompt;
  assert.match(fallsToPerson, /\nCompany: Lemon Cash\nTotal open IT postings: 105/);
  const absent = buildOutreachMessagePrompt({ ...full, company: blank, contact: { ...full.contact, companyName: "  " } }).prompt;
  assert.ok(!/^Company:/m.test(absent), "a whitespace name must not print an empty Company line");
  assert.match(absent, /company name is not on file/);
  assert.match(absent, /Total open IT postings: 105/, "the posting data itself is still rendered");
  const noPostings = buildOutreachMessagePrompt({ ...full, company: { ...blank, totalCount: 0 }, contact: { ...full.contact, companyName: null } }).prompt;
  assert.ok(!/^Company:/m.test(noPostings));
  // Mutation caught: printing `Company: ` for a blank name in either branch.
});

test("the subject rule fixes the header, limits the topic, and bans the vendor vocabulary", () => {
  const subjectRule = rule(buildOutreachMessagePrompt(EMAIL).system, 12);
  // Owner decision 2026-12-03: the header is mandatory and Avalith appears nowhere after it.
  assert.ok(subjectRule.includes(`The subject is exactly: ${SUBJECT_HEADER_PREFIX}{their company}: {topic}`), "the mandatory header is not stated");
  assert.match(subjectRule, /Avalith must not appear anywhere after the header/);
  assert.match(subjectRule, /Never name the sender in the subject/);
  // The numbers are the ones computed for THIS company, the same function the validator reads.
  assert.match(subjectRule, new RegExp(`The topic is at most ${subjectTopicBudget("Affirm")} characters`));
  assert.match(subjectRule, new RegExp(`the whole subject lands at ${subjectHeaderCeiling("Affirm")} characters or fewer on its own`));
  assert.match(subjectRule, /the header is written for you, not chosen by you/);
  assert.ok(!/NOUN FRAGMENT|NEVER name Avalith/.test(subjectRule), "the reversed 2026-11-17 wording is back");
  // "oportunidad" and "opportunity" are deliberately absent: the owner removed both on 2026-11-18, because his approved
  // call to action uses the Spanish one and the pairs here ban a concept, not a string in one language.
  for (const word of ["capacidad senior", "staff augmentation", "squads", "nearshore", "soluciones", "propuesta", "servicios", "solutions", "proposal", "services"]) {
    assert.ok(subjectRule.includes(`"${word}"`) || subjectRule.includes(`"senior ${word}"`), `vendor word missing from the subject rule: ${word}`);
  }
  // The old "if the company name is not on file, write the segment from the contact's area" line is gone: this rule is only
  // rendered when a name IS on file, and following that line made the model write a segment the validator rejects.
  assert.ok(!/not on file/.test(subjectRule), "an unreachable branch is back in the header rule");
  // EVERY quoted subject in the rule is a shape the model may copy: each must carry the mandatory header and keep its
  // topic within the stated limit, or the example teaches a longer or headerless subject however loudly the rule speaks.
  const quoted = [...subjectRule.matchAll(/"([^"]+)"/g)].map((m) => m[1]!).filter((q) => q.startsWith(SUBJECT_HEADER_PREFIX) && !q.includes("{"));
  assert.equal(quoted.length, 3, "the three shape examples moved or were renamed");
  for (const q of quoted) {
    assert.deepEqual(validateSubject(q, { companyName: "Affirm" }), [], `a shape example breaks the rule it teaches: ${q}`);
  }
  assert.match(subjectRule, /Shape examples, for a company called Affirm \(shape only, never reuse them verbatim\)/);
  // Mutation caught: restoring the noun-fragment rule, dropping a listed word, or an example that breaks its own rule.
});

test("subject examples and exemplar subjects stay on Affirm and never name a real prospect or the vendor service", () => {
  for (const language of ["es", "en"] as const) {
    const { system } = buildOutreachMessagePrompt({ ...EMAIL, language });
    const subject = /\{"subject": "([^"]+)"/.exec(system)![1];
    assert.ok(!/nearshore|squads|capacidad/i.test(subject), `exemplar subject sells the vendor: ${subject}`);
    assert.deepEqual(validateSubject(subject, { companyName: "Affirm" }), [], `the exemplar teaches a subject the validator rejects: ${subject}`);
    for (const prospect of ["Nubank", "Twilio", "Snowflake", "Upshop", "Mastercard"]) {
      assert.ok(!system.includes(prospect), `${prospect} must never be named in the prompt`);
    }
    // The denylist above only knows the names that were live when this was written. The invariant that survives a new
    // one is positional: the subject rule stays anchored on Affirm and names no company Avalith actually works with,
    // since rules 5 and 10 forbid inventing clients and a name listed as a SHAPE reads to the model like a fact.
    const subjectRule = rule(system, 12);
    assert.ok(subjectRule.includes("Affirm"), "the shape examples lost their anchor company");
    for (const client of ["Mercado Libre", "Accenture", "CookUnity", "Global Hitss", "GlobalLogic", "Jampp", "MODO", "Ualá"]) {
      assert.ok(!subjectRule.includes(client), `a real Avalith client must not appear as a subject shape: ${client}`);
    }
  }
  // Mutation caught: a real prospect name or the old "Squads senior nearshore" exemplar subject creeping back.
});

test("buildSequenceDraftInput sets signatureFollows from its own parameter, never from a stray value on args", () => {
  const audience = { language: "es", address: { name: "x", street: "x", city: "x", country: "x" }, region: "latam" } as never;
  const args = { person: { firstName: "A", lastName: "B", jobTitle: null, roleGroup: null, industry: null, companyKey: "acme", company: "Acme Inc" }, connection: null, signalBodies: [], company: null, senderName: "S" };
  const stray = { ...args, signatureFollows: true } as never;
  assert.equal(buildSequenceDraftInput(stray, audience)!.signatureFollows, false);
  assert.equal(buildSequenceDraftInput(args, audience, "first", {}, true)!.signatureFollows, true);
  assert.equal(buildSequenceDraftInput(args, audience, "first", {}, true)!.contact.companyName, "Acme Inc");
  // Mutation caught: spreading args after the explicit value, or dropping person.company on the way to the prompt.
});

test("signatureWillFollow uses the send path's test: a null, empty or fully stripped signature is not usable", () => {
  assert.equal(signatureWillFollow(null), false);
  assert.equal(signatureWillFollow(undefined), false);
  assert.equal(signatureWillFollow(""), false);
  assert.equal(signatureWillFollow("<script>alert(1)</script>"), false);
  assert.equal(signatureWillFollow("<div>Cristian Civita</div>"), true);
  // Mutation caught: testing the raw string for truthiness instead of the sanitized result.
});

test("rule 12 is rendered per branch: header rules with a company name, no-header rules without one", () => {
  const withName = rule(buildOutreachMessagePrompt(EMAIL).system, 12);
  assert.ok(withName.includes(`The subject is exactly: ${SUBJECT_HEADER_PREFIX}{their company}: {topic}`));
  assert.ok(!/NEVER name Avalith|has NO "Avalith <->" header/.test(withName));

  const blankContact = { ...EMAIL, company: null, contact: { ...EMAIL.contact, companyName: "  " } };
  for (const input of [blankContact, { ...blankContact, contact: { ...blankContact.contact, companyName: null } }]) {
    const without = rule(buildOutreachMessagePrompt(input).system, 12);
    assert.match(without, /has NO "Avalith <->" header/);
    assert.match(without, /NEVER name Avalith, and never name the sender, in the subject/);
    assert.match(without, new RegExp(`never over ${SUBJECT_NO_HEADER_MAX_CHARS}`));
    assert.ok(!without.includes("The subject is exactly") && !without.includes("the header is written for you"), "header rules leaked into the no-company prompt");
    assert.ok(without.includes('"capacidad senior"'), "the vendor vocabulary line must survive in both branches");
  }
  // The posting company's display name counts as a company name, same precedence as the Company: line.
  const viaPosting = rule(buildOutreachMessagePrompt({ ...blankContact, company: { ...CASES["email-es-full"].company!, displayName: "Tecnosoftware" } } as never).system, 12);
  assert.ok(viaPosting.includes("The subject is exactly"));
  // Mutation caught: rendering one branch for both, or deciding the branch from contact.companyName alone.
});

test("the subject rule states the topic budget and ceiling computed from THIS contact's company, and the validator agrees", () => {
  for (const companyName of ["Affirm", "x".repeat(31), "x".repeat(45), "x".repeat(60)]) {
    const input = { ...EMAIL, contact: { ...EMAIL.contact, companyName } };
    const subjectRule = rule(buildOutreachMessagePrompt(input).system, 12);
    const budget = subjectTopicBudget(companyName);
    assert.match(subjectRule, new RegExp(`The topic is at most ${budget} characters`), `${companyName.length} characters`);
    assert.match(subjectRule, new RegExp(`the whole subject lands at ${subjectHeaderCeiling(companyName)} characters or fewer on its own`), `${companyName.length} characters`);
    // The shape examples teach no topic longer than the budget the rule states, even at the 20-character floor.
    const quoted = [...subjectRule.matchAll(/"([^"]+)"/g)].map((m) => m[1]!).filter((q) => q.startsWith(SUBJECT_HEADER_PREFIX) && !q.includes("{"));
    for (const q of quoted) assert.ok(q.slice(q.indexOf(": ") + 2).length <= budget, `shape example topic exceeds the stated budget of ${budget}: ${q}`);
  }
});
