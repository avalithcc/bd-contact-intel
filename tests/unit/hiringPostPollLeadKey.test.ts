import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeProfileKey } from "@/lib/csv";
import { buildPostSignalRows } from "@/lib/hiring/postPoll";

// Invented fixtures only: the repo is public.
const leadFor = (postUrl: string) => buildPostSignalRows("00000000-0000-4000-8000-000000000001", "linkedin.com/in/someone-else", [{ postUrl, text: "t", reason: "r" }]).leads[0]!;
const post = (slug: string) => `https://www.linkedin.com/posts/${slug}_we-are-hiring-activity-7000000000000000001-AbCd`;

describe("a lead's authorProfileKey is what person.profile_key would hold for that author", () => {
  for (const slug of ["acme-manager", "jos%C3%A9-garc%C3%ADa", "josé-garcía", "a%26b", "Mixed-Case"]) {
    it(`matches normalizeProfileKey of the author's own profile URL: ${slug}`, () => {
      assert.equal(leadFor(post(slug)).authorProfileKey, normalizeProfileKey(`https://www.linkedin.com/in/${slug}`));
    });
  }

  it("is null together with authorSlug for the bare ugcPost form", () => {
    const lead = leadFor("https://www.linkedin.com/posts/ugcPost-7000000000000000001-AbCd");
    assert.deepEqual([lead.authorSlug, lead.authorProfileKey], [null, null]);
  });

  it("collapses a raw-accent slug and its percent-encoded form onto one key, so one person is not two leads", () => {
    const raw = leadFor(post("jos\u00e9-garc\u00eda")).authorProfileKey;
    const encoded = leadFor(post("jos%C3%A9-garc%C3%ADa")).authorProfileKey;
    assert.equal(raw, encoded);
    assert.ok(raw !== null && raw.startsWith("linkedin.com/in/"));
  });
});
