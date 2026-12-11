/**
 * The SINGLE source of the sender's postal address and the opt-out text for Sequence email (CAN-SPAM). Nothing else
 * under src/lib/sequences may carry these strings (tests/unit/sequencesNoHardcodedAddress.test.ts enforces it), so a
 * later change of office is an edit to this file only.
 *
 * Keyed by the ADDRESS the recipient's audience resolves to (resolveComplianceAudience in complianceAudience.ts):
 * "mdp" for Argentina, "miami" for every other located country. The key is mandatory, not a default. A contact with no
 * audience (no location signal, or an embargoed jurisdiction) has NO address: the system refuses to send rather than pick
 * one, because a wrong country's address is still a compliance failure. Do not add a fallback here. The keys of
 * COMPLIANCE_CONFIG are about the postal address only. The opt-out sentence is the audience's OTHER field: it is keyed by
 * LANGUAGE in OPT_OUT_TEXT below, because the two are independent (a Spanish email can carry the Miami address).
 *
 * `Ste G` is confirmed against the primary Florida record (search.sunbiz.org, document P18000083350). Commercial
 * aggregators report `Ste K`; they are wrong and are not a source for this field.
 */
import type { AudienceLanguage, ComplianceAddress } from "./complianceAudience";

export interface AddressComplianceEntry {
  /** One line, exactly as it must appear in the message. */
  readonly postalAddress: string;
}

export type ComplianceConfig = Readonly<Partial<Record<ComplianceAddress, AddressComplianceEntry>>>;

/**
 * The opt-out instruction, keyed by the audience's language. The per-recipient link is appended after it by the footer
 * builder. The keys are AudienceLanguage (es | en) on purpose: that is all the compliance audience ever resolves to
 * (audienceOfCountry, fromPostingBucket). MessageLanguage also has "pt", but that belongs to the one-off message dialog,
 * which has no footer; a "pt" entry here would be unreachable.
 *
 * Each sentence names the word a recipient can reply with ("unsubscribe", "baja"), and that word MUST be one the advisory
 * detector recognises (PHRASES in optOutPhrases.ts), or we would tell people to do something the system ignores. The
 * detector also strips every sentence here before matching (ALL_OPT_OUT_TEXTS), so quoting our footer never raises a prompt.
 */
export const OPT_OUT_TEXT: Readonly<Record<AudienceLanguage, string>> = {
  en: "To stop these emails: reply \"unsubscribe\" or Email preferences",
  es: "Para no recibir más correos: responde \"baja\" o Preferencias de correo",
};

/**
 * The words the unsubscribe link is rendered ON in the HTML part, instead of printing the raw URL (composeRelease.ts).
 * Owner's choice of wording, 2026-12-11: the printed URL was ~85 of the footer's ~220 characters and was the thing that
 * made it read as a mailing.
 *
 * TWO constraints, both load-bearing, both checked by tests/unit/optOutLinkLabel.test.ts rather than trusted:
 *
 * 1. The label is the LAST token of its sentence above. `htmlToOutboundText` renders a labelled anchor as
 *    `label <href>`, so the URL is inserted immediately after the label when the text/plain alternative is derived
 *    from the HTML. At the end of the sentence that leaves the sentence verbatim and the URL after it; anywhere else
 *    the URL splits the sentence, the detector's verbatim strip (ALL_OPT_OUT_TEXTS) stops matching, and a prospect
 *    who replies quoting our own footer raises a FALSE opt-out request.
 * 2. The label must not itself be a phrase the detector recognises (PHRASES in optOutPhrases.ts). It is what SURVIVES
 *    the strip, so "Darme de baja", "Desuscribirme", "Cancelar suscripción", "Unsubscribe" and "Remove me" are all
 *    unusable here — every one of them was measured tripping the detector. And the label cannot be added to the strip
 *    list to get around that: "Unsubscribe" on its own is exactly what a person replies, so stripping it would delete
 *    real opt-out requests.
 */
export const OPT_OUT_LINK_LABEL: Readonly<Record<AudienceLanguage, string>> = {
  en: "Email preferences",
  es: "Preferencias de correo",
};

