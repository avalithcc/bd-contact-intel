/**
 * The closing every outreach EMAIL body ends with, in ONE place: the sentence that tells the model (messagePrompt.ts
 * builds rule 11 and the exemplars from CLOSING_LINES) and the repair that fixes what it returned (generateMessage.ts).
 * Same pairing as addressFormRule.ts and spanishRegisterRule.ts, for the same reason: a prompt instruction is a
 * request, not a constraint, so the instruction and the check are built from one constant and cannot drift.
 *
 * THE SHAPE (owner decision): two lines, a nudge and then a greeting, separated by a blank line.
 *
 *   Quedo a la espera de tu respuesta.
 *
 *   Saludos,
 *
 * WHY THE WORDING IS "QUEDO A LA ESPERA DE" AND NOT "QUEDO ATENTO A". The owner first asked for "Quedo atento a tu
 * respuesta". `bd` has NO gender column - 4 BDs, one with a female first name - so "atento" misgenders 25% of the team
 * on every email, and nothing in the schema can derive which form to write. "Quedo a la espera de" is the same
 * courtesy with no gendered word in it. Do not "improve" it back to "atento"; GENDERED_CLOSING_PATTERNS below rewrites
 * the model's own "atento/atenta" to this line for the same reason.
 *
 * "tu respuesta" is identical in tuteo and voseo, so this copy has NO SpanishRegister branch (spanishRegisterRule.ts).
 *
 * REPAIRED, NOT REFUSED. A missing greeting is cosmetically trivial and deterministically repairable, unlike
 * `wrong_register`, where no substitution is correct. There is deliberately no approval check for this.
 */
import type { MessageLanguage } from "./messageLanguage";

/**
 * TOTAL on purpose, like PAGE_LOCALE in messageLanguage.ts: a Record keyed by MessageLanguage, not a lookup with a
 * default. A new MessageLanguage must fail to compile here instead of silently receiving another language's closing.
 */
export const CLOSING_LINES: Record<MessageLanguage, { nudge: string; salutation: string }> = {
  es: { nudge: "Quedo a la espera de tu respuesta.", salutation: "Saludos," },
  en: { nudge: "Looking forward to hearing from you.", salutation: "Best regards," },
  pt: { nudge: "Fico no aguardo da sua resposta.", salutation: "Atenciosamente," },
};

/** The rendered two-line block: nudge, a blank line, then the greeting. */
export function closingTextFor(language: MessageLanguage): string {
  const { nudge, salutation } = CLOSING_LINES[language];
  return `${nudge}\n\n${salutation}`;
}

/**
 * Gendered Spanish first-person closings the model may write ("Quedo atento a tu respuesta"). Each is rewritten to the
 * neutral nudge, never refused: the substitution says the same thing, and a gendered line reaching a prospect
 * misgenders the sender. Exported so a test reads the list instead of transcribing it.
 *
 * Matches "quedo atento/atenta/atento/a/atent@" with an optional "a|ante tu respuesta|tus comentarios|tus noticias",
 * plus an optional final period or exclamation mark. Mid-sentence uses are rewritten too, lowercased.
 */
export const GENDERED_CLOSING_PATTERNS: readonly RegExp[] = [
  /\bquedo\s+atent(?:o\/a|a\/o|[oa])(?:\s+(?:a|ante)\s+tu\s+respuesta|\s+(?:a|ante)\s+tus\s+(?:comentarios|noticias))?[ \t]*[.!]?/gi,
];

function normalizeGenderedClosing(body: string, language: MessageLanguage): string {
  if (language !== "es") return body;
  const { nudge } = CLOSING_LINES.es;
  let out = body;
  for (const pattern of GENDERED_CLOSING_PATTERNS) {
    out = out.replace(pattern, (match: string, offset: number, whole: string) => {
      const before = whole.slice(0, offset);
      const atSentenceStart = before.trim() === "" || /(?:^|[\n.!?])\s*$/.test(before);
      return atSentenceStart ? nudge : nudge.charAt(0).toLowerCase() + nudge.slice(1);
    });
  }
  return out;
}

/**
 * A greeting line the model may write instead of ours. Whole line only, so prose that merely contains "saludos" never
 * counts. Accent-insensitive on purpose (the line is lowercased and accent-stripped before the test).
 */
const SALUTATION_LINE =
  /^(?:saludos(?: cordiales)?|un saludo(?: cordial)?|un cordial saludo|cordiales saludos|cordialmente|atentamente|un abrazo|best regards|best|kind regards|warm regards|regards|sincerely|cheers|atenciosamente|abracos|um abraco|cordialmente|saudacoes|saudacoes cordiais)\s*[,.!]*$/;

/** How many trailing non-blank lines are searched. Three covers greeting + a name + a title; more risks matching prose. */
const CLOSING_WINDOW_LINES = 3;

function plain(line: string): string {
  return line
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase();
}

function tailLines(body: string): string[] {
  return body
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "")
    .slice(-CLOSING_WINDOW_LINES);
}

/** True when the body already ends with an acceptable greeting: ours, or a reasonable variant the model wrote. */
export function bodyHasClosing(body: string, _language: MessageLanguage): boolean {
  return tailLines(body).some((line) => SALUTATION_LINE.test(plain(line)));
}

/**
 * Appends the closing when the body lacks one; returns the body unchanged otherwise. Idempotent. The gendered Spanish
 * variants are normalised first. When the model wrote the nudge but forgot the greeting, only the greeting is added,
 * so the nudge is never doubled.
 *
 * `signOff` is the exact line the prompt handed the model (senderSignOff in messagePrompt.ts), and it is the reason this
 * function takes a third argument at all. When no signature is appended, rule 11 asks for the closing and THEN that
 * name line. A model that writes the name but forgets the closing used to get:
 *
 *     ¿Tendrías 15 minutos la semana próxima?
 *     Cristian Civita, COO de Avalith
 *     Quedo a la espera de tu respuesta.
 *     Saludos,
 *
 * - the greeting BELOW the signature, which is backwards. Matched against the exact string rather than guessed, so a
 * body whose last line merely resembles a name is never cut. Omit it and the closing simply goes at the end, which is
 * correct for every email where a signature block follows (all 4 BDs on 2026-12-15).
 */
export function repairClosing(body: string, language: MessageLanguage, signOff?: string): string {
  const normalized = normalizeGenderedClosing(body, language);
  if (bodyHasClosing(normalized, language)) return normalized;
  const trimmed = normalized.replace(/\s+$/, "");
  const { nudge, salutation } = CLOSING_LINES[language];
  const lines = trimmed.split("\n");
  const last = lines[lines.length - 1]?.trim() ?? "";
  if (last === nudge) return `${trimmed}\n\n${salutation}`;
  // The model wrote its sign-off but no closing: the closing belongs ABOVE that line, not after it.
  if (signOff && signOff.trim() !== "" && last === signOff.trim()) {
    const above = lines.slice(0, -1).join("\n").replace(/\s+$/, "");
    return `${above}\n\n${closingTextFor(language)}\n\n${last}`;
  }
  return `${trimmed}\n\n${closingTextFor(language)}`;
}
