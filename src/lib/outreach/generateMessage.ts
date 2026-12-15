/**
 * Shared "call the model and turn its output into a result" step for the
 * outreach message generator, used by both generateOutreachMessage
 * (src/app/(app)/outreach/actions.ts, the LinkedIn-triage view) and
 * generatePersonOutreachMessageAction (src/app/(app)/contacts/messageActions.ts,
 * the record page + bulk action). Not itself a "use server" action file —
 * only its two callers are, keeping this a plain importable helper.
 *
 * Centralizes the one genuinely risky bit: the email channel asks the model
 * for a bare JSON {subject, body} object (see the "email" branch of
 * buildOutreachMessagePrompt), which is a real output-format parsing risk —
 * a model can wrap it in a code fence, add stray text, or ignore the format
 * — handled by parseEmailModelOutput (src/lib/outreach/emailOutputParsing.ts).
 */
import { generateText } from "ai";
import { GatewayError } from "@ai-sdk/gateway";
import {
  buildOutreachMessagePrompt,
  senderSignOff,
  subjectCompanyName,
  type BuildOutreachMessagePromptInput,
} from "@/lib/outreach/messagePrompt";
import { extractOutreachSignals, type OutreachSignal } from "@/lib/outreach/messageSignals";
import { parseEmailModelOutput, parseSubjectModelOutput, capBody, MAX_BODY_CHARS, type ParsedEmailMessage } from "@/lib/outreach/emailOutputParsing";
import { bannedTermsInBody, describeViolations, validateSubject } from "@/lib/outreach/subjectRules";
import { repairClosing } from "@/lib/outreach/closingRule";
import { repairAddressForm, ustedMarkersInBody } from "@/lib/outreach/addressFormRule";
import { timeframeClaimsInBody } from "@/lib/outreach/payrollConversionRule";
import { wrongRegisterMarkersInBody } from "@/lib/outreach/spanishRegisterRule";
import { repeatsAny } from "@/lib/outreach/subjectDifference";
import { addSpanishOpeningMarks } from "@/lib/outreach/spanishMarks";
import type { MessageLanguage } from "@/lib/outreach/messageLanguage";
import { formatEmailDraft } from "@/lib/outreach/emailDraftFormat";
import type { OutreachChannel } from "@/lib/outreach/channel";

// Model id verified against the live AI Gateway catalog
// (https://ai-gateway.vercel.sh/v1/models) at implementation time — highest
// released Sonnet version available. Re-check that endpoint before bumping
// this if Anthropic ships a newer Sonnet.
const OUTREACH_MODEL = "anthropic/claude-sonnet-5";

// The email channel's body target (90-150 words) is noticeably longer than
// the LinkedIn DM's (60-100 words) and also carries a subject line and JSON
// framing overhead — a higher ceiling avoids truncating a valid response
// mid-JSON, while still bounding a misbehaving/looping generation.
//
// The cap counts REASONING tokens too: claude-sonnet-5 spends 190-500 tokens thinking before the ~300-token answer, so
// the old 500/350 cut the JSON off (finishReason "length", truncated or empty text) for roughly half the members of a
// Sequence. The headroom below leaves room for the thinking and the answer; the prompt still bounds the answer length.
/**
 * The budget is NOT sized to the visible answer. OUTREACH_MODEL thinks before
 * it writes: on `anthropic/claude-sonnet-5`, omitting a `thinking` setting runs
 * ADAPTIVE thinking with effort defaulting to `high`, and thinking tokens are
 * output tokens that come out of this same allowance. The drafts themselves are
 * tiny — a JSON object whose body is capped at MAX_BODY_CHARS (2000 chars,
 * roughly 500 tokens) — so the old 2000/1500 left the model a few hundred
 * tokens of reasoning before the answer got cut off mid-JSON. The call then
 * came back `finishReason: "length"` and the UI said "el borrador generado
 * llegó en un formato inesperado", intermittently, because how much a prompt
 * makes the model think varies with the contact.
 *
 * 16000 is Anthropic's documented default for a non-streaming request. Unused
 * allowance is NOT billed — only tokens actually produced are — so a budget
 * this far above the visible answer costs nothing except when the reasoning
 * genuinely needs it, which is exactly the case that used to fail.
 */
