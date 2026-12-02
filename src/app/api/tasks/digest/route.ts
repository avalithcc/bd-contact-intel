import { NextResponse } from "next/server";
import { unstable_rethrow } from "next/navigation";
import { isValidBearer } from "@/lib/cronAuth";
import { getSiteUrl } from "@/lib/config/siteUrl";
import { argentinaDayBoundaries } from "@/lib/tasks/argentinaDate";
import { buildDigestEmail, groupDigestTasks, selectExpiringFollowUps } from "@/lib/tasks/digest";
import {
  claimDigestSend,
  getDigestTasksForAllBds,
  getExpiringFollowUpsForAllBds,
  getLastSentDigestAtByBd,
  getRecentBounceRowsForAllBds,
  markDigestFailed,
  markDigestSent,
} from "@/lib/tasks/digestQueries";
import { earliestBounceWindowStart, selectBounceRowsByBd } from "@/lib/tasks/digestBounces";
import { buildDigestRecipients, groupDigestTaskRowsByBd } from "@/lib/tasks/digestRecipients";
import { getClosingTendersForDigest, getTenderDigestRecipients } from "@/lib/tenders/digestQueries";
import { loadTenderDigestPlan } from "@/lib/tenders/digestGate";
import { tenderCount } from "@/lib/tasks/digestTenders";
import { digestRunHasFailure } from "@/lib/tasks/digestOutcome";
import { sanitizeSendError } from "@/lib/tasks/sendErrorSanitizer";
import { sendDigestEmail } from "@/lib/mailer/smtpMailer";

