import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  emailActionHref,
  emailActionKind,
  latestOwnThreadId,
  resolveThreadReply,
  type ThreadCandidateEntry,
} from "@/lib/followUp/emailAction";

const ME = "bd-me";
const entry = (over: Partial<ThreadCandidateEntry> & { id: string }): ThreadCandidateEntry => ({
  type: "email_sent",
  at: new Date("2026-11-01T10:00:00Z"),
  actorBdId: ME,
  visible: true,
  metadata: { gmailThreadId: "t-" + over.id },
  ...over,
});

describe("emailActionKind", () => {
  it("no thread of mine -> compose", () => {
    assert.equal(emailActionKind({ hasOwnThread: false, repliedToUs: false }), "compose");
  });
  it("a reply with no thread of mine stays compose", () => {
    assert.equal(emailActionKind({ hasOwnThread: false, repliedToUs: true }), "compose");
  });
  it("a thread of mine, no reply -> insist", () => {
    assert.equal(emailActionKind({ hasOwnThread: true, repliedToUs: false }), "insist");
  });
  it("a thread of mine and they replied -> reply", () => {
    assert.equal(emailActionKind({ hasOwnThread: true, repliedToUs: true }), "reply");
  });
  it("reads the thread flag, never a 'you wrote it personally' flag", () => {
    // Regression guard (Federico Carossino, 2026-12-01). His only mail was a
    // SEQUENCE send, so `emailedByMe` is false while the Gmail thread is open
    // and repliable. Written against `emailedByMe` the decision offered a cold
    // "Correo" on a conversation already underway. If someone re-points this
    // function at a personal-mail flag, the extra property is ignored and this
    // row still has to come back "insist".
    assert.equal(
      emailActionKind({ hasOwnThread: true, repliedToUs: false, emailedByMe: false } as Parameters<
        typeof emailActionKind
      >[0]),
      "insist",
    );
  });
});

describe("emailActionHref", () => {
  it("compose keeps the existing openAction link", () => {
    assert.equal(emailActionHref("p1", "compose"), "/contacts/p1?openAction=email");
  });
  it("insist and reply use their own parameter, never openAction", () => {
    assert.equal(emailActionHref("p1", "insist"), "/contacts/p1?thread=latest");
    assert.equal(emailActionHref("p1", "reply"), "/contacts/p1?thread=latest");
  });
});

describe("latestOwnThreadId", () => {
  it("picks the thread of the newest own mail by effective time", () => {
    const entries = [
      entry({ id: "old", at: new Date("2026-10-01T00:00:00Z") }),
      entry({ id: "new", at: new Date("2026-11-20T00:00:00Z"), type: "reply_received" }),
    ];
    assert.equal(latestOwnThreadId(entries, ME), "t-new");
  });
  it("ignores other BDs' mail, hidden rows, non-mail types and rows without a thread id", () => {
    const entries = [
      entry({ id: "other", actorBdId: "bd-other", at: new Date("2026-12-01T00:00:00Z") }),
      entry({ id: "hidden", visible: false, metadata: null, at: new Date("2026-12-01T00:00:00Z") }),
      entry({ id: "note", type: "note", at: new Date("2026-12-01T00:00:00Z") }),
      entry({ id: "nothread", metadata: {}, at: new Date("2026-12-01T00:00:00Z") }),
      entry({ id: "mine", at: new Date("2026-09-01T00:00:00Z") }),
    ];
    assert.equal(latestOwnThreadId(entries, ME), "t-mine");
  });
  it("returns null when nothing qualifies", () => {
    assert.equal(latestOwnThreadId([], ME), null);
  });
});

describe("resolveThreadReply", () => {
  const entries = [entry({ id: "a" })];
  it("no request -> nothing to do", () => {
    assert.deepEqual(resolveThreadReply({ requested: undefined, entries, meId: ME }), { openThreadId: null, fallbackAction: null });
  });
  it("an unknown value is ignored", () => {
    assert.deepEqual(resolveThreadReply({ requested: "other", entries, meId: ME }), { openThreadId: null, fallbackAction: null });
  });
  it("latest with a synced thread opens it", () => {
    assert.deepEqual(resolveThreadReply({ requested: "latest", entries, meId: ME }), { openThreadId: "t-a", fallbackAction: null });
  });
  it("latest with no synced thread falls back to the normal composer", () => {
    assert.deepEqual(resolveThreadReply({ requested: "latest", entries: [], meId: ME }), { openThreadId: null, fallbackAction: "email" });
  });
});