export const MAX_OUTPUT_TOKENS: Record<OutreachChannel, number> = {
  email: 16000,
  linkedin: 16000,
};

export type GenerateOutreachMessageResult =
  | {
      ok: true;
      channel: OutreachChannel;
      // linkedin: the DM text. email: "Asunto: <subject>\n\n<body>" — kept
      // as one renderable/copyable string for the existing display, while
      // `subject`/`body` below carry the parts separately (e.g. for the
      // "Usar en correo" prefill).
      message: string;
      subject?: string;
      body?: string;
      historyCount: number;
      signals: OutreachSignal[];
    }
  | {
      ok: false;
      errorKey: GenerateOutreachErrorKey;
      // Only with `timeframeStated`: the periods that were refused, as timeframeClaimsInBody returns them (accent-stripped and lowercased,
      // which is enough to name them back to the BD; mapping to the original text would be a guess), so the surface can quote them.
      timeframes?: string[];
      // Only with `wrongRegister`: the second-person forms that contradicted the register asked for, quoted back so the
      // BD reads WHY rather than "try again". Accents intact here, unlike `timeframes`, because this check keeps them.
      registerForms?: string[];
    };

export type GenerateOutreachErrorKey = "notFound" | "gatewayNotConfigured" | "generationFailed" | "invalidModelOutput" | "bannedVocabulary" | "timeframeStated" | "wrongRegister" | "runOutOfTime";

/**
 * How many extra generations a rejected subject is worth. Capped because every attempt is a paid call.
 *
 * Read this before trusting it: measured against production on 2026-11-16, 22 of 28 live subjects (78.6%) broke the
 * rule. If retries were independent draws from that distribution, two of them would still leave ~49% broken — so the
 * retry is a NET, not the cure. The cure is meant to be the rewritten rule 5 (which no longer pushes vendor framing at
 * a model that has no hiring data to work from) plus the fact that each retry is told exactly what it broke, which
 * makes the draws anything but independent. How much that helps is NOT yet known.
 *
 * `scripts/measure/subject-rule-violations.ts` answers it against live data, and answering it is the point: the last
 * attempt at this problem shipped unmeasured and was still failing weeks later. Re-run it before concluding anything.
 */
export const SUBJECT_RETRY_ATTEMPTS = 2;

/**
 * The options every subject check receives, built in ONE place so the full-generation path and the subject-only path
 * cannot drift (the subject-only path once passed only the sender, silently skipping the company check).
 * The company is the SAME name the prompt writes into its `Company:` line (the posting company's display name, then the
 * contact's), because the model copies that name into the "Avalith <-> {company}:" header and the check compares against it.
 */
export function subjectRuleOptions(input: BuildOutreachMessagePromptInput): { senderName: string; companyName: string | null } {
  return { senderName: input.senderName, companyName: subjectCompanyName(input.company, input.contact.companyName) };
}

/**
 * Regenerates while the subject or the body breaks the vendor-vocabulary rule, telling the model exactly what it broke.
 *
 * The two ends differ on purpose. A subject that still breaks the rule after the retries is returned and logged: a BD can
 * edit one line. A BODY that still carries banned vocabulary is NOT returned: `null` makes the caller fail the generation
 * visibly. The subject's log-and-return is what let 81.5% of live subjects break the rule unnoticed, and the body must not
 * repeat it. Approval refuses such a body too (approvalChecks.checkBodyVocabulary), so the two locks do not rely on each
 * other - both now exempt the recipient's OWN company name, and they are fed the SAME two candidate names (the posting
 * company's display name and the person's own `company`) so that a draft this loop accepted cannot be refused at
 * approval for the one word the BD has no way to change. Review caught that asymmetry before it shipped.
 */
