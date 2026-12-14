"use client";

import Link from "next/link";
import type { ContactRecordLabels } from "@/lib/contacts/labels";
import type { GenerateMessageLabels } from "@/lib/outreach/messageLabels";
import type { Locale } from "@/lib/i18n/locales";
import { Avatar } from "@/components/Avatar";
import { initialsFromName } from "@/components/initials";
import { statusBadgeClass } from "@/lib/contacts/statusBadge";
import { HistoryIcon, LinkedInIcon } from "@/components/icons";
import type { LushaView } from "@/lib/lusha/revealView";
import type { FollowUpPropertyView } from "@/lib/followUp/entryText";
import { PropertyList, type AboutPaneProperty, type JobTitleRoleGroupHint, type OwnerOption } from "./PropertyList";
import { QuickActions, type QuickActionsProps, type TaskAssigneeOption } from "./QuickActions";
import { UpcomingMeetingStrip, type RecordMeeting } from "./UpcomingMeetings";

export type { AboutPaneProperty, JobTitleRoleGroupHint, OwnerOption };

export interface AboutPaneProps {
  personId: string;
  labels: ContactRecordLabels;
  name: string;
  jobTitle: string | null;
  company: string | null;
  /** Precomputed server-side (companyHref.ts): null renders the employer as plain text. */
  companyHref: string | null;
  statusLabel: string;
  statusValue: string;
  // "Estado" derivation "why" hint (contact-record.html:77) — pre-composed
  // server-side (see describeStatusReason, src/lib/contacts/labels.ts).
  // `null` when there's no evidence yet (status "new").
  statusReasonText: string | null;
  followUp: FollowUpPropertyView | null;
  emailVerified: boolean;
  // Pattern-inferred email (scripts/backfill-inferred-emails.ts) — only ever
  // passed through to PropertyList (see its own doc comment); not used in
  // this component's own identity-header badge row.
  emailInferred: boolean;
  /** email_status is bounced: the email row shows the danger badge, the hint and the suppression alert. */
  emailBounced: boolean;
  emailBounceHint: string | null;
  linkedinHref: string | null;
  ownerLabel: string | null;
  ownerBdId: string | null;
  pendingScheduled: QuickActionsProps["pendingScheduled"];
  /** The Contact has a company key: the composer lets the BD add its other contacts to "Para". */
  hasCompany: boolean;
  /** The server can read attachments back for a scheduled email (service-role key set). */
  scheduleAttachmentsEnabled: boolean;
  /** The shared send control's labels, sender and the recipient's probable time zone. */
  send: QuickActionsProps["send"];
  ownerOptions: OwnerOption[];
  // Manual owner reassignment is admin-only; false hides the edit control.
  canReassignOwner: boolean;
  // Same `bd` list as `ownerOptions`, handed to the "Tarea" quick action's
  // assignee `<select>` (task-essentials backlog item 2) — a separate prop
  // because it's conceptually a different picker (task assignee, not
  // Contact owner), even though today it's the same underlying list.
  assigneeOptions: TaskAssigneeOption[];
  // Current BD's id — preselects "Asignado a" and marks that option "(yo)"
  // on the "Tarea" quick action's assignee `<select>`.
  meId: string;
  email: string | null;
  hunterHint: string | null;
  sourceText: string | null;
  createdText: string;
  properties: AboutPaneProperty[];
  // "Ubicación" composite row (contact-record.html:86) — see PropertyList.
  locationProperties: { city: AboutPaneProperty; region: AboutPaneProperty; country: AboutPaneProperty };
  jobTitleRoleGroupHint: JobTitleRoleGroupHint;
  // Lusha reveal control state (null outside production) — see PropertyList.
  lusha: LushaView | null;
  messageLabels: GenerateMessageLabels;
  registerDefault: QuickActionsProps["registerDefault"];
  locale: Locale;
  // Board drag/keyboard-menu handoff (task 10.5, 14.1), plus the follow-up
  // queue's deep-link quick actions: opens the matching quick-action
  // composer on load, e.g. `?openAction=meeting`.
  initialAction?: "email" | "meeting" | "discard" | "call" | "task" | null;
  // The nearest scheduled meeting the viewer may see (meeting-outcomes): the "Reunión agendada" strip under the identity header.
  upcomingMeeting: RecordMeeting | null;
}

