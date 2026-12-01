import { EmailedByMeBadge } from "./EmailedByMeBadge";
import Link from "next/link";
import { getCurrentBd } from "@/lib/queries";
import { getDictionary, getLocale } from "@/lib/i18n/server";
import { relativeTime } from "@/lib/i18n/format";
import { getFollowUpQueuePage, type FollowUpQueueRow } from "@/lib/followUp/queueQueries";
import { FOLLOW_UP_EXPIRY_DAYS, classifyQueueItems, formatCycleDate, type OverdueItem } from "@/lib/followUp/cycle";
import { fillTemplate } from "@/lib/i18n/template";
import { argentinaCalendarDate } from "@/lib/tasks/argentinaDate";
import { InfoIcon } from "@/components/icons";
import { statusBadgeClass } from "@/lib/contacts/statusBadge";
import { emailActionHref, emailActionKind } from "@/lib/followUp/emailAction";
import { roleGroupLabel } from "@/lib/followUp/roleGroupLabel";
import { Avatar } from "@/components/Avatar";
import { initialsFromName } from "@/components/initials";
import { roleGroupPanelLabels, roleGroupPanelRows } from "@/lib/followUp/roleGroupPanelProps";
import { listPendingRemindersBySequence } from "@/lib/sequences/pendingRemindersDb";
import { alertClosing, alertSentences, daysText, rowBadges, rowMeta, summarizePendingReminders } from "@/lib/sequences/pendingRemindersQuery";
import { PostponeMenu } from "./PostponeMenu";
import { ExcludedRoleGroupChips, RoleGroupsPanel, type RoleGroupRow, type RoleGroupsLabels } from "./RoleGroupsPanel";
import { DropFollowUpButton, type DropFollowUpLabels } from "./DropFollowUpButton";

export const dynamic = "force-dynamic";

/** Closest to the automatic drop reads hottest: tomorrow danger, within 3 days warn, otherwise neutral (mockup). */
function deadlineBadgeClass(daysLeft: number): string {
  return `badge ${daysLeft <= 1 ? "badge-danger" : daysLeft <= 3 ? "badge-warn" : "badge-neutral"} no-dot`;
}

/**
 * Per-BD daily follow-up queue (openspec/changes/follow-up-queue mockup:
 * follow-up-queue.html). Read-only shell: `getFollowUpQueuePage` both reads
 * today's already-materialized rows (the common case, one round trip) and,
 * on the first view of the Argentina calendar day only, lazily materializes
 * them first — see that function's doc comment for the round-trip budget.
 *
 * The quick-action icons deep-link into the contact record's existing
 * dialogs via `?openAction=` (approved mockup fallback note: "clicking an
 * action navigates to the record with that dialog open") — no dialog markup
 * is duplicated here. "Posponer"/"Omitir hoy" (PostponeMenu.tsx) are the
 * queue's own client component + server actions, since they mutate the
 * queue row itself rather than opening a contact-record dialog.
 */