async function retryUntilRulesPass(
  first: ParsedEmailMessage,
  ctx: { system: string; prompt: string; input: BuildOutreachMessagePromptInput; generate: typeof generateText },
): Promise<{ accepted: ParsedEmailMessage } | { refusal: "bannedVocabulary" } | { refusal: "timeframeStated"; timeframes: string[] }> {
  const subjectOpts = subjectRuleOptions(ctx.input);
  // Both spellings: the posting company's display name and the contact's own can differ, and the body may use either.
  const bodyCompanyNames = [subjectOpts.companyName, ctx.input.contact.companyName];
  let current = first;

  for (let attempt = 1; attempt <= SUBJECT_RETRY_ATTEMPTS; attempt++) {
    const violations = validateSubject(current.subject, subjectOpts);
    const bodyTerms = bannedTermsInBody(current.body, bodyCompanyNames);
    // Spanish only, and on the model's prose as returned: the compliance footer is appended later, so there is nothing
    // to strip here (the approval-time check does strip it, because by then the footer is part of the stored body).
    //
    // Measured on the REPAIRED text, so a retry is only ever spent on what the repair cannot fix. A draft whose single
    // slip is "el suyo" would otherwise burn a model call to be told something withSpanishMarks fixes for free on the
    // way out; what survives repairAddressForm is `usted`, and that is worth a retry because no substitution fixes it.
    const usted = ctx.input.language === "es" ? ustedMarkersInBody(repairAddressForm(current.body)) : [];
    const timeframes = statedTimeframes(current, ctx.input);
    const register = wrongRegister(current, ctx.input);
    if (violations.length === 0 && bodyTerms.length === 0 && usted.length === 0 && timeframes.length === 0 && register.length === 0) {
      return { accepted: withSpanishMarks(current, ctx.input.language, senderSignOff(ctx.input.senderName, ctx.input.senderTitle)) };
    }

    const feedback = [
      violations.length ? `the subject "${current.subject}" was REJECTED because ${describeViolations(violations)}. Write a different subject that obeys every subject rule` : null,
      bodyTerms.length ? `the body was REJECTED because it used the banned vendor ${bodyTerms.length > 1 ? "terms" : "term"} ${bodyTerms.map((t) => `"${t}"`).join(", ")}. Rewrite the body without them, describing what Avalith does in plain words instead` : null,
      usted.length ? `the body was REJECTED because it addressed the reader as usted (${usted.map((t) => `"${t}"`).join(", ")}). Rewrite it addressing the reader as tú throughout, keeping everything it says` : null,
      timeframes.length ? `the message stated a concrete timeframe (${timeframes.map((t) => `"${t}"`).join(", ")}). The period for the move to payroll must stay open: rewrite it with no number of months or any other period ("after some months"), keeping everything else` : null,
      // Names the forms found AND the register asked for, because "wrong register" alone leaves the model to guess
      // which way to go, and it guessed tú both times in a hand test. Spelled "vos"/"tú" the way the instruction does.
      register.length
        ? `the body used the ${ctx.input.register === "voseo" ? "tú" : "vos"} forms (${register.map((t) => `"${t}"`).join(", ")}) where this message must address the reader as "${ctx.input.register === "voseo" ? "vos" : "tú"}". Rewrite it in that form throughout, keeping everything it says`
        : null,
    ].filter(Boolean).join(". Also, ");
    const { text, finishReason } = await ctx.generate({
      model: OUTREACH_MODEL,
      system: ctx.system,
      prompt: `${ctx.prompt}\n\nYour previous attempt was rejected: ${feedback}. Keep everything that was not rejected.`,
      maxOutputTokens: MAX_OUTPUT_TOKENS.email,
    });

    if (finishReason === "length") break;
    const reparsed = parseEmailModelOutput(text);
    if (!reparsed) break;
    current = reparsed;
  }

  const remaining = validateSubject(current.subject, subjectOpts);
  if (remaining.length > 0) {
    console.error(
      `[outreach] subject still breaks the rule after ${SUBJECT_RETRY_ATTEMPTS} retries: ${JSON.stringify({ subject: current.subject, violations: remaining })}`,
    );
  }
  const remainingBody = bannedTermsInBody(current.body, bodyCompanyNames);
  if (remainingBody.length > 0) {
    console.error(`[outreach] body still carries banned vocabulary after ${SUBJECT_RETRY_ATTEMPTS} retries, draft discarded: ${JSON.stringify(remainingBody)}`);
    return { refusal: "bannedVocabulary" };
  }
  // A stated timeframe is REFUSED, like banned vocabulary and unlike `usted`: no substitution can remove a period from a
  // clause without rewriting it, and nothing downstream (approval) checks this rule, so keeping the draft would ship it.
  // See payrollConversionRule.ts. Only reachable with the payroll offer on, which is a per-draft BD click, so the
  // automatic path's spent-signal cost described below does not apply.
  const remainingTimeframes = statedTimeframes(current, ctx.input);
  if (remainingTimeframes.length > 0) {
    console.error(`[outreach] draft still states a timeframe for the payroll offer after ${SUBJECT_RETRY_ATTEMPTS} retries, draft discarded: ${JSON.stringify(remainingTimeframes)}`);
    return { refusal: "timeframeStated", timeframes: remainingTimeframes };
  }
  // A persistent usted is LOGGED AND KEPT, where persistent banned vocabulary is discarded, and the difference is
  // deliberate. On the automatic path, discarding the draft makes the consumer record a refusal - and `recordOutcome`
  // stamps consumed_at before it branches on drafted-vs-refused, so the company's hiring signal is permanently spent
  // and the producer will not mint another for 30 days. Paying that for a pronoun is not a trade worth making: banned
  // vendor vocabulary is a promise to the market, an address form is a line a BD rewrites in five seconds.
  //
  // This is NOT the log-and-return that let 81.5% of live subjects break their rule unnoticed, because nothing here
  // ships: approval REFUSES the same body (approvalChecks.checkBodyAddressForm, reason usted_address_form), so the
  // draft cannot be sent until someone fixes the line. The log is for noticing a model that keeps doing it.
  const remainingUsted = ctx.input.language === "es" ? ustedMarkersInBody(repairAddressForm(current.body)) : [];
  if (remainingUsted.length > 0) {
    console.error(`[outreach] body still addresses the reader as usted after ${SUBJECT_RETRY_ATTEMPTS} retries, kept for approval to refuse: ${JSON.stringify(remainingUsted)}`);
  }
  // LOGGED AND KEPT, the `usted` call and not the timeframe one, for the same reason and on the same condition: a wrong
  // register is a line a BD rewrites in five seconds, not a promise to the market, and on the automatic path a refusal
  // permanently spends the company's hiring signal for 30 days. The condition is what makes it safe - approval REFUSES
  // the same body (approvalChecks.checkRegister, reason wrong_register), so nothing ships while it is wrong. Without
  // that half this would be the log-and-return that let 81.5% of live subjects break their rule unnoticed.
  //
  // NOT REPAIRED, unlike the usted POSSESSIVE. Swapping "tienes" for "tenés" is a clean substitution on its own, but a
  // body that says "si tú tienes" would come back "si tú tenés", which is broken Spanish: the pronoun has to move with
  // the verb, and that is rewriting, not substituting. Same wall `usted` hits.
  const remainingRegister = wrongRegister(current, ctx.input);
  if (remainingRegister.length > 0) {
    console.error(`[outreach] body is in the wrong register after ${SUBJECT_RETRY_ATTEMPTS} retries, kept for approval to refuse: ${JSON.stringify({ asked: ctx.input.register ?? "neutral", found: remainingRegister })}`);
  }
  return { accepted: withSpanishMarks(current, ctx.input.language, senderSignOff(ctx.input.senderName, ctx.input.senderTitle)) };
}

