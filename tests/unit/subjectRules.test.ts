/**
 * The fixtures below are not invented: they are real subjects read out of production on 2026-11-16, when the owner
 * reported that sequence subjects were abstract. The subject rule had forbidden this vocabulary in writing for weeks.
 *
 * So the test that matters is not "the validator works on a made-up string" — it is "the validator rejects the exact
 * text that shipped". If any of these ever passes again, this feature has regressed to where it was.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  SUBJECT_HEADER_PREFIX,
  SUBJECT_MAX_CHARS,
  SUBJECT_NO_HEADER_MAX_CHARS,
  SUBJECT_TOPIC_MAX_CHARS,
  buildSubjectHeader,
  describeViolations,
  subjectHeaderCeiling,
  subjectTopicBudget,
  SUBJECT_TOPIC_MIN_BUDGET_CHARS,
  reminderSubject,
  validateSubject,
} from "@/lib/outreach/subjectRules";

/** A subject built the way the producer builds one: the real header builder plus a topic, never a hand-typed prefix. */
const subjectFor = (company: string, topic: string) => `${buildSubjectHeader(company)}${topic}`;
const kinds = (subject: string, opts: Parameters<typeof validateSubject>[1] = {}) => validateSubject(subject, opts).map((v) => v.kind);

/** Verbatim from `sequence_draft.subject`, most recent first. */
const SHIPPED_AND_SHOULD_NOT_HAVE = [
  "Capacidad senior de ingeniería para tu equipo",
  "Capacidad senior para tu equipo de ingeniería",
  "Capacidad de ingeniería senior para tu equipo",
  "Capacidad senior adicional para tu equipo de ingeniería",
  "Capacidad senior para el equipo de Daniel",
  "Capacidad senior de ingenieria para tu equipo",
  "Capacidad senior para roles de seguridad y data en Nubank",
  "Capacidad senior para Security y Data en Nubank",
];

describe("validateSubject, against subjects that actually shipped", () => {
  for (const subject of SHIPPED_AND_SHOULD_NOT_HAVE) {
    it(`rejects: ${subject}`, () => {
      const violations = validateSubject(subject);
      assert.ok(violations.length > 0, `should have been rejected: ${subject}`);
    });
  }

  it('catches the split form a substring check misses: "Capacidad de ingeniería senior"', () => {
    const subject = "Capacidad de ingeniería senior para tu equipo";
    assert.ok(!subject.toLowerCase().includes("capacidad senior"), "precondition: the exact phrase is NOT present");
    const violations = validateSubject(subject);
    assert.ok(
      violations.some((v) => v.kind === "banned_word_pair"),
      "the split form must still be caught",
    );
  });

  it("does not report the same text twice when the exact phrase is present", () => {
    const violations = validateSubject("Capacidad senior para tu equipo");
    const phrase = violations.filter((v) => v.kind === "banned_phrase");
    const pair = violations.filter((v) => v.kind === "banned_word_pair");
    assert.equal(phrase.length, 1);
    assert.equal(pair.length, 0, "the exact phrase already covers it");
  });

  it("rejects a subject with a broken shape that runs over the whole-line ceiling, as too_long alone", () => {
    const ceiling = subjectHeaderCeiling("Flybondi");
    const noPrefix = "a".repeat(ceiling + 1);
    assert.deepEqual(
      validateSubject(noPrefix, { companyName: "Flybondi" }).filter((v) => v.kind === "too_long"),
      [{ kind: "too_long", length: ceiling + 1, max: ceiling }],
    );
    const noSeparator = `${SUBJECT_HEADER_PREFIX}${"a".repeat(ceiling)}`;
    assert.ok(validateSubject(noSeparator, { companyName: "Flybondi" }).some((v) => v.kind === "too_long" && v.max === ceiling));
  });

  it("rejects selling to ourselves: Avalith as the recipient is both a wrong company and Avalith outside the header", () => {
    const k = kinds("Avalith <-> Avalith: Backend en Card", { companyName: "Affirm" });
    assert.ok(k.includes("wrong_company"), k.join());
    assert.ok(k.includes("avalith_outside_header"), k.join());
    assert.ok(kinds("Capacidad de ingeniería senior para Avalith", { companyName: "Affirm" }).includes("avalith_outside_header"));
  });

  it("rejects a subject that names the sender", () => {
    const violations = validateSubject("Cristian te escribe sobre backend", { senderName: "Cristian Civita" });
    assert.ok(violations.some((v) => v.kind === "names_sender"));
  });

  it("ignores a sender whose first name is too short to match safely", () => {
    const violations = validateSubject(subjectFor("Affirm", "Backend en Card y Fraud"), { senderName: "Al Smith", companyName: "Affirm" });
    assert.deepEqual(violations, []);
  });
});

