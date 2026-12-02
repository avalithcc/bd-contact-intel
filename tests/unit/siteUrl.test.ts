/**
 * Unit tests for src/lib/config/siteUrl.ts — the one base-URL resolver every
 * link that leaves the app builds from: the digests, the Gmail reminder mail,
 * and the unsubscribe link a prospect sees in each outreach footer.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveSiteUrl } from "@/lib/config/siteUrl";

test("resolveSiteUrl uses NEXT_PUBLIC_SITE_URL when set, without a trailing slash", () => {
  assert.equal(resolveSiteUrl({ NEXT_PUBLIC_SITE_URL: "https://example.com/" }), "https://example.com");
  assert.equal(resolveSiteUrl({ NEXT_PUBLIC_SITE_URL: "https://example.com" }), "https://example.com");
});

/**
 * The exact host is asserted on purpose. 32 of the 64 bodies sent so far carried
 * a raw `bd-contact-intel.vercel.app` opt-out link, which reads as spam to the
 * recipient and to the filter, so reverting this default must fail here rather
 * than in a prospect's inbox.
 */
test("resolveSiteUrl falls back to the CRM's own domain when unset, never the deployment host", () => {
  assert.equal(resolveSiteUrl({}), "https://crm.avalith.net");
});

/**
 * A blank or whitespace-only override must take the default, not produce an
 * empty base that would render the footer link as a bare path. `NEXT_PUBLIC_*`
 * is inlined at build time, so an unset var in one deployment is exactly how
 * both hosts ended up interleaved in production.
 */
test("a blank or whitespace-only override falls back, and never to a PaaS host", () => {
  for (const env of [{}, { NEXT_PUBLIC_SITE_URL: "" }, { NEXT_PUBLIC_SITE_URL: "   " }]) {
    assert.equal(resolveSiteUrl(env), "https://crm.avalith.net");
    assert.doesNotMatch(resolveSiteUrl(env), /vercel\.app/);
  }
});
