import assert from "node:assert/strict";
import { test } from "node:test";
import { emailRowsToHistory, type EmailHistoryRow } from "@/lib/outreach/emailHistory";
import type { OutreachHistoryMessage } from "@/lib/outreach/messagePrompt";

const row = (over: Partial<EmailHistoryRow>): EmailHistoryRow => ({
  direction: "outbound",
  subject: "Hello",
  bodyText: "First mail",
  bodyTruncated: false,
  sentAt: new Date("2026-11-01T10:00:00Z"),
  ...over,
});

test("rows come newest-first from the reader and leave oldest-to-newest", () => {
  const out = emailRowsToHistory([
    row({ bodyText: "newest", sentAt: new Date("2026-11-03T00:00:00Z") }),
    row({ bodyText: "oldest", sentAt: new Date("2026-11-01T00:00:00Z") }),
  ]);
  assert.deepEqual(out.map((m) => m.content.endsWith("oldest")), [true, false]);
});

test("outbound is sent, inbound is received, anything unknown is received", () => {
  const out = emailRowsToHistory([
    row({ direction: "weird" }),
    row({ direction: "inbound" }),
    row({ direction: "outbound" }),
  ]);
  assert.deepEqual(out.map((m) => m.direction), ["sent", "received", "received"]);
});

test("a truncated body is still used", () => {
  const out = emailRowsToHistory([row({ bodyText: "long thread start", bodyTruncated: true })]);
  assert.equal(out.length, 1);
  assert.match(out[0]!.content, /long thread start/);
});

test("content carries the subject, and a row with neither subject nor body is dropped", () => {
  const out = emailRowsToHistory([
    row({ subject: null, bodyText: "  " }),
    row({ subject: "Intro", bodyText: null }),
    row({ subject: " Intro ", bodyText: " Hi " }),
  ]);
  assert.deepEqual(out.map((m) => m.content), ["Subject: Intro\n\nHi", "Subject: Intro"]);
});

test("pure: does not mutate its input and a second call gives the same result", () => {
  const rows = [row({ bodyText: "b", sentAt: new Date("2026-11-02T00:00:00Z") }), row({ bodyText: "a" })];
  const snapshot = JSON.stringify(rows);
  const first = emailRowsToHistory(rows);
  assert.equal(JSON.stringify(rows), snapshot);
  assert.deepEqual(emailRowsToHistory(rows), first);
});

test("the fetched history overrides the builder's empty one, not the other way round", async () => {
  // The whole feature is this override. `buildPersonMessageInput` returns
  // `history: []` on purpose (R6: it never reads message content), so written
  // as `{ history, ...built }` the empty array would win, every draft would
  // silently go back to being a cold email, and nothing would fail — no error,
  // no type complaint, just a worse message. That is why it is a named
  // function and why this assertion exists.
  const { withEmailHistory } = await import("@/lib/outreach/emailHistory");
  const built = { history: [] as OutreachHistoryMessage[], senderName: "Cristian", channel: "email" as const };
  const history: OutreachHistoryMessage[] = [
    { sentAt: new Date("2026-11-16T12:00:00Z"), direction: "sent", content: "Subject: Primera\n\nhola" },
  ];

  const input = withEmailHistory(built, history);

  assert.deepEqual(input.history, history, "the fetched history must reach the prompt");
  assert.equal(input.senderName, "Cristian", "everything else the builder produced survives");
  assert.equal(input.channel, "email");
  assert.deepEqual(built.history, [], "the builder's own object is not mutated");
});

/**
 * The quoted tail is OUR OWN pitch coming back inside the contact's reply. Left in, the model reads it as part of what
 * the contact said. These pin the WIRING — quotedReply.ts owns the rule and is tested on its own; what can break here
 * is the call going missing, or the row array being mutated on the way through.
 */
test("a quoted tail is cut out of the history content, CRLF included", () => {
  const rows: EmailHistoryRow[] = [
    {
      direction: "inbound",
      subject: "Re: equipos",
      bodyText: "Gracias, ahora no es buen momento.\r\n\r\nEl mar, 3 feb 2026, C <c@x.test> escribió:\r\n> Hola, te escribo porque\r\n> armamos equipos senior.",
      bodyTruncated: false,
      sentAt: new Date("2026-02-03T10:00:00Z"),
    },
  ];
  const [msg] = emailRowsToHistory(rows);
  assert.ok(msg);
  assert.equal(msg.content.includes("armamos equipos senior"), false, "our own pitch must not come back as theirs");
  assert.match(msg.content, /Gracias, ahora no es buen momento\./);
});

test("an interleaved reply survives whole: the strip refuses rather than eat the answers", () => {
  const rows: EmailHistoryRow[] = [
    {
      direction: "inbound",
      subject: null,
      bodyText: "Hola,\n\n> cuantos devs?\n3 seniors.\n> desde cuando?\nDesde marzo.",
      bodyTruncated: false,
      sentAt: new Date("2026-02-03T10:00:00Z"),
    },
  ];
  const [msg] = emailRowsToHistory(rows);
  assert.ok(msg);
  assert.match(msg.content, /3 seniors\./);
  assert.match(msg.content, /Desde marzo\./);
});

test("stripping never mutates the caller's rows", () => {
  const body = "Gracias.\r\n\r\nEl mar, 3 feb 2026, C <c@x.test> escribió:\r\n> viejo\r\n> texto";
  const rows: EmailHistoryRow[] = [
    { direction: "inbound", subject: "s", bodyText: body, bodyTruncated: false, sentAt: new Date("2026-02-03T10:00:00Z") },
  ];
  emailRowsToHistory(rows);
  assert.equal(rows[0]!.bodyText, body);
});