describe("validateSubject, against subjects the rule wants", () => {
  const GOOD = [
    // The subject the owner actually sent and approved.
    ["Tecnosoftware", "Apoyo en los equipos IT"],
    ["Affirm", "Backend en Card y Fraud"],
    ["Affirm", "Identity y Payments"],
    ["Affirm", "Reforzar ingeniería a tiempo"],
  ] as Array<[string, string]>;
  for (const [company, topic] of GOOD) {
    it(`accepts: ${company}: ${topic}`, () => {
      assert.deepEqual(validateSubject(subjectFor(company, topic), { companyName: company }), [], "wrongly rejected");
    });
  }

  it("is accent-insensitive, so the unaccented spelling is judged the same", () => {
    assert.deepEqual(validateSubject(subjectFor("Affirm", "Capacidad senior de ingenieria"), { companyName: "Affirm" }).length > 0, true);
    assert.deepEqual(validateSubject(subjectFor("Affirm", "Reforzar ingenieria a tiempo"), { companyName: "Affirm" }), []);
  });

  it("accepts a topic exactly at the budget of the measured worst-case 31-character name and rejects one more with topic_too_long alone", () => {
    // Header 14 + 31 = 45, so the budget is 72 - 45 = 27 and a full topic lands exactly on the whole-line 72.
    const company = "Tecnosoftware".padEnd(31, "x");
    assert.equal(subjectTopicBudget(company), 27);
    assert.equal(subjectHeaderCeiling(company), SUBJECT_MAX_CHARS);
    const atLimit = subjectFor(company, "a".repeat(27));
    assert.equal(atLimit.length, SUBJECT_MAX_CHARS);
    assert.deepEqual(validateSubject(atLimit, { companyName: company }), []);
    assert.deepEqual(validateSubject(`${atLimit}a`, { companyName: company }), [{ kind: "topic_too_long", length: 28, max: 27 }]);
  });

  it("accepts a topic exactly at the topic limit and rejects one character more with topic_too_long alone", () => {
    const atLimit = subjectFor("Affirm", "a".repeat(SUBJECT_TOPIC_MAX_CHARS));
    assert.deepEqual(validateSubject(atLimit, { companyName: "Affirm" }), []);
    assert.deepEqual(validateSubject(`${atLimit}a`, { companyName: "Affirm" }), [
      { kind: "topic_too_long", length: SUBJECT_TOPIC_MAX_CHARS + 1, max: SUBJECT_TOPIC_MAX_CHARS },
    ]);
  });

  // The invariant, not an example: with the ceiling defined as header + budget, a well-shaped subject over the ceiling IS a
  // topic over its budget, so two violations for it would be one rule stated twice (and a too_long that cannot fire alone).
  it("a well-shaped header subject never reports too_long, and never too_long together with topic_too_long, at any name or topic length", () => {
    for (let n = 4; n <= 60; n++) {
      const name = "x".repeat(n);
      const budget = subjectTopicBudget(name);
      for (const topicLength of [1, budget - 1, budget, budget + 1, budget + 10, budget + 60]) {
        const k = kinds(subjectFor(name, "a".repeat(topicLength)), { companyName: name });
        assert.ok(!k.includes("too_long"), `too_long fired on a well-shaped subject: name ${n}, topic ${topicLength}`);
        assert.equal(k.includes("topic_too_long"), topicLength > budget, `name ${n}, topic ${topicLength}: ${k.join()}`);
      }
    }
  });
});