export default async function FollowUpsPage() {
  const me = await getCurrentBd();
  const dict = await getDictionary();
  const locale = await getLocale();
  const l = dict.followUpsPage;
  const qa = dict.contactRecord;

  const now = new Date();
  // Concurrent with the queue read: the reminders section never waits on, or changes, the queue.
  //
  // The `catch` is the point, not defensive noise. `Promise.all` rejects as one unit, so without it a transient error
  // or a future schema drift in the reminders aggregate would take the BD's DAILY WORK QUEUE to the error page. The
  // queue is this screen's job; the reminders section is a courtesy pointing at another screen. It degrades to absent
  // — which is why the error is logged rather than swallowed: a section that quietly stops appearing is otherwise
  // indistinguishable from one with nothing to show.
  const [rows, reminderRows] = await Promise.all([
    getFollowUpQueuePage(me.id, now),
    listPendingRemindersBySequence(me.id).catch((err: unknown) => {
      console.error(`[follow-ups] pending_reminders_read_failed ${JSON.stringify({ bdId: me.id, error: String(err) })}`);
      return [];
    }),
  ]);
  const reminderSummary = summarizePendingReminders(reminderRows);
  // follow-up-role-groups: the deny-list is already on `me` (getCurrentBd selects every bd column), so this costs no read. The per-group
  // counts are NOT read here: the panel fetches them when opened (see actions.ts).
  const excludedGroups = me.followUpExcludedRoleGroups;
  // Both objects cross into client components, so they are built by the shared producers in roleGroupPanelProps.ts,
  // whose types declare every entry as `string`. A dictionary FUNCTION here is what took the page down once; now it
  // is a compile error rather than a runtime one, and a test checks these same producers for both locales.
  const roleRows: RoleGroupRow[] = roleGroupPanelRows(dict.roleGroups);
  const roleLabels: RoleGroupsLabels = roleGroupPanelLabels(l);
  // follow-up-expiry: "Hoy" is the cap-bound queue (days 0-2 in it); "Vencidos" (days 3-9) sit above it, outside the cap, and
  // day 10+ is hidden even if the nightly job has not dropped it yet.
  const { today: items, overdue } = classifyQueueItems(rows, argentinaCalendarDate(now));
  const total = items.length;
  const pendingItems = items.filter((i) => i.state === "pending" && !i.workedToday);
  const workedCount = items.filter((i) => i.workedToday).length;
  const successWidth = total > 0 ? Math.round((workedCount / total) * 100) : 0;

  const dropLabels: DropFollowUpLabels = {
    button: l.dropButton,
    staysTitle: l.dropStaysTitle,
    staysBody: l.dropStaysBody,
    reasonLabel: l.dropReasonLabel,
    reasonPlaceholder: l.dropReasonPlaceholder,
    detailRequiredLabel: l.dropDetailRequiredLabel,
    detailOptionalLabel: l.dropDetailOptionalLabel,
    detailError: l.dropDetailError,
    cancel: l.dropCancel,
    error: l.dropError,
    reasons: {
      not_now: qa.followUpReasonNotNow,
      other_bd: qa.followUpReasonOtherBd,
      no_response: qa.followUpReasonNoResponse,
      bad_contact: qa.followUpReasonBadContact,
      other: l.dropReasonOtherOption,
    },
  };

  const renderCard = (item: FollowUpQueueRow, due?: OverdueItem<FollowUpQueueRow> & { daysLeft: number }) => {
    const name = [item.firstName, item.lastName].filter(Boolean).join(" ") || "—";
    const headline = item.jobTitle && item.companyName ? l.personHeadline(item.jobTitle, item.companyName) : null;
    // "Respondió" is shown ONLY with a dated reply this CRM recorded, and on that
    // evidence ALONE — deliberately NOT `dueStatus === "replied" && repliedToUs`.
    //
    // `dueStatus` is `person.status` captured at selection time, and that cache
    // reaches `replied` from a LinkedIn connection's `received_count`: undated,
    // another channel (see repliedToUsExists in queueQueries.ts). Measured
    // 2026-12-01, 874 of 2,113 eligible rows claimed a reply with nothing inbound
    // ever recorded. But `dueStatus` is also a SNAPSHOT, so anding it in would
    // break the other way: a contact captured as "contacted" who replies while
    // the row is carried would keep reading "Contactado" with the evidence
    // sitting right there. Reading `repliedToUs` alone fixes both, and it is the
    // same predicate fuqOrderBy ranks on, so the badge can never disagree with
    // the position the row was given.
    //
    // Falling back to "contacted" is accurate: these contacts were written to and
    // have not answered, which is why they are in the queue at all. It does drop
    // the "we spoke on LinkedIn once" cue from the card; the owner already ruled
    // LinkedIn out of reply evidence (replyRateEvidence.ts, 2026-11-06), and a
    // separate hint would need its own mockup.
    //
    // One value for all three render sites below, so the badge and the drop
    // dialog cannot disagree.
    const shownStatus = item.repliedToUs ? "replied" : "contacted";
    const emailKind = emailActionKind(item);
    return (
      <div className="card" key={item.id}>
        <div className="card-body row" style={{ gap: "var(--space-lg)" }}>
          <Avatar id={item.personId} initials={initialsFromName(name)} />
          <div className="grow stack-sm" style={{ minWidth: 0 }}>
            <div className="row wrap" style={{ gap: ".5rem" }}>
              <Link className="strong" href={`/contacts/${item.personId}`}>
                {name}
              </Link>
              <span className={statusBadgeClass(shownStatus)}>{dict.leadStatuses[shownStatus]}</span>
              {/* follow-up-role-groups, mockup decision 5: it answers "why is this person in my queue today", and it is
                  the only place a BD sees a group they meant to exclude still taking one of the ten daily slots.
                  Absent when the contact was never classified — a blank badge would say less than no badge. */}
              {roleGroupLabel(item.roleGroup, dict.roleGroups) && (
                <span className="badge badge-outline no-dot">{roleGroupLabel(item.roleGroup, dict.roleGroups)}</span>
              )}
              <EmailedByMeBadge emailedByMe={item.emailedByMe} label={l.emailedByMeBadge} title={l.emailedByMeTitle} />
              {due && <span className="badge badge-warn no-dot">{l.overdueBadge}</span>}
            </div>
            {headline && <p className="headline">{headline}</p>}
            <div className="meta">
              {relativeTime(item.lastTouchAt, locale)}
              {due && ` · ${fillTemplate(l.queuedSince, { date: formatCycleDate(item.cycleStartedOn!) })} · ${fillTemplate(l.overdueAgo, { n: String(due.daysOverdue) })}`}
            </div>
            {due && (
              <div className="row wrap" style={{ gap: ".5rem" }}>
                <span className={deadlineBadgeClass(due.daysLeft)}>
                  {due.daysLeft <= 1 ? l.dueTomorrow : fillTemplate(l.dueInDays, { n: String(due.daysLeft) })}
                </span>
                <span className="meta">{fillTemplate(l.autoDropOn, { date: formatCycleDate(due.expiresOn) })}</span>
              </div>
            )}
          </div>
          <div className="row wrap" role="toolbar" aria-label={l.ariaActionsFor(name)} style={{ justifyContent: "flex-end" }}>
            <Link
              className="btn btn-ghost btn-sm btn-icon"
              href={`/contacts/${item.personId}#log-note`}
              aria-label={qa.quickActionNote}
              title={qa.quickActionNote}
            >
              <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5z" />
                <path d="M14 2v6h6M16 13H8M16 17H8M10 9H8" />
              </svg>
            </Link>
            <Link
              className="btn btn-ghost btn-sm btn-icon"
              href={`/contacts/${item.personId}?openAction=call`}
              aria-label={qa.quickActionCall}
              title={qa.quickActionCall}
            >
              <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
              </svg>
            </Link>
            {emailKind === "compose" ? (
              <Link
                className="btn btn-ghost btn-sm btn-icon"
                href={emailActionHref(item.personId, emailKind)}
                aria-label={qa.quickActionEmail}
                title={qa.quickActionEmail}
              >
                <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="2" y="4" width="20" height="16" rx="2" />
                  <path d="m22 7-10 6L2 7" />
                </svg>
              </Link>
            ) : (
              <Link className="btn btn-primary btn-sm" href={emailActionHref(item.personId, emailKind)}>
                {emailKind === "reply" ? l.replyAction : l.insistAction}
              </Link>
            )}
            <Link
              className="btn btn-ghost btn-sm btn-icon"
              href={`/contacts/${item.personId}?openAction=task`}
              aria-label={qa.quickActionTask}
              title={qa.quickActionTask}
            >
              <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <path d="m9 12 2 2 4-4" />
              </svg>
            </Link>
            <Link
              className="btn btn-ghost btn-sm btn-icon"
              href={`/contacts/${item.personId}?openAction=meeting`}
              aria-label={qa.quickActionMeeting}
              title={qa.quickActionMeeting}
            >
              <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="3" y="4" width="18" height="18" rx="2" />
                <path d="M16 2v4M8 2v4M3 10h18" />
              </svg>
            </Link>
            <Link
              className="btn btn-danger btn-icon btn-sm"
              href={`/contacts/${item.personId}?openAction=discard`}
              aria-label={qa.quickActionDiscard}
              title={qa.quickActionDiscard}
            >
              <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="10" />
                <path d="m15 9-6 6M9 9l6 6" />
              </svg>
            </Link>
            <div className="row" style={{ gap: "var(--space-sm)" }}>
              <Link className="btn btn-secondary btn-sm" href={`/contacts/${item.personId}`}>
                {l.openRecord}
              </Link>
              {due ? (
                <DropFollowUpButton
                  itemId={item.id}
                  name={name}
                  statusLabel={dict.leadStatuses[shownStatus]}
                  contactLine={fillTemplate(l.dropContactLine, {
                    headline: headline ? `${headline} · ` : "",
                    status: dict.leadStatuses[shownStatus],
                    days: String(Math.max(0, Math.floor((now.getTime() - item.lastTouchAt.getTime()) / 86_400_000))),
                    date: formatCycleDate(item.cycleStartedOn!),
                  })}
                  labels={dropLabels}
                />
              ) : (
                <PostponeMenu
                  itemId={item.id}
                  labels={{
                    postponeMenuLabel: l.postponeMenuLabel,
                    postponeTomorrow: l.postponeTomorrow,
                    skipToday: l.skipToday,
                    postponeError: l.postponeError,
                  }}
                />
              )}
            </div>
          </div>
        </div>
      </div>
    );
  };

  const hoyContent = (
    <>
        {total > 0 && (
          <div className="row between wrap mb-lg" aria-label={l.progressAriaLabel(workedCount, total)}>
            <div className="row">
              <strong>{pendingItems.length}</strong>
              <span className="meta">{l.pendingSuffix(total)}</span>
            </div>
            <div className="bar-track" style={{ width: 220 }} role="img" aria-label={l.progressAriaLabel(workedCount, total)}>
              <span className="bar-success" style={{ width: `${successWidth}%` }} />
              <span className="bar-neutral" style={{ width: `${100 - successWidth}%` }} />
            </div>
          </div>
        )}

        {pendingItems.length === 0 ? (
          <div className="card">
            <div className="empty">
              <div className="empty-icon">
                <svg className="icon icon-lg" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                  <path d="m22 4-10 10.01-3-3" />
                </svg>
              </div>
              <h3>{l.emptyTitle}</h3>
              <p>{l.emptyBody}</p>
              <Link className="btn btn-secondary btn-sm" href="/contacts?view=notContacted">
                {l.emptyCta}
              </Link>
            </div>
          </div>
        ) : (
          <div className="stack">
            {pendingItems.map((item) => renderCard(item))}
          </div>
        )}
    </>
  );

  return (
    <main className="page">
      <div className="page-header">
        <div className="titles">
          <div className="eyebrow">{l.eyebrow}</div>
          <h1>
            {l.title}
            <span className="dot">.</span>
          </h1>
          <p className="meta">{l.subtitle}</p>
        </div>
        <div className="actions">
          <RoleGroupsPanel key={excludedGroups.join(",")} rows={roleRows} excluded={excludedGroups} labels={roleLabels} />
        </div>
      </div>

      {excludedGroups.length > 0 && (
        <>
          <div className="toolbar">
            <ExcludedRoleGroupChips rows={roleRows} excluded={excludedGroups} labels={roleLabels} />
          </div>
          <div className="alert alert-warn mb-lg" role="note">
            <InfoIcon className="icon" />
            <div>
              <span className="title">{l.rolesNoteTitle}</span> {l.rolesNoteBody}
            </div>
          </div>
        </>
      )}

      {overdue.length > 0 && (
        <section aria-labelledby="vencidos-title" className="mb-lg">
          <h2 className="mb-lg" id="vencidos-title">
            {l.overdueTitle} <span className="badge badge-danger no-dot">{overdue.length}</span>
          </h2>
          <div className="alert alert-warn mb-lg" role="note">
            <InfoIcon className="icon" />
            <div>
              <span className="title">{l.overdueAlertTitle}</span> {l.overdueAlertBody}
            </div>
          </div>
          <div className="stack">
            {overdue.map((o) => renderCard(o, { ...o, daysLeft: FOLLOW_UP_EXPIRY_DAYS - o.daysInQueue }))}
          </div>
        </section>
      )}

      {overdue.length > 0 ? (
        <section aria-labelledby="hoy-title">
          <h2 className="mb-lg" id="hoy-title">
            {l.todayTitle}
          </h2>
          {hoyContent}
        </section>
      ) : (
        hoyContent
      )}

      {reminderRows.length > 0 && (
        <section aria-labelledby="recordatorios-title" className="mt-lg">
          <h2 className="mb-lg" id="recordatorios-title">
            {l.remTitle} <span className="badge badge-warn no-dot">{reminderSummary.total}</span>
          </h2>
          <div className="alert alert-warn mb-lg" role="note">
            <InfoIcon className="icon" />
            <div>
              <span className="title">{l.remAlertTitle}</span> {alertSentences(reminderSummary, l)}
              {reminderSummary.oldestOverdueDays > 0 && (
                <>
                  {" "}
                  {l.remAlertOldest} <strong>{daysText(reminderSummary.oldestOverdueDays, l)}</strong>.
                </>
              )}{" "}
              {alertClosing(reminderSummary, l)}
            </div>
          </div>
          <div className="stack">
            {reminderRows.map((r) => {
              const badges = rowBadges(r, l);
              return (
                <div className="card flat" key={r.sequenceId}>
                  <div className="card-body row" style={{ gap: "var(--space-lg)" }}>
                    <div className="grow stack-sm" style={{ minWidth: 0 }}>
                      <div className="row wrap" style={{ gap: ".5rem" }}>
                        <Link className="strong" href={`/sequences/${r.sequenceId}`}>
                          {r.name}
                        </Link>
                        <span className="badge badge-warn no-dot">{badges.pending}</span>
                        {badges.overdue && <span className="badge badge-danger no-dot">{badges.overdue}</span>}
                      </div>
                      <div className="meta">{rowMeta(r, l)}</div>
                    </div>
                    <div className="row wrap" role="toolbar" aria-label={l.remActionsAria} style={{ justifyContent: "flex-end" }}>
                      <Link className="btn btn-primary btn-sm" href={`/sequences/${r.sequenceId}`}>
                        {l.remOpen}
                      </Link>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </main>
  );
}