/**
 * The stated periods in a draft's subject and body, ONLY when the sender enabled the payroll offer, so every other draft
 * is untouched. Language-independent on purpose: the offer can be made in any language, unlike the usted check. The
 * subject is checked as well because no subject rule precludes a number of months (validateSubject has no such
 * violation; the prompt only says the subject is "not a sentence describing an offer"), and the offer instruction
 * says to keep it out of the subject line. No footer to strip: the compliance footer is appended after generation.
 */
function statedTimeframes(m: ParsedEmailMessage, input: BuildOutreachMessagePromptInput): string[] {
  if (input.mayOfferPayrollConversion !== true) return [];
  return [...timeframeClaimsInBody(m.subject), ...timeframeClaimsInBody(m.body)];
}

/**
 * The second-person forms in the BODY that contradict the register this draft was asked for; empty for any language but
 * Spanish, and empty when the body carries no distinguishing form at all, which is the common case.
 *
 * BODY ONLY, unlike the timeframe check and deliberately so: the subject is "Avalith <-> {company}: {topic}", a
 * relationship header with no verb addressed to anyone, so it has no register to get wrong. If the subject rule ever
 * allows a sentence again, this is the line to revisit.
 *
 * RUNS IN BOTH DIRECTIONS, including for the default `neutral`. That half is not new behaviour the owner asked for - it
 * is the ban he already stated ("es muy muy informal eso. NO lo quiero en ningun correo saliente") finally being
 * checked. It was stated in the prompt and in the glossary and enforced nowhere, and 5 of the 7 stored drafts where the
 * register is visible are in voseo (scripts/measure/register-markers-in-stored-drafts.ts).
 *
 * No footer to strip here: the compliance footer is appended after generation. The approval-time check does strip it,
 * and must, because a RETIRED opt-out sentence carries "prefieres" - see spanishRegisterRule.ts.
 */
