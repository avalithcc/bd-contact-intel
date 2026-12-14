/**
 * The subject-line rules for outreach emails, in ONE place, used both to write the prompt (messagePrompt.ts) and to
 * CHECK what the model returned (generateMessage.ts). That pairing is the point of this module.
 *
 * Why it exists: the subject rule already told the model, in writing, never to use vendor vocabulary like "capacidad
 * senior", and the comment above SUBJECT_RULE records that a previous rewrite was meant to fix exactly that. A read of
 * production on 2026-11-16 found 10 of the last 25 live subjects still built on "capacidad ... senior", one subject of
 * 72 characters against a stated ceiling of 60, and three addressed "para Avalith" — selling to ourselves. The rule was
 * stated and never enforced, so it was followed when convenient.
 *
 * The lesson this encodes: a prompt instruction is a request, not a constraint. Anything that must hold about the
 * output has to be checked after generation, and the check has to read from the same constant the prompt was written
 * from, or the two drift apart silently.
 */

// FORMAT, owner decision of 2026-12-03: every outreach subject, in both languages, is
//
//     Avalith <-> {their company}: {topic}
//
// e.g. "Avalith <-> Tecnosoftware: Apoyo en los equipos IT", a subject he sent and approved. This REVERSES two of his
// earlier calls on purpose: the 2026-11-17 noun-fragment shape, and "NEVER name Avalith in the subject". He was told so
// and chose it anyway. Do not "fix" it back.
//
// What did NOT change is why the old Avalith check existed: a missing company placeholder once made the model address
// Avalith as the RECIPIENT, and four emails went out "para Avalith". Naming Avalith in the header is now mandatory, so
// that bug can no longer be caught by "Avalith appears". It is caught instead by `wrong_company` (the segment after the
// header must be the recipient's company) and `avalith_outside_header` (Avalith may appear nowhere else).
export const SUBJECT_HEADER_PREFIX = "Avalith <-> ";
const SUBJECT_HEADER_SEPARATOR = ": ";

/** The fixed part of a subject for a given company: "Avalith <-> Tecnosoftware: ". The topic is appended after it. */
export function buildSubjectHeader(companyName: string): string {
  return `${SUBJECT_HEADER_PREFIX}${companyName.trim()}${SUBJECT_HEADER_SEPARATOR}`;
}

// LENGTHS. The header costs SUBJECT_HEADER_PREFIX + name + ": ", i.e. 14 characters plus the name (pinned by
// tests/unit/subjectRules.test.ts, which asserts the arithmetic so prose here cannot go stale). The measurement behind these
// numbers covered the 45 companies the producer can reach (display-name length min 4, median 8, max 31); the contact-record
// path reaches ANY company name, including 40-to-60-character legal names, which is why the topic limit is computed from the
// name instead of being one constant. The earlier "72 characters against a ceiling of 60" incident was a subject IGNORING the
// rule, which is a different thing from a format that needs the room.
//
// ONE SOURCE OF TRUTH: `subjectTopicBudget(companyName)` is the topic limit. The prompt states the number it returns for
// this contact's company and the validator judges the topic against the same number, so obeying one limit can never violate
// the other (a fixed 30 against a fixed 72 did: a 30-character name left 28 characters of room).
/** Ceiling on the whole subject, separate from `MAX_SUBJECT_CHARS` in emailOutputParsing.ts (a 150-char anti-abuse cap). */
export const SUBJECT_MAX_CHARS = 72;
/** The editorial limit on the topic after "Avalith <-> Company: ", for a name short enough to leave the room. */
export const SUBJECT_TOPIC_MAX_CHARS = 30;
/**
 * The least room a topic is ever given, however long the company name. The budget is 58 minus the name length, so it
 * reaches 20 at a 38-character name. DELIBERATE: a name of 39+ characters leaves under 20 characters of topic inside 72,
 * and the floor lets the WHOLE subject run past 72 instead. A subject slightly over the
 * ceiling is worse than nothing only on paper; a contact whose every draft fails forever (no topic can fit) is worse in
 * practice. See `subjectHeaderCeiling`, which is why the whole-line ceiling is not a bare SUBJECT_MAX_CHARS.
 */
export const SUBJECT_TOPIC_MIN_BUDGET_CHARS = 20;

