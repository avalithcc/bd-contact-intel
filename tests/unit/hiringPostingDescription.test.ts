import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_POSTING_DESCRIPTION_CHARS,
  normalizePostingDescription,
} from "@/lib/hiring/postingDescription";

test("decodes named, numeric and double-escaped entities", () => {
  assert.equal(
    normalizePostingDescription("R&amp;D 3 &gt; 2 &quot;lead&quot; it&#39;s&nbsp;here &#233;"),
    'R&D 3 > 2 "lead" it\'s here é',
  );
  // Greenhouse escapes the HTML itself, and nbsp arrives as &amp;nbsp;.
  assert.equal(normalizePostingDescription("&lt;p&gt;a&amp;nbsp;b&lt;/p&gt;"), "a b");
});

test("sentences across </p><p> do not concatenate", () => {
  const out = normalizePostingDescription("&lt;p&gt;Own the architecture:&lt;/p&gt;&lt;p&gt;Define service boundaries&lt;/p&gt;");
  assert.equal(out, "Own the architecture:\nDefine service boundaries");
});

test("br, li, div and headings each become a newline", () => {
  const out = normalizePostingDescription("<h2>Title</h2><ul><li>one</li><li>two</li></ul><div>three</div>four<br/>five");
  assert.equal(out, "Title\none\ntwo\nthree\nfour\nfive");
});

test("runs of 3+ newlines collapse to 2 and horizontal whitespace collapses", () => {
  assert.equal(normalizePostingDescription("a\n\n\n\n\nb   \t c"), "a\n\nb c");
});

test("output is capped at the limit and cut on a word boundary, not mid-word", () => {
  const word = "abcdefghi "; // 10 chars incl. space
  const out = normalizePostingDescription(word.repeat(2000)) as string;
  assert.ok(out.length <= MAX_POSTING_DESCRIPTION_CHARS);
  assert.ok(out.length > MAX_POSTING_DESCRIPTION_CHARS - 20);
  for (const w of out.split(" ")) assert.equal(w, "abcdefghi");

  // Cap lands inside the long "b" word, which must be dropped whole.
  const long = `${"a".repeat(MAX_POSTING_DESCRIPTION_CHARS - 3)} ${"b".repeat(50)}`;
  assert.equal(normalizePostingDescription(long), "a".repeat(MAX_POSTING_DESCRIPTION_CHARS - 3));
});

test("null, undefined, blank and tags-only input return null, never an empty string", () => {
  for (const input of [null, undefined, "", "   \n\t ", "<p></p><br/>", "&lt;p&gt;&amp;nbsp;&lt;/p&gt;"]) {
    assert.equal(normalizePostingDescription(input), null);
  }
});

test("plain text with no HTML survives unchanged", () => {
  const text = "We build payment rails.\n\nYou will own the ledger.";
  assert.equal(normalizePostingDescription(text), text);
});

test("calling twice with the same input gives the same result", () => {
  const input = "<p>Hello &amp; welcome</p><p>Second</p>";
  assert.equal(normalizePostingDescription(input), normalizePostingDescription(input));
});

test("a NUL byte never survives (Postgres refuses 0x00 in text), raw, or via a numeric entity", () => {
  assert.equal(normalizePostingDescription("a\u0000b"), "ab");
  assert.equal(normalizePostingDescription("a&#0;b")?.includes("\u0000"), false);
  assert.equal(normalizePostingDescription("\u0000\u0000"), null);
});

test("other C0 controls and DEL are stripped, while tab and newline still behave as whitespace", () => {
  assert.equal(normalizePostingDescription("a\u0001b\u001Fc\u007Fd"), "abcd");
  assert.equal(normalizePostingDescription("a&#1;b"), "ab");
  assert.equal(normalizePostingDescription("one\ttwo\nthree"), "one two\nthree");
});