describe("the topic budget: one number, computed from the company name, shared by the prompt and the validator", () => {
  it("states the header arithmetic as lengths, not as prose that can go stale", () => {
    assert.equal(SUBJECT_HEADER_PREFIX.length, 12);
    assert.equal(buildSubjectHeader("").length, 14);
    assert.equal(buildSubjectHeader("Affirm").length, 14 + "Affirm".length);
  });

  it("is the topic limit for a short name and shrinks with a long one, never below the floor", () => {
    assert.equal(subjectTopicBudget("Affirm"), SUBJECT_TOPIC_MAX_CHARS);
    assert.equal(subjectTopicBudget("x".repeat(28)), 30);
    assert.equal(subjectTopicBudget("x".repeat(29)), 29);
    assert.equal(subjectTopicBudget("x".repeat(31)), 27);
    assert.equal(subjectTopicBudget("x".repeat(60)), SUBJECT_TOPIC_MIN_BUDGET_CHARS);
  });

  it("header plus budget never exceeds the ceiling the validator applies, for every name length from 4 to 60", () => {
    for (let n = 4; n <= 60; n++) {
      const name = "x".repeat(n);
      const budget = subjectTopicBudget(name);
      assert.ok(budget >= SUBJECT_TOPIC_MIN_BUDGET_CHARS && budget <= SUBJECT_TOPIC_MAX_CHARS, `budget ${budget} for ${n} characters`);
      assert.equal(subjectHeaderCeiling(name), buildSubjectHeader(name).length + budget, `ceiling for ${n} characters`);
      // A subject built from the header and a full budget of topic is accepted whole: obeying one limit never breaks the other.
      assert.deepEqual(validateSubject(subjectFor(name, "a".repeat(budget)), { companyName: name }), [], `a full-budget subject for ${n} characters`);
    }
  });

  it("only the floor lets a subject pass the bare 72: a name too long to leave 20 characters of topic", () => {
    for (let n = 4; n <= 60; n++) {
      const name = "x".repeat(n);
      const floored = SUBJECT_MAX_CHARS - buildSubjectHeader(name).length < SUBJECT_TOPIC_MIN_BUDGET_CHARS;
      assert.equal(subjectHeaderCeiling(name) > SUBJECT_MAX_CHARS, floored, `${n} characters`);
    }
    // 60 characters: header 74 + the 20-character floor = 94. Deliberately over 72, so the contact is not failing forever.
    const name = "x".repeat(60);
    assert.equal(subjectHeaderCeiling(name), 94);
    assert.deepEqual(validateSubject(subjectFor(name, "a".repeat(20)), { companyName: name }), []);
    assert.deepEqual(validateSubject(subjectFor(name, "a".repeat(21)), { companyName: name }).map((v) => v.kind), ["topic_too_long"]);
  });

  it("tells the retry how far to shorten the topic", () => {
    assert.match(describeViolations([{ kind: "topic_too_long", length: 33, max: 27 }]), /shorten the topic to at most 27 characters/);
  });
});

describe("the header shape", () => {
  const opts = { companyName: "Affirm" };

  it("the header builder is the prefix, the trimmed company and a colon-space", () => {
    assert.equal(buildSubjectHeader("  Tecnosoftware "), `${SUBJECT_HEADER_PREFIX}Tecnosoftware: `);
    assert.equal(SUBJECT_HEADER_PREFIX, "Avalith <-> ");
  });

  it("rejects a subject that does not start with the header, naming the shape in the retry", () => {
    for (const bad of ["Backend en Card y Fraud", "avalith <-> Affirm: Backend", "Avalith <->Affirm: Backend", "Hola Avalith <-> Affirm: Backend"]) {
      const v = validateSubject(bad, opts);
      assert.ok(v.some((x) => x.kind === "wrong_shape" && x.detail === "prefix"), `not caught: ${bad}`);
    }
    assert.match(describeViolations(validateSubject("Backend en Card", opts)), /Avalith <-> /);
  });

  it("rejects a header with no ': ' after the company", () => {
    for (const bad of ["Avalith <-> Affirm Backend en Card", "Avalith <-> Affirm:Backend en Card", "Avalith <-> Affirm - Backend"]) {
      assert.ok(validateSubject(bad, opts).some((x) => x.kind === "wrong_shape" && x.detail === "separator"), `not caught: ${bad}`);
    }
  });

  it("rejects an empty company segment or an empty topic", () => {
    assert.ok(validateSubject("Avalith <-> : Backend en Card", opts).some((x) => x.kind === "wrong_shape" && x.detail === "empty_company"));
    assert.ok(validateSubject("Avalith <->  : Backend en Card", opts).some((x) => x.kind === "wrong_shape" && x.detail === "empty_company"));
    assert.ok(validateSubject("Avalith <-> Affirm: ", opts).some((x) => x.kind === "wrong_shape" && x.detail === "empty_topic"));
    assert.ok(validateSubject("Avalith <-> Affirm:   ", opts).some((x) => x.kind === "wrong_shape" && x.detail === "empty_topic"));
  });

});