/** The topic limit for this company: the editorial 30, shrunk so header + topic fit in 72, never under the floor. */
export function subjectTopicBudget(companyName: string): number {
  const room = SUBJECT_MAX_CHARS - buildSubjectHeader(companyName).length;
  return Math.max(SUBJECT_TOPIC_MIN_BUDGET_CHARS, Math.min(SUBJECT_TOPIC_MAX_CHARS, room));
}

/**
 * The ceiling on the whole header-branch subject for this company: the header plus the topic budget. At most 72 for every
 * name that leaves the room, and above 72 only through the floor above.
 *
 * This is NOT a second length rule. For a well-shaped subject the topic budget already bounds the line, so the validator
 * measures the line against this ceiling only when the shape is broken and there is no topic to isolate. The prompt
 * states it as the consequence of the topic limit, not as something else the model must satisfy.
 */
export function subjectHeaderCeiling(companyName: string): number {
  return buildSubjectHeader(companyName).length + subjectTopicBudget(companyName);
}
// NO COMPANY NAME ON FILE: two branches exist on purpose, do not simplify them into one. Measured in production on
// 2026-12-03: of 27,601 live persons, 5,814 have no company name; 4,900 of those are mailable and 19 are already
// sequence members, and the contact record's "Generar mensaje" button does not refuse them. The header relates Avalith to a
// company, so with no company there is nothing to relate to and the model would invent one. Those subjects carry NO header,
// may never name Avalith (the "para Avalith" incident: four emails sent), and keep the ceiling the old rule had. 72 and the
// 30-character topic limit exist to pay for a header and a topic segment, neither of which this branch has.
export const SUBJECT_NO_HEADER_MAX_CHARS = 60;
export const SUBJECT_NO_HEADER_TARGET_MIN_CHARS = 35;
/** The topic length the prompt aims for. Under this is not rejected — a short, concrete topic is fine — only asked for. */
export const SUBJECT_TOPIC_TARGET_MIN_CHARS = 15;

/**
 * Vendor vocabulary, exactly as the prompt lists it. The prompt text below is BUILT from this array, so adding a term
 * here adds it to what the model is told and to what is enforced, in one edit.
 */
// "oportunidad" and "opportunity" were both removed on 2026-11-18 by the owner. The Spanish one sat on this list while
// his own call to action - pinned as approved verbatim by messagePromptRegister.test.ts - used it, so the prompt asked
// for a word the checker rejected; he chose the list, not the sentence. The English twin followed on the same call, so
// the two languages stay symmetric: the pairs here (soluciones/solutions, propuesta/proposal, servicios/services) are
// meant to ban a CONCEPT, and banning it in one language only would reject an English draft for what a Spanish one may
// say. Neither word appeared in any live subject or body when they were removed.
export const SUBJECT_BANNED_PHRASES = [
  "capacidad senior",
  "staff augmentation",
  "squads",
  "nearshore",
  "soluciones",
  "propuesta",
  "servicios",
  "senior capacity",
  "solutions",
  "proposal",
  "services",
] as const;

/**
 * The failure mode a plain substring check misses. Four of the live offenders read "Capacidad DE INGENIERÍA senior",
 * which does not contain the bigram "capacidad senior" at all — the two words are simply separated. So the pair is
 * checked as co-occurrence anywhere in the subject, in both languages.
 */
const BANNED_WORD_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["capacidad", "senior"],
  ["capacity", "senior"],
];

export type SubjectViolation =
  | { kind: "banned_phrase"; term: string }
  | { kind: "banned_word_pair"; terms: [string, string] }
  | { kind: "too_long"; length: number; max: number }
  | { kind: "names_avalith" }
  | { kind: "topic_too_long"; length: number; max: number }
  // Not "Avalith <-> {company}: {topic}": the prefix is missing, there is no ": " after the company, or a part is empty.
  | { kind: "wrong_shape"; detail: "prefix" | "separator" | "empty_company" | "empty_topic" }
  // The segment after the header is not the recipient's company name (an unrelated word, an injected one, or only a generic suffix).
  | { kind: "wrong_company"; company: string }
  // Avalith may appear in the header only.
  | { kind: "avalith_outside_header" }
  | { kind: "names_sender" }
  | { kind: "asks_a_question" }
  // The headline form: the recipient's company as the subject of a verb, so the subject reads as a news bulletin ABOUT
  // them instead of a line written TO them. Reported as "Getnet abre backend y Salesforce en LATAM y España", which is
  // the first shape example ("Affirm suma backend en Card y Fraud") copied with another verb - the model copies shapes.
  | { kind: "company_headline"; company: string };

