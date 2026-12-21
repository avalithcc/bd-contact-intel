import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import type { generateText } from "ai";
import {
  BATCH_SIZE,
  JUDGE_SYSTEM_PROMPT,
  attributeAuthor,
  judgeHiringPosts,
  parsePostVerdicts,
  type PostToJudge,
} from "@/lib/hiring/postJudge";

type Generate = typeof generateText;
type Reply = { text: string; finishReason: string } | Error;

/** A scripted model: replies are consumed in call order; every call is recorded. */
function scripted(replies: Reply[]) {
  const calls: { prompt: string; system: string; maxOutputTokens: number; model: string }[] = [];
  const generate = (async (args: { prompt: string; system: string; maxOutputTokens: number; model: string }) => {
    calls.push({ prompt: args.prompt, system: args.system, maxOutputTokens: args.maxOutputTokens, model: args.model });
    const reply = replies[calls.length - 1];
    if (!reply) throw new Error("scripted model ran out of replies");
    if (reply instanceof Error) throw reply;
    return reply;
  }) as unknown as Generate;
  return { generate, calls };
}

const answer = (rows: { n: number; relevant: boolean; reason?: string }[]) =>
  JSON.stringify(rows.map((r) => ({ reason: "ok", ...r })));

/** The model says yes to every id it was shown in a prompt. */
function yesToAll(prompt: string) {
  const ids = [...prompt.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
  return answer(ids.map((n) => ({ n, relevant: true })));
}

const posts = (from: number, count: number): PostToJudge[] =>
  Array.from({ length: count }, (_, i) => ({ id: from + i, text: `We are hiring engineer number ${from + i}` }));

describe("attributeAuthor", () => {
  it("returns own when the author slug in the url is the queried profile", () => {
    const url = "https://www.linkedin.com/posts/jane-doe-1a2b3c_we-are-hiring-activity-7000000000000000001-AbCd";
    assert.equal(attributeAuthor(url, "jane-doe-1a2b3c"), "own");
  });

  it("returns reshare when the author slug is somebody else", () => {
    const url = "https://www.linkedin.com/posts/someone-else_we-are-hiring-activity-7000000000000000001-AbCd";
    assert.equal(attributeAuthor(url, "jane-doe-1a2b3c"), "reshare");
  });

  // One fixture per URL shape observed in real data (slugs and text invented). The author slug is always what precedes
  // the first underscore; the suffix after it varies and must not matter.
  const shapes: [string, string][] = [
    ["-activity- suffix", "https://www.linkedin.com/posts/acme-person_we-are-growing-the-team-activity-7000000000000000001-AbCd"],
    ["-ugcPost- suffix", "https://www.linkedin.com/posts/acme-person_hiring-for-the-platform-team-ugcPost-7000000000000000002-XyZ1"],
    ["-share- suffix", "https://www.linkedin.com/posts/acme-person_senior-analyst-ii-share-7000000000000000003"],
    ["bare _activity- with no text slug", "https://www.linkedin.com/posts/acme-person_activity-7000000000000000004-QwEr"],
    ["no recognisable suffix", "https://www.linkedin.com/posts/acme-person_a-long-text-slug-that-was-cut-off-mid-wor"],
    ["percent-encoded author", "https://www.linkedin.com/posts/acme-hotel-%26-casino_a-new-era-ugcPost-7000000000000000005-ZzZz"],
  ];
  for (const [name, url] of shapes) {
    it(`attributes the ${name} shape to the slug before the first underscore`, () => {
      const author = url.includes("%26") ? "acme-hotel-&-casino" : "acme-person";
      assert.equal(attributeAuthor(url, author), "own");
      assert.equal(attributeAuthor(url, "someone-else"), "reshare");
    });
  }

  it("returns unknown for a bare ugcPost url even when its hash contains an underscore", () => {
    assert.equal(attributeAuthor("https://www.linkedin.com/posts/ugcPost-7000000000000000006-ab_c", "ugcpost-7000000000000000006-ab"), "unknown");
  });

  it("returns unknown for the ugcPost form, which carries no author slug", () => {
    const url = "https://www.linkedin.com/posts/ugcPost-7000000000000000002-XyZ1";
    assert.equal(attributeAuthor(url, "jane-doe-1a2b3c"), "unknown");
  });

  it("returns unknown, not reshare, for a url that matches neither form", () => {
    assert.equal(attributeAuthor("https://www.linkedin.com/feed/update/urn:li:activity:1", "jane"), "unknown");
    assert.equal(attributeAuthor("", "jane"), "unknown");
  });

  it("compares slugs case-insensitively and ignores percent-encoding", () => {
    const url = "https://www.linkedin.com/posts/Jane-D%C3%B3e_text-activity-1-AbCd";
    assert.equal(attributeAuthor(url, "jane-dóe"), "own");
  });

  it("returns unknown when the queried profile slug is empty, never own or reshare", () => {
    const url = "https://www.linkedin.com/posts/jane-doe_text-activity-1-AbCd";
    assert.equal(attributeAuthor(url, ""), "unknown");
  });
});

describe("parsePostVerdicts", () => {
  const valid = new Set([10, 11, 12]);

  it("keeps well-formed rows for ids in the valid set", () => {
    const out = parsePostVerdicts(answer([{ n: 10, relevant: true, reason: " opening for a dev " }]), valid);
    assert.deepStrictEqual([...out], [[10, { relevant: true, reason: "opening for a dev" }]]);
  });

  it("extracts the array from text wrapped around it", () => {
    const out = parsePostVerdicts(`Here you go:\n${answer([{ n: 11, relevant: false }])}\nDone.`, valid);
    assert.deepStrictEqual([...out.keys()], [11]);
  });

  it("drops rows whose n is outside the valid set or not an integer", () => {
    const text = answer([
      { n: 99, relevant: true },
      { n: 10.5, relevant: true },
      { n: "10" as unknown as number, relevant: true },
      { n: 12, relevant: true },
    ]);
    assert.deepStrictEqual([...parsePostVerdicts(text, valid).keys()], [12]);
  });

  it("drops rows whose relevant is not a boolean", () => {
    const text = JSON.stringify([{ n: 10, relevant: "true", reason: "x" }, { n: 11, relevant: 1, reason: "x" }]);
    assert.equal(parsePostVerdicts(text, valid).size, 0);
  });

  it("drops rows with a missing, blank or non-string reason", () => {
    const text = JSON.stringify([
      { n: 10, relevant: true },
      { n: 11, relevant: true, reason: "   " },
      { n: 12, relevant: true, reason: 5 },
    ]);
    assert.equal(parsePostVerdicts(text, valid).size, 0);
  });

  it("drops an id answered twice instead of picking one of the contradictory rows", () => {
    const text = answer([{ n: 10, relevant: true }, { n: 11, relevant: true }, { n: 10, relevant: false }, { n: 10, relevant: true }]);
    assert.deepStrictEqual([...parsePostVerdicts(text, valid).keys()], [11]);
  });

  it("returns nothing for unparseable or non-array output", () => {
    assert.equal(parsePostVerdicts("no json here", valid).size, 0);
    assert.equal(parsePostVerdicts("[ {broken", valid).size, 0);
    assert.equal(parsePostVerdicts("[1, null, \"x\"]", valid).size, 0);
  });
});

describe("judgeHiringPosts", () => {
  it("never sends an empty or whitespace-only post and reports it as unjudged, not as relevant false", async () => {
    const model = scripted([{ text: answer([{ n: 2, relevant: true }]), finishReason: "stop" }]);
    const result = await judgeHiringPosts(
      [
        { id: 1, text: "" },
        { id: 2, text: "Hiring a backend dev" },
        { id: 3, text: "  \n\t " },
      ],
      model.generate,
    );
    assert.equal(model.calls.length, 1);
    assert.ok(!/^1\. /m.test(model.calls[0]!.prompt) && !/^3\. /m.test(model.calls[0]!.prompt));
    assert.deepStrictEqual([...result.verdicts.keys()], [2]);
    assert.deepStrictEqual(result.unjudged, [1, 3]);
    assert.equal(result.verdicts.has(1), false);
  });

  it("makes no model call at all when every post is empty", async () => {
    const model = scripted([]);
    const result = await judgeHiringPosts([{ id: 1, text: "" }, { id: 2, text: " " }], model.generate);
    assert.equal(model.calls.length, 0);
    assert.deepStrictEqual(result.unjudged, [1, 2]);
  });

  it("lists posts the model skipped as unjudged", async () => {
    const model = scripted([{ text: answer([{ n: 1, relevant: false }]), finishReason: "stop" }]);
    const result = await judgeHiringPosts(posts(1, 3), model.generate);
    assert.deepStrictEqual([...result.verdicts.keys()], [1]);
    assert.deepStrictEqual(result.unjudged, [2, 3]);
  });

  it("yields no verdicts for a batch cut off by length, and the next batch still lands", async () => {
    const all = posts(1, BATCH_SIZE + 2);
    const model = scripted([
      { text: yesToAll(all.slice(0, BATCH_SIZE).map((p) => `${p.id}. x`).join("\n")), finishReason: "length" },
      { text: answer([{ n: BATCH_SIZE + 1, relevant: true }, { n: BATCH_SIZE + 2, relevant: false }]), finishReason: "stop" },
    ]);
    const result = await judgeHiringPosts(all, model.generate);
    assert.equal(model.calls.length, 2);
    assert.deepStrictEqual([...result.verdicts.keys()], [BATCH_SIZE + 1, BATCH_SIZE + 2]);
    assert.deepStrictEqual(result.unjudged, all.slice(0, BATCH_SIZE).map((p) => p.id));
  });

  it("swallows a thrown error, logs it, and still runs the remaining batches", async () => {
    const all = posts(1, BATCH_SIZE + 1);
    const model = scripted([
      new Error("gateway down"),
      { text: answer([{ n: BATCH_SIZE + 1, relevant: true }]), finishReason: "stop" },
    ]);
    const logged: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void logged.push(args);
    try {
      const result = await judgeHiringPosts(all, model.generate);
      assert.deepStrictEqual([...result.verdicts.keys()], [BATCH_SIZE + 1]);
      assert.equal(result.unjudged.length, BATCH_SIZE);
    } finally {
      console.error = original;
    }
    assert.equal(logged.length, 1);
  });

  it("splits into batches of BATCH_SIZE and accounts for every post exactly once", async () => {
    const all = posts(1, BATCH_SIZE * 2 + 5);
    const prompts: string[] = [];
    // Answers yes for every id shown in the first two calls; the last call returns unreadable output.
    const generate = (async (args: { prompt: string }) => {
      prompts.push(args.prompt);
      return { text: prompts.length < 3 ? yesToAll(args.prompt) : "garbage", finishReason: "stop" };
    }) as unknown as Generate;
    const result = await judgeHiringPosts(all, generate);
    const model = { calls: prompts.map((prompt) => ({ prompt })) };
    assert.equal(model.calls.length, 3);
    const shown = model.calls.map((c) => [...c.prompt.matchAll(/^(\d+)\. /gm)].length);
    assert.deepStrictEqual(shown, [BATCH_SIZE, BATCH_SIZE, 5]);
    const accounted = [...result.verdicts.keys(), ...result.unjudged].sort((a, b) => a - b);
    assert.deepStrictEqual(accounted, all.map((p) => p.id));
  });

  // !!! READ BEFORE TOUCHING THIS DIGEST !!!
  // This pins the exact bytes of the judge prompt that was validated against 94 hand-labelled posts (16 of 16 positives,
  // zero false positives). If this assertion fails, the validated prompt CHANGED. The fix is to re-run the 94-post
  // validation and get the same result, NOT to update the digest. Updating it without re-validating defeats the test.
  it("pins the validated judge prompt, model and output cap to hardcoded literals", async () => {
    assert.equal(
      createHash("sha256").update(JUDGE_SYSTEM_PROMPT).digest("hex"),
      "a2f219bd47e4aba4b19c0e558c2f736bcf566034cfb9c40a075c7dba2a236b95",
    );
    const model = scripted([{ text: "[]", finishReason: "stop" }]);
    await judgeHiringPosts([{ id: 7, text: "Hiring" }], model.generate);
    assert.equal(model.calls[0]!.system, JUDGE_SYSTEM_PROMPT);
    assert.equal(model.calls[0]!.maxOutputTokens, 32_000);
    assert.equal(model.calls[0]!.model, "anthropic/claude-sonnet-5");
  });

  it("truncates long post text to 500 characters and sends the caller id as the item number", async () => {
    const model = scripted([{ text: "[]", finishReason: "stop" }]);
    await judgeHiringPosts([{ id: 7, text: "a".repeat(2000) }], model.generate);
    assert.equal(model.calls[0]!.prompt, `7. ${"a".repeat(500)}`);
  });

  it("throws up front on a duplicate id, naming it, before any model call", async () => {
    const model = scripted([]);
    await assert.rejects(judgeHiringPosts([{ id: 5, text: "" }, { id: 5, text: "Hiring dev" }], model.generate), /duplicate.*\b5\b/i);
    assert.equal(model.calls.length, 0);
  });

  it("reports a null text as unjudged instead of throwing", async () => {
    const model = scripted([{ text: answer([{ n: 2, relevant: true }]), finishReason: "stop" }]);
    const result = await judgeHiringPosts([{ id: 1, text: null as unknown as string }, { id: 2, text: "Hiring" }], model.generate);
    assert.deepStrictEqual([...result.verdicts.keys()], [2]);
    assert.deepStrictEqual(result.unjudged, [1]);
    assert.ok(!/^1\. /m.test(model.calls[0]!.prompt));
  });

  it("does not mutate its input and gives the same result when called twice", async () => {
    const input: PostToJudge[] = [{ id: 1, text: " " }, { id: 2, text: "Hiring" }];
    const snapshot = JSON.parse(JSON.stringify(input));
    const reply = { text: answer([{ n: 2, relevant: true }]), finishReason: "stop" };
    const first = await judgeHiringPosts(input, scripted([reply]).generate);
    const second = await judgeHiringPosts(input, scripted([reply]).generate);
    assert.deepStrictEqual(input, snapshot);
    assert.deepStrictEqual([...first.verdicts], [...second.verdicts]);
    assert.deepStrictEqual(first.unjudged, second.unjudged);
  });
});
