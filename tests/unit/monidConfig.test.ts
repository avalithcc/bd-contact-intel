import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getMonidConfig } from "@/lib/monid/config";

const KEY = "monid_live_FAKEKEY0000";

describe("getMonidConfig", () => {
  it("refuses outside Vercel production even with a key", () => {
    const r = getMonidConfig({ VERCEL_ENV: "preview", MONID_API_KEY: KEY });
    assert.deepEqual(r, { ok: false, reason: "not_production" });
    assert.ok(!JSON.stringify(r).includes(KEY));
  });

  it("names the missing variable, never a value, when the key is blank", () => {
    for (const blank of [undefined, "", "   "]) {
      const r = getMonidConfig({ VERCEL_ENV: "production", MONID_API_KEY: blank });
      assert.deepEqual(r, { ok: false, reason: "missing_env", missing: ["MONID_API_KEY"] });
    }
  });

  it("returns the key and the default base url in production", () => {
    const r = getMonidConfig({ VERCEL_ENV: "production", MONID_API_KEY: ` ${KEY} ` });
    assert.deepEqual(r, { ok: true, config: { apiKey: KEY, baseUrl: "https://api.monid.ai" } });
  });

  it("honours MONID_API_BASE_URL and strips trailing slashes", () => {
    const r = getMonidConfig({ VERCEL_ENV: "production", MONID_API_KEY: KEY, MONID_API_BASE_URL: "https://example.test/" });
    assert.ok(r.ok);
    assert.equal(r.config.baseUrl, "https://example.test");
  });

  it("refuses a base url override that is not https, naming the variable and never the value", () => {
    for (const bad of ["http://example.test", "ftp://example.test", "example.test", "not a url", "javascript:alert(1)"]) {
      const r = getMonidConfig({ VERCEL_ENV: "production", MONID_API_KEY: KEY, MONID_API_BASE_URL: bad });
      assert.deepEqual(r, { ok: false, reason: "invalid_base_url", variable: "MONID_API_BASE_URL" }, bad);
      assert.ok(!JSON.stringify(r).includes(bad));
    }
  });
});