describe("wrong_company: the segment after the header must be the recipient's company", () => {
  it("rejects a header naming another company, and names the expected one in the retry", () => {
    const v = validateSubject(subjectFor("Nubank", "Backend en Card"), { companyName: "Affirm" });
    assert.ok(v.some((x) => x.kind === "wrong_company" && x.company === "Affirm"));
    assert.match(describeViolations(v), /Affirm/);
  });

  it("accepts the recipient's name written in full, accent- and case-insensitive", () => {
    for (const [segment, company] of [
      ["Galicia", "Galicia S.A."],
      ["Tecnosoftware", "TECNOSOFTWARE"],
      ["Telef\u00f3nica", "Telefonica Argentina"],
      ["Banco Galicia", "Banco Galicia S.A."],
    ] as const) {
      assert.deepEqual(kinds(subjectFor(segment, "Backend en Card"), { companyName: company }), [], `${segment} vs ${company}`);
    }
  });

  // The segment is checked as a SET: every 3+ character token must be a prefix of a token of the recipient's name, and the
  // recipient's first token must be matched. The prefix allowance is deliberate: a model writing "Acme Corp" for a record
  // named "Acme Corporation S.A." must not burn every retry for that company forever.
  it("accepts a shortened form of the name: a prefix of a word, and a leading part of the name", () => {
    assert.deepEqual(kinds(subjectFor("Acme Corp", "Apoyo IT"), { companyName: "Acme Corporation S.A." }), []);
    assert.deepEqual(kinds(subjectFor("Digital", "Backend senior"), { companyName: "Digital Ocean Group" }), []);
  });

  describe("rejects a segment that adds, invents or swaps a word, though it still shares one with the name", () => {
    const wrong = [
      // [recipient, segment, why]
      ["Acme Corp", "Acme Nearshore Squads", "injected vendor vocabulary"],
      ["Acme Corp", "Acme equipos?", "an injected word carrying a question mark"],
      ["Acme Corp", "Acme Jordan", "the sender's own first name"],
      ["Acme Group", "Otra Group", "a DIFFERENT company that shares only the generic suffix"],
    ] as const;
    for (const [recipient, segment, why] of wrong) {
      it(`${segment} for ${recipient}: ${why}`, () => {
        assert.deepEqual(validateSubject(subjectFor(segment, "Apoyo IT"), { companyName: recipient, senderName: "Jordan Example" }), [{ kind: "wrong_company", company: recipient }]);
      });
    }
    it("a segment made only of a generic suffix does not match: the first word of the name must be there", () => {
      assert.deepEqual(kinds(subjectFor("Group", "Apoyo IT"), { companyName: "Acme Group" }), ["wrong_company"]);
    });
  });

  it("does not let a 2-letter word be the matched token", () => {
    assert.ok(kinds(subjectFor("De Nube", "Backend en Card"), { companyName: "De Fuego" }).includes("wrong_company"), "'de' alone must not match");
    assert.ok(kinds(subjectFor("Banco de Chile", "Backend en Card"), { companyName: "Banco do Brasil" }).includes("wrong_company"), "chile is not in the name");
  });

  it("compares a name with no 3-letter word as a whole rather than rejecting everything", () => {
    assert.deepEqual(kinds(subjectFor("3M", "Backend en Card"), { companyName: "3M" }), []);
    assert.ok(kinds(subjectFor("Affirm", "Backend en Card"), { companyName: "3M" }).includes("wrong_company"));
  });
});

describe("avalith_outside_header: Avalith appears only in the header", () => {
  const opts = { companyName: "Affirm" };
  it("rejects Avalith in the topic, in any case, accented or not", () => {
    for (const topic of ["Avalith para tu equipo", "Equipo de AVALITH", "Con avalith"]) {
      assert.ok(kinds(subjectFor("Affirm", topic), opts).includes("avalith_outside_header"), topic);
    }
  });
  it("rejects Avalith in the company segment", () => {
    assert.ok(kinds("Avalith <-> Affirm y Avalith: Backend", opts).includes("avalith_outside_header"));
  });
  it("does not fire on the mandatory header itself", () => {
    assert.ok(!kinds(subjectFor("Affirm", "Backend en Card"), opts).includes("avalith_outside_header"));
  });
  it("describes itself in the retry", () => {
    assert.match(describeViolations([{ kind: "avalith_outside_header" }]), /Avalith may appear only in the leading/);
  });
});

