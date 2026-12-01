import { withEmailHistory } from "@/lib/outreach/emailHistory";
import type { OutreachHistoryMessage } from "@/lib/outreach/messagePrompt";
import { buildSequenceDraftInput } from "@/lib/sequences/draftInput";

type BuildArgs = Parameters<typeof buildSequenceDraftInput>;

/**
 * The ONE way a Sequence draft input is built from a member: the generator, the "Señales usadas" preview and the
 * subject-only regenerate all call this, so they cannot disagree about what the model was shown.
 *
 * buildSequenceDraftInput is DB-free on purpose (R6), so its `history` is always [] and the owner's own mail with this
 * contact is laid over it afterwards, exactly like the contact-record path (withEmailHistory). Without it a step 2
 * reminder is told its first email sits directly above it while the model cannot see that email.
 *
 * `readHistory` runs at most once per build, and not at all when the member has no audience (the build is null and the
 * member is held), so a build costs one extra read and never more.
 */
export async function buildSequenceDraftInputWithHistory(
  args: BuildArgs,
  readHistory: () => Promise<OutreachHistoryMessage[]>,
) {
  const built = buildSequenceDraftInput(...args);
  if (!built) return null;
  return withEmailHistory(built, await readHistory());
}
