import { handlePostPollRequest, runPostPoll } from "@/lib/hiring/postPollRun";
import { realPostPollDeps } from "@/lib/hiring/postPollRunDeps";

// Reads the recent LinkedIn posts of the due leaders through Monid. Called by a Supabase pg_cron job (scripts/hiring-post-poll-cron.sql)
// or by hand with the bearer CRON_SECRET. Not user-facing: excluded from the session gate via SESSION_EXEMPT_ROUTES.
export const dynamic = "force-dynamic";
// runPostPoll carries its own wall-clock budget (POST_POLL_BUDGET_MS) so a person started at the deadline still ends inside this.
export const maxDuration = 300;

export async function GET(request: Request) {
  return handlePostPollRequest(request, { secret: process.env.CRON_SECRET, run: () => runPostPoll(realPostPollDeps) });
}