/**
 * Left pane of the Contact record shell (task 9.2; mockup-port r02 markup
 * rework onto design-system.css's `.record-left`/`.record-identity`/`.qa`/
 * `.props` classes — contact-record.html:60-87). Quick actions
 * (`QuickActions`) and the editable-properties list (`PropertyList`) are
 * unchanged in behavior; this component only composes the identity header
 * and the derived "Estado" row around them.
 */
export function AboutPane({
  personId,
  labels: l,
  name,
  jobTitle,
  company,
  companyHref,
  statusLabel,
  statusValue,
  statusReasonText,
  followUp,
  emailVerified,
  emailInferred,
  emailBounced,
  emailBounceHint,
  linkedinHref,
  ownerLabel,
  ownerBdId,
  pendingScheduled,
  hasCompany,
  scheduleAttachmentsEnabled,
  send,
  ownerOptions,
  canReassignOwner,
  assigneeOptions,
  meId,
  email,
  hunterHint,
  sourceText,
  createdText,
  properties,
  locationProperties,
  jobTitleRoleGroupHint,
  lusha,
  messageLabels,
  registerDefault,
  locale,
  initialAction,
  upcomingMeeting,
}: AboutPaneProps) {
  return (
    <aside className="record-left" aria-label={l.aboutSectionTitle}>
      <div className="record-identity">
        <Avatar id={personId} initials={initialsFromName(name)} size="lg" />
        <div>
          <h1>{name}</h1>
          {jobTitle && (
            <p className="headline">
              {jobTitle}
              {company && (
                <>
                  {" "}
                  {l.headlineConnector}{" "}
                  {companyHref ? <Link href={companyHref}>{company}</Link> : company}
                </>
              )}
            </p>
          )}
        </div>
        <div className="row wrap">
          <span className={statusBadgeClass(statusValue)}>{statusLabel}</span>
          {emailVerified && <span className="badge badge-verified">{l.verifiedBadge}</span>}
          {linkedinHref && (
            <a className="badge badge-outline no-dot" href={linkedinHref} target="_blank" rel="noreferrer">
              <LinkedInIcon className="icon" />
              {l.linkedInBadge}
            </a>
          )}
        </div>
      </div>

      {upcomingMeeting && <UpcomingMeetingStrip meeting={upcomingMeeting} personName={name} company={company} labels={l} />}

      <QuickActions
        personId={personId}
        name={name}
        labels={l}
        email={email}
        messageLabels={messageLabels}
        registerDefault={registerDefault}
        locale={locale}
        initialAction={initialAction}
        assigneeOptions={assigneeOptions}
        meId={meId}
        ownerBdId={ownerBdId}
        pendingScheduled={pendingScheduled}
        companyName={company}
        hasCompany={hasCompany}
        scheduleAttachmentsEnabled={scheduleAttachmentsEnabled}
        send={send}
      />

      <div className="section-title">
        {l.aboutSectionTitle}
        <span className="actions">
          {/* Mockup itself links this to `href="#"` (contact-record.html:74)
              — property-change history has no destination yet in the
              approved design either; kept as the same inert placeholder
              rather than inventing a page that isn't specified. */}
          <a className="btn btn-ghost btn-sm" href="#">
            <HistoryIcon className="icon" />
            {l.historyAction}
          </a>
        </span>
      </div>

      <PropertyList
        personId={personId}
        personName={name}
        labels={l}
        statusLabel={statusLabel}
        statusValue={statusValue}
        statusReasonText={statusReasonText}
        followUp={followUp}
        ownerLabel={ownerLabel}
        ownerBdId={ownerBdId}
        ownerOptions={ownerOptions}
        canReassignOwner={canReassignOwner}
        emailVerified={emailVerified}
        emailInferred={emailInferred}
        emailBounced={emailBounced}
        emailBounceHint={emailBounceHint}
        hunterHint={hunterHint}
        sourceText={sourceText}
        createdText={createdText}
        properties={properties}
        locationProperties={locationProperties}
        jobTitleRoleGroupHint={jobTitleRoleGroupHint}
        lusha={lusha}
      />
    </aside>
  );
}