/**
 * Sentences we no longer SEND but must still recognise.
 *
 * `ALL_OPT_OUT_TEXTS` is what the reply detector strips before looking for an opt-out request (optOutPhrases.ts) and
 * what the send gate accepts (complianceFooter.ts#hasFooter). Drop a retired sentence from it and a reply quoting an
 * email we already sent stops being stripped — the quoted "baja" then reads as a fresh request and raises a false
 * opt-out prompt. Every email ever sent is forever, so this list only ever grows.
 *
 * Shortened on 2026-11-17 at the owner's request: the footer read as four lines in a plain-text email and the prose
 * wrapped. The replyable word is unchanged, because it must stay one the detector recognises (PHRASES below).
 */
const RETIRED_OPT_OUT_TEXTS: Readonly<Record<AudienceLanguage, readonly string[]>> = {
  en: [
    "If you would rather not receive further emails from us, use the link below or simply reply with \"unsubscribe\".",
    // Retired 2026-12-11, when the sentence moved its link onto OPT_OUT_LINK_LABEL. Still carried by every draft
    // generated before that day and not yet released, so the gate must keep accepting it and the detector stripping it.
    "To stop receiving these emails, use the link or reply \"unsubscribe\".",
    // Never actually sent: the first wording of that same change, trimmed again the same day before it shipped. Kept
    // because a surplus entry here costs nothing and a missing one costs a false opt-out on a contact who never asked.
    "To stop receiving these emails, reply \"unsubscribe\" or go to Email preferences",
  ],
  es: [
    "Si prefieres no recibir más correos nuestros, usa el enlace de abajo o simplemente responde a este mensaje con la palabra \"baja\".",
    "Para no recibir más correos, usa el enlace o responde \"baja\".",
    "Para no recibir más correos, responde \"baja\" o entra en Preferencias de correo",
  ],
};

/**
 * Every sentence ever sent, grouped by the language it was sent IN. `ALL_OPT_OUT_TEXTS` flattens this for the send gate
 * and the reply detector, which do not care about language.
 *
 * Anything that infers a draft's language FROM its footer does care, and reading only the current sentence makes it
 * quietly stop recognising every draft written before the last rewording — which is exactly what happened to
 * `scripts/measure/draft-language-mismatch.ts` the moment the sentence changed: 44 stored drafts became "unknown".
 */
export const OPT_OUT_TEXTS_BY_LANGUAGE: Readonly<Record<AudienceLanguage, readonly string[]>> = {
  en: [OPT_OUT_TEXT.en, ...RETIRED_OPT_OUT_TEXTS.en],
  es: [OPT_OUT_TEXT.es, ...RETIRED_OPT_OUT_TEXTS.es],
};

/** Every sentence, current and retired: what the send gate accepts and what the detector strips. */
export const ALL_OPT_OUT_TEXTS: readonly string[] = Object.values(OPT_OUT_TEXTS_BY_LANGUAGE).flat();

export const COMPLIANCE_CONFIG: ComplianceConfig = {
  miami: {
    postalAddress: "Avalith Corporation, 470 Ansin Blvd Ste G, Hallandale, FL 33009, USA",
  },
  mdp: {
    postalAddress: "Avalith, Formosa 2531, B7600 Mar del Plata, Buenos Aires, Argentina",
  },
};

/**
 * How old `email_account.last_synced_at` may be before a REMINDER is held instead of sent (reply detection needs the
 * Gmail sync to have seen any reply). 26h = the 24h daily Vercel safety net (`/api/gmail/sync` in vercel.json, the only
 * cadence this repo itself guarantees) + the spec's 2h grace. The real cadence is pg_cron every 2 minutes, but pinning
 * the check to that would hold nearly every reminder whenever pg_cron is paused; pinning it to the guarantee holds only
 * when the guarantee is actually missed. If the daily net ever stops being the floor, drop this to 2min + 2h.
 */
export const SEQUENCE_SYNC_STALE_MS = 26 * 60 * 60 * 1000;
