/**
 * Single base-URL resolver for links that LEAVE the app: the task and meetings
 * digests, the Gmail reminder mail, and — the one a prospect sees — the
 * unsubscribe link in every outreach footer (see unsubscribeToken.ts).
 *
 * The default is the CRM's own domain, not the deployment's. It used to be
 * `https://bd-contact-intel.vercel.app`, copied from passwordReset.ts's note
 * about the Supabase Site URL, and 32 of the 64 bodies sent so far went out
 * with a raw vercel.app link in the opt-out footer. A cold email whose only
 * link points at an internal project name on a PaaS domain reads as spam to
 * the recipient and to the filter, which is the opposite of what a compliance
 * footer is for.
 *
 * WHY THE ENV VAR IS NOT THE SOURCE OF TRUTH. `NEXT_PUBLIC_*` is inlined at
 * BUILD time, so its value is frozen per deployment instead of being read when
 * an email is composed. Production drafts carry both hosts interleaved — same
 * sequence, same step, 19 minutes apart on 2026-12-01 — which is what a
 * build-time constant looks like across redeploys, and is NOT explained by the
 * code path, the date, the step or the sequence: all four were measured and
 * ruled out. A server-rendered link a prospect will click must not depend on
 * which build produced it, so the real domain is the default here and the
 * override is left only for a preview or staging deployment that genuinely
 * answers on another host.
 */
const PRODUCTION_SITE_URL = "https://crm.avalith.net";

/** Pure form, for testing without reading `process.env` directly. */
export function resolveSiteUrl(env: Record<string, string | undefined>): string {
  const raw = env.NEXT_PUBLIC_SITE_URL?.trim();
  if (!raw) return PRODUCTION_SITE_URL;
  return raw.endsWith("/") ? raw.slice(0, -1) : raw;
}

export function getSiteUrl(): string {
  return resolveSiteUrl(process.env);
}