/** Lowercased and accent-stripped, so "ingeniería" and "ingenieria" are the same string to every check below. */
export function normalizeSubject(subject: string): string {
  return subject
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

/** Exported for addressFormRule.ts, which matches its own marker list the same way rather than restating this regex. */
export function containsWord(haystack: string, word: string): boolean {
  // Unicode-aware boundaries: JS \b treats only ASCII as word characters, so it misplaces boundaries around accented
  // letters. The haystack is already accent-stripped, but the guard is kept so a future non-normalized caller is safe.
  return new RegExp(`(^|[^\\p{L}\\p{N}_])${word}($|[^\\p{L}\\p{N}_])`, "u").test(haystack);
}

function alnumTokens(text: string, minLength: number): string[] {
  return normalizeSubject(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length >= minLength);
}

/** The pieces of "Avalith <-> {company}: {topic}"; `topic` falls back to the best available text so content checks still run. */
function splitSubject(subject: string): { prefixed: boolean; company: string | null; topic: string; rest: string } {
  const prefixed = subject.startsWith(SUBJECT_HEADER_PREFIX);
  const rest = prefixed ? subject.slice(SUBJECT_HEADER_PREFIX.length) : subject;
  if (!prefixed) return { prefixed, company: null, topic: subject, rest };
  const at = rest.indexOf(SUBJECT_HEADER_SEPARATOR);
  if (at === -1) return { prefixed, company: null, topic: rest, rest };
  return { prefixed, company: rest.slice(0, at), topic: rest.slice(at + SUBJECT_HEADER_SEPARATOR.length), rest };
}

/** The branch for a recipient with no company name: no header, so every content check reads the whole line. */
function validateHeaderlessSubject(subject: string, opts: { senderName?: string | null }): SubjectViolation[] {
  const violations: SubjectViolation[] = [];
  const normalized = normalizeSubject(subject);
  for (const term of SUBJECT_BANNED_PHRASES) {
    if (normalized.includes(normalizeSubject(term))) violations.push({ kind: "banned_phrase", term });
  }
  for (const [a, b] of BANNED_WORD_PAIRS) {
    if (containsWord(normalized, a) && containsWord(normalized, b) && !violations.some((v) => v.kind === "banned_phrase" && normalizeSubject(v.term) === `${a} ${b}`)) {
      violations.push({ kind: "banned_word_pair", terms: [a, b] });
    }
  }
  if (subject.length > SUBJECT_NO_HEADER_MAX_CHARS) violations.push({ kind: "too_long", length: subject.length, max: SUBJECT_NO_HEADER_MAX_CHARS });
  if (containsWord(normalized, "avalith")) violations.push({ kind: "names_avalith" });
  const sender = opts.senderName?.trim();
  if (sender) {
    const firstName = normalizeSubject(sender.split(/\s+/)[0] ?? "");
    if (firstName.length > 2 && containsWord(normalized, firstName)) violations.push({ kind: "names_sender" });
  }
  if (subject.includes("?") || subject.includes("\u00bf")) violations.push({ kind: "asks_a_question" });
  return violations;
}

/**
 * Everything that must hold about a subject before it is worth showing a BD.
 *
 * The shape and company checks read the whole line; the CONTENT checks (vendor vocabulary, question mark, sender,
 * company headline) read the TOPIC only, because the header legitimately contains the company name and a company
 * called "X Services" must not trip the "services" ban. When the shape is broken there is no topic to isolate, so the
 * content checks fall back to whatever follows the prefix, or to the whole line.
 *
 * `companyName` powers `wrong_company`, the guard for the defect recorded in messagePrompt.ts: a missing company
 * placeholder once made the model address Avalith as the recipient, and four of those emails were sent. Without a
 * company name only that one check is skipped.
 */
export function validateSubject(subject: string, opts: { senderName?: string | null; companyName?: string | null } = {}): SubjectViolation[] {
  const recipient = opts.companyName?.trim();
  if (!recipient) return validateHeaderlessSubject(subject, opts);

  const violations: SubjectViolation[] = [];
  const { prefixed, company: companySegment, topic, rest } = splitSubject(subject);
  const normalizedTopic = normalizeSubject(topic);

  if (!prefixed) violations.push({ kind: "wrong_shape", detail: "prefix" });
  else if (companySegment === null) violations.push({ kind: "wrong_shape", detail: "separator" });
  else if (companySegment.trim() === "") violations.push({ kind: "wrong_shape", detail: "empty_company" });
  else if (topic.trim() === "") violations.push({ kind: "wrong_shape", detail: "empty_topic" });

  if (companySegment !== null && companySegment.trim() !== "") {
    const wanted = alnumTokens(recipient, 3);
    const found = alnumTokens(companySegment, 3);
    // THE SEGMENT IS THE RECIPIENT'S NAME, not a slot that merely has to touch it. It used to pass on ANY shared token, so
    // "Acme Nearshore Squads", "Acme equipos?", "Acme Jordan" and "Otra Group" (for "Acme Group") all returned zero
    // violations: the content checks read the topic only, so an injected word in the segment was never looked at.
    // Now every 3+ character token of the segment must be a PREFIX of some 3+ character token of the name, and the
    // name's FIRST token must be matched by one of them. The prefix is deliberate: "Acme Corp" for "Acme Corporation S.A."
    // must pass, because a false positive here burns every retry for that company forever. The first-token rule stops a
    // segment of only a generic suffix ("Group", "SA"). A truncation such as "Digital" for "Digital Ocean Group" passes on
    // purpose: it is the real company, shortened. This one subset rule is also what catches an injected word, so the
    // content checks are NOT repeated over the segment: one rule in two places leaves no single mutation to fail a test.
    // A name with no token of 3+ characters ("3M", "X") has nothing to subset, so it is compared as a whole instead.
    const isPrefixOfName = (t: string) => wanted.some((w) => w.startsWith(t));
    const matches = wanted.length > 0 ? found.every(isPrefixOfName) && wanted[0] !== undefined && found.some((t) => wanted[0]!.startsWith(t)) : normalizeSubject(companySegment).includes(normalizeSubject(recipient));
    if (!matches) violations.push({ kind: "wrong_company", company: recipient });
  }

  // Everything after the header. Without a recognizable header the whole line is "after" it, so "para Avalith" is caught.
  if (normalizeSubject(rest).includes("avalith")) violations.push({ kind: "avalith_outside_header" });

  for (const term of SUBJECT_BANNED_PHRASES) {
    if (normalizedTopic.includes(normalizeSubject(term))) violations.push({ kind: "banned_phrase", term });
  }

  for (const [a, b] of BANNED_WORD_PAIRS) {
    if (containsWord(normalizedTopic, a) && containsWord(normalizedTopic, b)) {
      // Already reported as the exact phrase; do not count the same text twice.
      if (!violations.some((v) => v.kind === "banned_phrase" && normalizeSubject(v.term) === `${a} ${b}`)) {
        violations.push({ kind: "banned_word_pair", terms: [a, b] });
      }
    }
  }

  // ONE LENGTH RULE PER BRANCH, and this is why. `splitSubject` gives the topic everything after the first ": ", so a
  // well-shaped subject is exactly header + topic. With the whole-line ceiling defined as header + budget, "the line is
  // over the ceiling" and "the topic is over its budget" are then the SAME predicate: one mistake reported twice, and a
  // `too_long` that can never fire on its own. The earlier draft of this file shipped both and the review caught it -
  // the same defect this PR exists to fix, one level down (see [[redundant-guards-make-an-invariant-untestable]]).
  //
  // So: a parsed topic is measured against its budget, and nothing else. The whole line is measured only when there is
  // NO topic to isolate - no prefix, or a prefix with no separator - which is the one case where `too_long` says
  // something `topic_too_long` cannot. It stays the backstop for a subject that ignores the shape entirely.
  const topicBudget = subjectTopicBudget(recipient);
  if (prefixed && companySegment !== null) {
    if (topic.trim().length > topicBudget) {
      violations.push({ kind: "topic_too_long", length: topic.trim().length, max: topicBudget });
    }
  } else {
    const ceiling = subjectHeaderCeiling(recipient);
    if (subject.length > ceiling) violations.push({ kind: "too_long", length: subject.length, max: ceiling });
  }

  const sender = opts.senderName?.trim();
  if (sender) {
    const firstName = normalizeSubject(sender.split(/\s+/)[0] ?? "");
    if (firstName.length > 2 && containsWord(normalizedTopic, firstName)) violations.push({ kind: "names_sender" });
  }

  if (topic.includes("?") || topic.includes("\u00bf")) violations.push({ kind: "asks_a_question" });
  // High precision on purpose: a company name followed by punctuation or a connector is fine ("Flybondi: una pregunta
  // sobre ingenieria", "Plataforma 10 y el equipo de ingenieria"), because neither makes the company act. Only a
  // BARE word after it turns the line into a headline. Grammar is not regex-detectable in general; this catches the one
  // shape that was actually produced, and rejects nothing that exists today. It reads the TOPIC: the header names the
  // company by design, but a topic can itself read as a headline ("Tecnosoftware abre backend").
  if (recipient.length > 2) {
    const name = normalizeSubject(recipient);
    const head = normalizedTopic.trimStart();
    if (head.startsWith(name)) {
      const after = head.slice(name.length).trimStart();
      const next = after.split(/\s+/)[0] ?? "";
      const connector = next === "" || /^[:,\u2013\u2014-]/.test(after) || ["y", "e", "and", "en", "in", "de", "of", "para", "for"].includes(next);
      if (!connector) violations.push({ kind: "company_headline", company: recipient });
    }
  }
  return violations;
}

/**
 * The banned vendor vocabulary found in an email BODY (the compliance footer already stripped by the caller), in list order.
 *
 * Same list as the subject, so the two cannot drift. Matched as whole words, unlike the subject's substring test: a body is
 * long prose from an engineering-staffing company, and "microservices" must not be refused for containing "services".
 * The capacidad/senior co-occurrence is NOT applied here for the same reason: across a whole body the two words
 * legitimately appear far apart.
 *
 * The recipient's OWN company name is exempt from the scan. The prompt orders the model to name the company (the subject
 * header and the reference-style exemplar both do), so for "ASSERT Solutions" every body contains "solutions" and no retry
 * can fix it: refusing it refuses a word the BD cannot change, and the draft dead-ends forever. This mirrors what
 * validateSubject already does by checking the topic only and never the company segment. Measured in production by
 * scripts/measure/banned-vocabulary-in-company-names.ts: 402 company names carry a banned term, 564 live people, 21
 * reachable by email.
 *
 * Carve-out: a name whose WORDS are all banned vocabulary is not exempted - "Soluciones" (production has one, 1
 * reachable contact), but also "Staff", "Senior", "Capacity" and "Solutions." with its punctuation. The name and the
 * vendor word cannot be told apart, so the body stays refused and a human decides, which is the owner's call.
 *
 * A HIT IS EXEMPT ONLY WHERE IT LIES ENTIRELY INSIDE AN OCCURRENCE OF THE NAME. The first two versions of this removed
 * the name from the text and then scanned what was left, and both leaked: removing a raw substring let a company named
 * "Staff" delete the "staff" of "staff augmentation", and even whole-word removal let the phrase run PAST the name -
 * "Acme Staff augmentation" for a company called "Acme Staff" came back clean. Containment cannot leak that way,
 * because the phrase is found in the UNTOUCHED text and the name only decides whether that one hit is forgiven.
 * Both leaks were found by adversarial review before this shipped, and both are pinned in tests/unit/bodyVocabulary.test.ts.
 */
export function bannedTermsInBody(text: string, companyNames: readonly (string | null | undefined)[] = []): string[] {
  const normalized = normalizeSubject(text);
  const exempt = companyNameSpans(normalized, companyNames);
  return SUBJECT_BANNED_PHRASES.filter((term) =>
    wordSpans(normalized, normalizeSubject(term)).some(([start, end]) => !exempt.some(([from, to]) => start >= from && end <= to)),
  );
}

/** The same character class containsWord treats as a word boundary, so a span and a match cannot disagree. */
const WORD_EDGE = "[^\\p{L}\\p{N}_]";

/** A company name can legitimately hold ".", "(", "+" or "&", and its words are interpolated into a RegExp below. */
const escapeForRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Both edges are LOOKAROUNDS, so two consecutive occurrences cannot share a boundary and leave the second unseen. */
function wordSpans(haystack: string, pattern: string): Array<[number, number]> {
  const re = new RegExp(`(?<=^|${WORD_EDGE})${pattern}(?=$|${WORD_EDGE})`, "gu");
  return [...haystack.matchAll(re)].map((m) => [m.index, m.index + m[0].length]);
}

/**
 * Where the recipient's own company name appears in the normalized body. The name's punctuation and spacing are rebuilt
 * as "any run of non-word characters", so a stored "ASSERT  Solutions" still matches "ASSERT Solutions" in prose and
 * "A+ Solutions (LATAM)" matches itself.
 */
function companyNameSpans(normalized: string, companyNames: readonly (string | null | undefined)[]): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (const name of companyNames) {
    const words = name ? [...normalizeSubject(name).matchAll(/[\p{L}\p{N}_]+/gu)].map((m) => m[0]) : [];
    if (!words.length || words.every((w) => BANNED_VOCABULARY_WORDS.has(w))) continue;
    spans.push(...wordSpans(normalized, words.map(escapeForRegExp).join(`${WORD_EDGE}+`)));
  }
  return spans;
}