function wrongRegister(m: ParsedEmailMessage, input: BuildOutreachMessagePromptInput): string[] {
  if (input.language !== "es") return [];
  return wrongRegisterMarkersInBody(m.body, input.register ?? "neutral");
}

/**
 * The last thing every draft passes through, on BOTH exits of the retry loop. Spanish opens a question with ¿ and the
 * model keeps forgetting: both drafts the automatic path wrote on 2026-11-19 ended in "?" with no "¿".
 *
 * Repaired rather than retried: it is orthography, so the fix cannot change meaning, and a retry would spend a model
 * call on a punctuation mark. Repaired rather than asked for in the prompt, because a prompt instruction is a
 * request - 78.6% of live subjects once broke a rule that was written there.
 *
 * The usted POSSESSIVES are repaired here for the same reason, added 2026-12-11 at the owner's request after a refusal
 * told him to change "el suyo" to "el tuyo" by hand: a check that can name the fix should apply it. Only the
 * possessives - `usted` itself still reaches a human, because removing it leaves the verb in the wrong person. See
 * repairAddressForm in addressFormRule.ts. Applied to the BODY only: a subject has no second person to address.
 */
function withSpanishMarks(m: ParsedEmailMessage, language: MessageLanguage, signOff: string): ParsedEmailMessage {
  const repaired = language === "es" ? repairAddressForm(m.body) : m.body;
  // Logged, or the repair is invisible: it is specifically what stops the `usted` line below from ever firing for a
  // possessive, so without this a model that keeps writing "el suyo" would leave no trace anywhere.
  if (repaired !== m.body) console.error(`[outreach] repaired an usted possessive in a Spanish draft: ${JSON.stringify(ustedMarkersInBody(m.body))}`);
  // The CLOSING (closingRule.ts) is added here too, for the same reason and with the same log: the prompt now requires
  // "Quedo a la espera de tu respuesta." + "Saludos,", but a prompt instruction is a request. Before 2026-12-15 no
  // generated email carried one (0 of 85 untouched drafts). BODY only, and EMAIL only: this function is the email exit;
  // the LinkedIn DM path below never calls it, so a DM stays byte-identical.
  //
  // `signOff` is passed so the closing lands ABOVE a name line the model wrote, never below it: see repairClosing.
  const closed = repairClosing(repaired, language, signOff);
  if (closed !== repaired) console.error(`[outreach] repaired the closing of a ${language} draft (added or normalised the closing salutation)`);
  return { ...m, subject: addSpanishOpeningMarks(m.subject, language), body: addSpanishOpeningMarks(closed, language) };
}