/**
 * Daily 08:30 America/Argentina/Buenos_Aires task-reminder digest (owner
 * decisions, task-reminders backlog). Triggered by Vercel Cron
 * (`30 11 * * *` UTC — see vercel.json) or manually with the same bearer
 * token, same convention as src/app/api/hiring/sync/route.ts. Excluded from
 * the Supabase session gate in src/lib/supabase/middleware.ts's CRON_ROUTES
 * allowlist.
 *
 * `?dryRun=1` (still gated by CRON_SECRET) renders every BD's digest
 * without claiming a task_digest_send row or sending anything — the preview
 * mode required before this cron is trusted with a real send.
 *
 * A `pending` claim whose run died before sending (crash, timeout) is
 * reclaimed by a later run once it is older than
 * `ABANDONED_CLAIM_THRESHOLD_MS` (src/lib/tasks/digestClaim.ts) — otherwise
 * that BD would silently never get a digest for that day again. A `sent`
 * row is never resent; a `failed` row is never auto-retried (deliberate
 * operator retry, see `taskDigestSend`'s schema comment).
 *
 * Response status signals the scheduler (digest-hardening backlog): 200 for
 * "all sent" / "nothing to send" / a dry run, non-2xx (500) when at least
 * one BD's send failed this run — including a failure after reclaiming an
 * abandoned row — so Vercel's cron monitoring can see the failed run
 * instead of a silent 200. See `digestRunHasFailure`
 * (src/lib/tasks/digestOutcome.ts).
 *
 * To trigger a real run manually:
 *   curl -H "Authorization: Bearer $CRON_SECRET" \
 *     https://<your-deployment>.vercel.app/api/tasks/digest
 * To preview without sending:
 *   curl -H "Authorization: Bearer $CRON_SECRET" \
 *     "https://<your-deployment>.vercel.app/api/tasks/digest?dryRun=1"
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface DigestResult {
  bdId: string;
  bdEmail: string;
  sent: boolean;
  skippedReason?: "no_open_tasks_due" | "dry_run" | "already_claimed" | "send_failed";
  subject?: string;
  counts?: { today: number; overdue: number; yesterday: number; expiringFollowUps: number; tenders: number; bounces: number };
  error?: string;
}

export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization");
  if (!isValidBearer(authHeader, process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const dryRun = url.searchParams.get("dryRun") === "1";

  const now = new Date();
  const boundaries = argentinaDayBoundaries(now);
  const siteBaseUrl = getSiteUrl();

  const rows = await getDigestTasksForAllBds(boundaries.tomorrowStartUtc);
  const byBd = groupDigestTaskRowsByBd(rows);

  // Follow-ups about to expire (same predicate as the expiry job). A BD with these and NO tasks is not in `byBd`, so the loop
  // runs over the union of both: that BD, the one most likely to be ignoring the CRM, is exactly who needs the warning.
  const followUpRows = await getExpiringFollowUpsForAllBds(boundaries.today);
  const followUpsByBd = new Map<string, typeof followUpRows>();
  for (const r of followUpRows) followUpsByBd.set(r.bdId, [...(followUpsByBd.get(r.bdId) ?? []), r]);

  // Tender deadlines, admin-only like the section. Unowned ones (and those owned by a non-admin) go to every admin, so the admin list is read only when there is a tender. The loop below runs over the
  // union of all three sources: a BD with no tasks and a closing tender is exactly who must not be skipped.
  // Paused module (TENDERS_ENABLED): nothing is read, so no tender reaches any recipient.
  const tenderPlan = await loadTenderDigestPlan(now, { getClosing: (n) => getClosingTendersForDigest(n), getRecipients: () => getTenderDigestRecipients() });

  // Bounces Gmail sync recorded on each BD's own mailbox since their last sent digest (7 days at most, 24h when they have none).
  // A BD whose only news is a bounce must not be skipped either, so they join the recipient union.
  // Order matters: the last-sent map decides how far back the bounce read must reach, so it is read FIRST and the read
  // is bounded by the earliest window across the BDs rather than by a flat 7 days.
  const lastSentByBd = await getLastSentDigestAtByBd();
  const bounceRows = await getRecentBounceRowsForAllBds(earliestBounceWindowStart(now, lastSentByBd));
  const bouncesByBd = selectBounceRowsByBd(bounceRows, lastSentByBd, now);

  const recipients = buildDigestRecipients(byBd, followUpsByBd, tenderPlan, bouncesByBd);

  const results: DigestResult[] = [];

  for (const [bdId, recipient] of recipients) {
    const first = { bdEmail: recipient.bdEmail, bdName: recipient.bdName };
    const groups = groupDigestTasks(recipient.tasks, boundaries);
    const expiring = selectExpiringFollowUps(followUpsByBd.get(bdId) ?? [], boundaries.today);
    const email = buildDigestEmail({ name: first.bdName, email: first.bdEmail }, groups, siteBaseUrl, expiring, recipient.tenders, undefined, recipient.bounces);

    if (!email) {
      results.push({ bdId, bdEmail: first.bdEmail, sent: false, skippedReason: "no_open_tasks_due" });
      continue;
    }

    const counts = {
      today: groups.today.length,
      overdue: groups.overdue.length,
      yesterday: groups.yesterday.length,
      expiringFollowUps: expiring.length,
      tenders: tenderCount(recipient.tenders),
      bounces: recipient.bounces.length,
    };

    if (dryRun) {
      results.push({
        bdId,
        bdEmail: first.bdEmail,
        sent: false,
        skippedReason: "dry_run",
        subject: email.subject,
        counts,
      });
      continue;
    }

    // Claim BEFORE sending — a retried or duplicated cron invocation for
    // the same (bd, Argentina date) never sends twice (idempotency rule).
    // Also reclaims an abandoned `pending` row from a run that died before
    // sending — see claimDigestSend's doc comment.
    const claimedId = await claimDigestSend(bdId, boundaries.today, now);
    if (!claimedId) {
      results.push({ bdId, bdEmail: first.bdEmail, sent: false, skippedReason: "already_claimed" });
      continue;
    }

    try {
      await sendDigestEmail({ to: first.bdEmail, subject: email.subject, html: email.html, text: email.text });
      await markDigestSent(claimedId, {
        subject: email.subject,
        todayCount: counts.today,
        overdueCount: counts.overdue,
        yesterdayCount: counts.yesterday,
      });
      results.push({ bdId, bdEmail: first.bdEmail, sent: true, subject: email.subject, counts });
    } catch (error) {
      unstable_rethrow(error);
      const sanitized = sanitizeSendError(error);
      await markDigestFailed(claimedId, sanitized);
      results.push({ bdId, bdEmail: first.bdEmail, sent: false, skippedReason: "send_failed", error: sanitized });
    }
  }

  const status = digestRunHasFailure(results) ? 500 : 200;
  return NextResponse.json({ date: boundaries.today, dryRun, results }, { status });
}