describe("content checks read the topic, not the header", () => {
  it('a company literally named "X Services" does not trip the "services" ban, but a topic that says it does', () => {
    assert.deepEqual(validateSubject(subjectFor("Acme Services", "Backend en Card"), { companyName: "Acme Services" }), []);
    const v = validateSubject(subjectFor("Acme Services", "Services para tu equipo"), { companyName: "Acme Services" });
    assert.ok(v.some((x) => x.kind === "banned_phrase" && x.term === "services"));
  });
  it("a company whose name is the sender's first name does not name the sender", () => {
    assert.deepEqual(validateSubject(subjectFor("Cristian Foods", "Backend en Card"), { companyName: "Cristian Foods", senderName: "Cristian Civita" }), []);
  });
  it("a question mark in the company segment is not the topic asking a question", () => {
    assert.ok(!kinds("Avalith <-> Qué? Co: Backend en Card", { companyName: "Qué Co" }).includes("asks_a_question"));
  });
  it("the company_headline check runs against the topic", () => {
    const v = validateSubject(subjectFor("Tecnosoftware", "Tecnosoftware abre backend"), { companyName: "Tecnosoftware" });
    assert.ok(v.some((x) => x.kind === "company_headline"));
    assert.deepEqual(validateSubject(subjectFor("Tecnosoftware", "Backend en LATAM"), { companyName: "Tecnosoftware" }), []);
  });
});

describe("describeViolations", () => {
  it("names every broken rule, so a retry is told what to fix rather than asked again blindly", () => {
    const text = describeViolations(validateSubject("Capacidad de ingeniería senior para Avalith", { companyName: "Affirm" }));
    assert.ok(text.includes("capacidad"), text);
    assert.ok(text.includes("Avalith"), text);
    assert.ok(text.includes("Avalith <-> "), "the shape is spelled out so the retry knows the target");
  });
});

describe("reminderSubject", () => {
  it("prefixes a bare subject and is idempotent across reply prefixes", () => {
    assert.equal(reminderSubject("Ingenieria para tu equipo"), "Re: Ingenieria para tu equipo");
    for (const s of ["Re: X", "RE: X", "re: X", "Re:X", "RE:X", "re:X", "  Re: X  "]) assert.equal(reminderSubject(s), s.trim().replace(/^re:\s*/i, "Re: "), s);
    assert.equal(reminderSubject(reminderSubject("X")), "Re: X");
  });
  it("keeps the header intact and is idempotent on it", () => {
    const step1 = subjectFor("Tecnosoftware", "Apoyo en los equipos IT");
    assert.equal(reminderSubject(step1), "Re: Avalith <-> Tecnosoftware: Apoyo en los equipos IT");
    assert.equal(reminderSubject(reminderSubject(step1)), reminderSubject(step1));
    assert.equal(reminderSubject("Re: Avalith <-> X: topic"), "Re: Avalith <-> X: topic");
  });
  it("never truncates the inherited text", () => {
    const long = "a".repeat(SUBJECT_MAX_CHARS);
    assert.equal(reminderSubject(long), `Re: ${long}`);
  });
});

// --- the headline form, and the fragment the owner chose ---------------------------------------------------------

/**
 * The owner received "Getnet abre backend y Salesforce en LATAM y España" and said it reads strangely: a news bulletin
 * ABOUT him in the third person, not a line written TO him. The rule text never asked for that — the FIRST shape
 * example was "Affirm suma backend en Card y Fraud", company plus a conjugated verb, and the model copies shapes.
 *
 * Grammar is not regex-detectable in general, so this check is deliberately high-precision rather than complete: a
 * company name followed by punctuation or a connector is left alone, because neither makes the company act. Only a
 * BARE word after the name turns the line into a headline.
 */