/**
 * `invalidModelOutput` has two causes that look identical to the person
 * staring at "el borrador generado llegó en un formato inesperado" — the answer
 * was cut off at `maxOutputTokens`, or it came back as something other than the
 * bare JSON object the prompt asks for. Neither used to be logged, so a
 * production failure left nothing to diagnose, and the fix (see the note on
 * MAX_OUTPUT_TOKENS) had to be reasoned out from the model's documented
 * thinking defaults instead of read off a log line.
 *
 * Logs a BOUNDED prefix: enough to tell a truncated JSON from a prose preamble
 * or a code fence, without writing an entire prospect-facing draft into the
 * platform logs on every failure.
 */
function logInvalidOutput(why: string, channel: OutreachChannel, finishReason: string, text: string): void {
  console.error(
    `[outreach] invalidModelOutput (${why}): ${JSON.stringify({
      channel,
      finishReason,
      textLength: text.length,
      textPrefix: text.slice(0, 200),
    })}`,
  );
}

export type GenerateSubjectResult = { ok: true; subject: string } | { ok: false; errorKey: "generationFailed" | "invalidModelOutput" | "gatewayNotConfigured" | "unchanged" };

/**
 * Extra rounds allowed when a regenerated subject is only a repeat of one the BD already rejected. A button that
 * sometimes hands back the same string reads as broken (production, 2026-11-20: five clicks, one identical subject),
 * so a repeat is retried; but each round is a paid model call, so it is capped rather than looped until different.
 *
 * Worst case per click: (1 + SUBJECT_DIFFERENT_RETRIES) rounds x (1 + SUBJECT_RETRY_ATTEMPTS) calls = 3 x 3 = 9 model
 * calls, and only when every round both repeats AND breaks a subject rule. A typical click is 1 call.
 */
export const SUBJECT_DIFFERENT_RETRIES = 2;

/**
 * Rewrites ONLY the subject of an email whose body is already written ("Regenerar solo el asunto").
 *
 * The body goes INTO the prompt (see `subjectOnly` in messagePrompt.ts) so the new subject matches the email that will
 * actually be sent. Each round runs the same validate-and-retry as a full generation, because a subject regenerated on
 * demand is exactly where a BD will notice the vendor vocabulary this rule exists to keep out. A round whose subject
 * repeats a rejected one (see subjectDifference.ts) is retried with every rejected subject in the prompt; if the last
 * round still repeats, the outcome is `unchanged` so the caller can tell the BD instead of storing the repeat.
 */
