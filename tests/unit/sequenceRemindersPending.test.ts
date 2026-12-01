/**
 * The "pending reminders" badge on the Sequences list: every unapproved step 2 reminder on a member in the sent state,
 * whether or not the draft was ever written. The old count required the draft to exist, so a due reminder nobody had
 * generated read as zero and the row looked idle.
 *
 * Members are built through toStatMember, the same rule the SQL in pageQueries.ts states, so these cases pin the
 * definition itself and not a hand-set flag.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { listView } from "@/lib/sequences/listView";
import type { MemberState } from "@/lib/sequences/memberState";
import { DEFAULT_SCHEDULE } from "@/lib/sequences/schedule";
import { toStatMember } from "@/lib/sequences/stats";

const at = new Date("2026-11-20T13:00:00Z");

const member = (state: MemberState, reminder: { approvedAt: Date | null } | null) =>
  toStatMember({ state, sentAt: state === "sent" || state === "no_reply" ? at : null, discardReason: null, draft: { scheduledFor: null }, reminder });

const view = (...members: ReturnType<typeof member>[]) =>
  listView([{ id: "s", name: "s", createdAt: at, dailySendCap: 5, schedule: DEFAULT_SCHEDULE, companies: [], members }]).rows[0]!;

describe("pending reminders", () => {
  it("counts a sent member whose reminder was never written", () => {
    const r = view(member("sent", null));
    assert.equal(r.remindersToReview, 1);
    assert.equal(r.remindersNotWritten, 1);
    assert.equal(r.remindersWritten, 0);
  });

  it("counts a sent member with a written but unapproved reminder", () => {
    const r = view(member("sent", { approvedAt: null }));
    assert.equal(r.remindersToReview, 1);
    assert.equal(r.remindersWritten, 1);
    assert.equal(r.remindersNotWritten, 0);
  });

  it("does not count a sent member whose reminder is approved", () => {
    assert.equal(view(member("sent", { approvedAt: at })).remindersToReview, 0);
  });

  it("does not count a no_reply member: its step 2 already went out", () => {
    assert.equal(view(member("no_reply", null), member("no_reply", { approvedAt: null })).remindersToReview, 0);
  });

  it("does not count a drafted member whose step 1 has not gone out", () => {
    assert.equal(view(member("drafted", null), member("drafted", { approvedAt: null })).remindersToReview, 0);
  });

  it("splits the total into written and not written without losing anyone", () => {
    const r = view(member("sent", null), member("sent", { approvedAt: null }), member("sent", null), member("sent", { approvedAt: at }));
    assert.deepEqual([r.remindersToReview, r.remindersWritten, r.remindersNotWritten], [3, 1, 2]);
  });
});