describe("a topic may not read as a headline about the recipient", () => {
  it("rejects the company as the subject of a verb, naming it in the reason so the retry can fix it", () => {
    for (const [topic, company] of [
      ["Getnet abre backend y Salesforce", "Getnet"],
      ["Affirm suma backend en Card", "Affirm"],
    ] as const) {
      const v = validateSubject(subjectFor(company, topic), { companyName: company });
      assert.ok(v.some((x) => x.kind === "company_headline"), `not caught: ${topic}`);
      assert.match(describeViolations(v), new RegExp(company), "the retry prompt must name the company it tripped on");
    }
  });

  it("leaves a named company alone when it does not act: a colon or a connector is not a headline", () => {
    for (const [topic, company] of [
      ["Flybondi: ingeniería", "Flybondi"],
      ["Plataforma 10 y el equipo", "Plataforma 10"],
      ["Backend y Salesforce en LATAM", "Getnet"],
    ] as const) {
      assert.deepEqual(validateSubject(subjectFor(company, topic), { companyName: company }), [], `wrongly rejected: ${topic}`);
    }
  });

  it("is inert without a company name, and never fires on a short one", () => {
    assert.deepEqual(validateSubject("Getnet abre backend", {}), []);
    assert.deepEqual(validateSubject(subjectFor("Ab", "Ab abre backend en LATAM"), { companyName: "Ab" }), [], "a 2-letter name is too ambiguous to judge");
  });
});

/** A question mark in the topic is a rejection, not a style. */
describe("a topic is a phrase, not a question", () => {
  it("rejects both the Spanish opening mark and the closing one", () => {
    for (const topic of ["¿Cómo cubren backend?", "Como cubren backend?"]) {
      assert.ok(kinds(subjectFor("Affirm", topic), { companyName: "Affirm" }).includes("asks_a_question"), `not caught: ${topic}`);
    }
  });

  it("does not fire on a topic that merely mentions a question", () => {
    assert.deepEqual(validateSubject(subjectFor("Flybondi", "Una pregunta de ingeniería"), { companyName: "Flybondi" }), []);
  });
});

// ---- No company name on file: no header, Avalith still never named ---------------------------------------------------

describe("a recipient with no company name on file gets no header", () => {
  const blanks = [undefined, null, "", "   "];

  it("accepts a subject WITHOUT the header", () => {
    for (const companyName of blanks) {
      assert.deepEqual(validateSubject("Backend y datos en tu equipo de ingeniería", { companyName }), [], String(companyName));
    }
  });

  it("does not apply the header checks at all", () => {
    for (const companyName of blanks) {
      const k = kinds("Backend en Card y Fraud", { companyName });
      assert.ok(!k.some((x) => x === "wrong_shape" || x === "wrong_company" || x === "avalith_outside_header" || x === "topic_too_long"), k.join());
    }
  });

  it('still rejects a subject naming Avalith: "para Avalith" must stay impossible in both branches', () => {
    for (const companyName of blanks) {
      assert.ok(kinds("Capacidad de ingeniería para Avalith", { companyName }).includes("names_avalith"));
      assert.ok(kinds("Avalith <-> Algo: Backend", { companyName }).includes("names_avalith"), "an invented header is Avalith in the subject");
    }
    assert.match(describeViolations([{ kind: "names_avalith" }]), /named Avalith/);
  });

  it("applies the content checks to the whole line", () => {
    const k = kinds("Servicios para tu equipo?", { companyName: null, senderName: "Cristian Civita" });
    assert.ok(k.includes("banned_phrase") && k.includes("asks_a_question"), k.join());
    assert.ok(kinds("Cristian y el backend", { companyName: null, senderName: "Cristian Civita" }).includes("names_sender"));
  });

  it("uses the 60-character ceiling here and the 72 ceiling with a header", () => {
    const atNoHeaderLimit = "a".repeat(SUBJECT_NO_HEADER_MAX_CHARS);
    assert.deepEqual(validateSubject(atNoHeaderLimit, { companyName: null }), []);
    assert.deepEqual(validateSubject(`${atNoHeaderLimit}a`, { companyName: null }), [{ kind: "too_long", length: 61, max: SUBJECT_NO_HEADER_MAX_CHARS }]);
    // 61-72 characters is fine with a header (company "Tecnosoftware": header 29 + topic 30 = 59 is short, so use a long company).
    const company = "Tecnosoftware".padEnd(31, "x");
    const longButLegal = subjectFor(company, "a".repeat(subjectTopicBudget(company)));
    assert.ok(longButLegal.length > SUBJECT_NO_HEADER_MAX_CHARS && longButLegal.length <= SUBJECT_MAX_CHARS);
    assert.deepEqual(validateSubject(longButLegal, { companyName: company }), []);
  });

  it("does not apply the 30-character topic limit to a headerless subject", () => {
    assert.deepEqual(validateSubject("a".repeat(45), { companyName: null }), []);
  });
});