export async function runGenerateOutreachSubject(
  input: BuildOutreachMessagePromptInput & { subjectOnly: { existingBody: string; rejectedSubjects?: string[] } },
  generate: typeof generateText = generateText,
): Promise<GenerateSubjectResult> {
  const rejected = (input.subjectOnly.rejectedSubjects ?? []).filter((x) => x.trim() !== "");

  async function round(): Promise<GenerateSubjectResult> {
    const { system, prompt } = buildOutreachMessagePrompt({ ...input, subjectOnly: { ...input.subjectOnly, rejectedSubjects: rejected } });

    async function attempt(extra: string): Promise<string | null> {
      const { text, finishReason } = await generate({
        model: OUTREACH_MODEL,
        system,
        prompt: `${prompt}${extra}`,
        maxOutputTokens: MAX_OUTPUT_TOKENS.email,
      });
      if (finishReason === "length") {
        logInvalidOutput("subject truncated at maxOutputTokens", "email", finishReason, text);
        return null;
      }
      const parsed = parseSubjectModelOutput(text);
      if (!parsed) logInvalidOutput("subject did not parse as {subject}", "email", finishReason, text);
      return parsed;
    }

    let subject = await attempt("");
    if (!subject) return { ok: false, errorKey: "invalidModelOutput" };

    for (let i = 0; i < SUBJECT_RETRY_ATTEMPTS; i++) {
      const violations = validateSubject(subject, subjectRuleOptions(input));
      if (violations.length === 0) return { ok: true, subject };
      const next = await attempt(
        `\n\nYour previous attempt used the subject "${subject}", which was REJECTED because ${describeViolations(violations)}. Write a different subject that obeys every subject rule.`,
      );
      if (!next) break;
      subject = next;
    }

    const remaining = validateSubject(subject, subjectRuleOptions(input));
    if (remaining.length > 0) {
      console.error(`[outreach] regenerated subject still breaks the rule: ${JSON.stringify({ subject, violations: remaining })}`);
    }
    return { ok: true, subject };
  }

  try {
    for (let i = 0; i <= SUBJECT_DIFFERENT_RETRIES; i++) {
      const r = await round();
      if (!r.ok) return r;
      if (!repeatsAny(r.subject, rejected)) return r;
      rejected.push(r.subject);
    }
    return { ok: false, errorKey: "unchanged" };
  } catch (error) {
    console.error("runGenerateOutreachSubject failed", error);
    if (GatewayError.isInstance(error) && (error.statusCode === 401 || error.statusCode === 403)) {
      return { ok: false, errorKey: "gatewayNotConfigured" };
    }
    return { ok: false, errorKey: "generationFailed" };
  }
}