/**
 * Every WORD of the banned vocabulary. Read by the carve-out above over the name's punctuation-stripped words, so
 * "Solutions." and "Staff Augmentation" are covered without listing a form of each. Measured on production: carving out
 * the words rather than only the whole phrases costs exactly ONE company ("Soluciones"), so it is free.
 */
const BANNED_VOCABULARY_WORDS: ReadonlySet<string> = new Set(
  SUBJECT_BANNED_PHRASES.flatMap((phrase) => normalizeSubject(phrase).split(/\s+/u)),
);

/** One line per violation, appended to a retry so the model is told what it broke rather than asked again blindly. */
export function describeViolations(violations: readonly SubjectViolation[]): string {
  return violations
    .map((v) => {
      switch (v.kind) {
        case "banned_phrase":
          return `it used the banned vendor term "${v.term}"`;
        case "banned_word_pair":
          return `it used "${v.terms[0]}" and "${v.terms[1]}" together, which is the same vendor framing written apart`;
        case "too_long":
          return `it was ${v.length} characters, over the hard maximum of ${v.max}`;
        case "names_avalith":
          return "it named Avalith, which a subject with no company on file must never do";
        case "topic_too_long":
          return `its topic was ${v.length} characters, over the maximum of ${v.max} for the part after "Avalith <-> Company: "; shorten the topic to at most ${v.max} characters`;
        case "wrong_shape":
          return {
            prefix: `it did not start with "${SUBJECT_HEADER_PREFIX}"; the subject must read "Avalith <-> {their company}: {topic}"`,
            separator: 'it had no ": " after the company name; the subject must read "Avalith <-> {their company}: {topic}"',
            empty_company: 'the company name between "Avalith <-> " and ": " was empty',
            empty_topic: 'the topic after "Avalith <-> {their company}: " was empty',
          }[v.detail];
        case "wrong_company":
          return `the name after "Avalith <-> " was not the recipient's company; it must be "${v.company}"`;
        case "avalith_outside_header":
          return 'it named Avalith after the header; Avalith may appear only in the leading "Avalith <-> " and nowhere else';
        case "asks_a_question":
          return "its topic was a question; the topic must be a neutral phrase with no question mark";
        case "company_headline":
          return `its topic started with "${v.company}" followed by a verb, which reads as a news headline about them instead of a line written to them`;
        case "names_sender":
          return "its topic named the sender, which the subject must never do";
      }
    })
    .join("; ");
}

/** The banned-vocabulary line of the prompt, generated from the same array the validator reads. */
export function bannedVocabularyPromptLine(): string {
  const quoted = SUBJECT_BANNED_PHRASES.map((t) => `"${t}"`).join(", ");
  return `Never use vendor vocabulary: ${quoted}. This also covers the same words written apart — "capacidad de ingeniería senior" is as forbidden as "capacidad senior". A subject or a body containing any of them is rejected and regenerated, so it costs you a retry.`;
}

const REPLY_PREFIX = /^re:\s*/i;

/**
 * The subject of a step 2 reminder: step 1's subject behind a single "Re: ". A reminder is always sent threaded onto step 1,
 * so it inherits the subject instead of getting a generated one (the model's own step 2 subjects drifted, and one named
 * Avalith as the recipient). Idempotent: an existing reply prefix in any case, with or without the space, is normalized
 * rather than doubled. Deliberately NOT truncated to SUBJECT_MAX_CHARS: the inherited text is already compliant and a reply
 * prefix must never cut it.
 */
export function reminderSubject(step1Subject: string): string {
  const base = step1Subject.trim().replace(REPLY_PREFIX, "").trim();
  return `Re: ${base}`;
}