export async function runGenerateOutreachMessage(
  input: BuildOutreachMessagePromptInput,
  historyCount: number,
  generate: typeof generateText = generateText,
): Promise<GenerateOutreachMessageResult> {
  const { system, prompt } = buildOutreachMessagePrompt(input);
  const signals = extractOutreachSignals(input);

  try {
    const { text, finishReason } = await generate({
      model: OUTREACH_MODEL,
      system,
      prompt,
      maxOutputTokens: MAX_OUTPUT_TOKENS[input.channel],
    });

    // A cut-off answer is never usable, even when the truncated text happens to parse.
    if (finishReason === "length") {
      logInvalidOutput("truncated at maxOutputTokens", input.channel, finishReason, text);
      return { ok: false, errorKey: "invalidModelOutput" };
    }

    if (input.channel === "email") {
      const parsed = parseEmailModelOutput(text);
      if (!parsed) {
        logInvalidOutput("did not parse as {subject, body}", input.channel, finishReason, text);
        return { ok: false, errorKey: "invalidModelOutput" };
      }

      // The subject rule is checked, not merely requested. See subjectRules.ts for why: it was stated in the prompt for
      // weeks while 10 of the last 25 live subjects broke it. A violation costs a retry that NAMES what was broken.
      const outcome = await retryUntilRulesPass(parsed, { system, prompt, input, generate });
      if ("refusal" in outcome) return outcome.refusal === "timeframeStated" ? { ok: false, errorKey: "timeframeStated", timeframes: outcome.timeframes } : { ok: false, errorKey: outcome.refusal };
      const { accepted } = outcome;
      return {
        ok: true,
        channel: "email",
        message: formatEmailDraft(accepted.subject, accepted.body),
        subject: accepted.subject,
        body: accepted.body,
        historyCount,
        signals,
      };
    }

    // The DM gets the SAME repair the email body gets (withSpanishMarks above), because the prompt asks for the opening
    // "¿"/"¡" on BOTH channels — languageInstruction in messagePrompt.ts states it for Spanish with no channel condition.
    //
    // This line used to DELETE every mark, with a comment saying the prompt asked for that. It did, once: the marks were
    // banned to sound like a real chat message, and the owner reversed it on 2026-11-19 ("corregí el signo de
    // interrogación"). addSpanishOpeningMarks was then added for the email path, the prompt instruction was rewritten to
    // demand the marks on every channel, and this stripper was simply left behind. So the prompt ordered the marks and
    // this deleted them, on every Spanish DM, until 2026-12-14. Dropping "¿" is a spelling mistake in Spanish that every
    // reader notices, not a register, and these go to Argentina and the whole region.
    //
    // The lesson, which cost two separate bugs in this file: when a rule is stated for every channel, check every
    // channel's EXIT path, and never trust a comment that tells you what the prompt says — read the prompt.
    // addSpanishOpeningMarks is a no-op for any language but Spanish, so no channel condition is needed here either.
    const cleaned = addSpanishOpeningMarks(text, input.language).trim();
    if (!cleaned) return { ok: false, errorKey: "generationFailed" };
    // Same cap as the email body (MAX_BODY_CHARS) — a degenerate or
    // injection-influenced response could otherwise push an unbounded DM
    // into the dialog just like an unbounded email body would.
    const message = capBody(cleaned, MAX_BODY_CHARS);
    // The prompt offers the payroll move on LinkedIn too, so the same period check must run on the DM. It REFUSES at once
    // instead of retrying like the email flow: the DM path has no retry loop, and a second loop would need its own copy
    // of the cleaning above (mark stripping, trim, cap), which would drift from this one. A DM is a click-driven,
    // single-message action ("Try again" is the answer the refusal copy gives), so the cost of refusing is one more
    // click; the cost of the alternative was a second pipeline to keep in step. A DM that states a period is never ok:true.
    const dmTimeframes = input.mayOfferPayrollConversion === true ? timeframeClaimsInBody(message) : [];
    if (dmTimeframes.length > 0) {
      console.error(`[outreach] LinkedIn message states a timeframe for the payroll offer, discarded: ${JSON.stringify(dmTimeframes)}`);
      return { ok: false, errorKey: "timeframeStated", timeframes: dmTimeframes };
    }
    // REFUSED on the DM, where the email path logs and keeps, and the difference is not inconsistency: it is what is
    // downstream. An email draft that comes out in the wrong register is caught again at approval (checkRegister), so
    // keeping it costs nothing and saves a spent hiring signal. A DM has no retry loop and NO APPROVAL GATE - the BD
    // copies it straight into LinkedIn - so log-and-keep here would simply send it. The cost of refusing is one click,
    // which is the same trade the timeframe check above makes, and "Try again" is what the refusal copy says.
    //
    // This is also the exact shape of the bug that shipped on this very branch: a rule the prompt states for both
    // channels, enforced on one channel's exit path only. The email loop is three screens up; this is the other exit.
    const dmRegister = input.language === "es" ? wrongRegisterMarkersInBody(message, input.register ?? "neutral") : [];
    if (dmRegister.length > 0) {
      console.error(`[outreach] LinkedIn message is in the wrong register, discarded: ${JSON.stringify({ asked: input.register ?? "neutral", found: dmRegister })}`);
      return { ok: false, errorKey: "wrongRegister", registerForms: dmRegister };
    }
    return { ok: true, channel: "linkedin", message, historyCount, signals };
  } catch (error) {
    // Missing/invalid AI Gateway credentials (no AI_GATEWAY_API_KEY locally,
    // no OIDC token on Vercel) surface as an authentication failure from the
    // gateway itself — worth a distinct, actionable error message rather
    // than the generic "generation failed". The Gateway wraps *every*
    // failure (auth, 402 insufficient credits, 429 rate limit, ...) in its
    // own GatewayError subclasses before it ever reaches generateText's
    // caller — it is never an APICallError here, so that's what must be
    // checked (confirmed by reading node_modules/@ai-sdk/gateway: doGenerate
    // catches and rethrows via asGatewayError() for every error, including
    // ones raised before any HTTP call, like a missing OIDC token).
    console.error("runGenerateOutreachMessage failed", error);
    if (GatewayError.isInstance(error) && (error.statusCode === 401 || error.statusCode === 403)) {
      return { ok: false, errorKey: "gatewayNotConfigured" };
    }
    return { ok: false, errorKey: "generationFailed" };
  }
}
