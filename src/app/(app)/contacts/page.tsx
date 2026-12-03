import Link from "next/link";
import { companyComboLabels } from "@/lib/companies/companyPickerLabels";
import { getCurrentBd } from "@/lib/queries";
import { isAdminRole } from "@/lib/auth/adminRole";
import { getDictionary, getLocale } from "@/lib/i18n/server";
import { Avatar } from "@/components/Avatar";
import { initialsFromName } from "@/components/initials";
import { formatDayMonth } from "@/lib/outreach/previousContact";
import { companyLogoInitials } from "@/lib/contacts/companyLogo";
import { pickListPhone, toTelHref } from "@/lib/phone";
import { anyPhoneNeedsReview } from "@/lib/phoneReview";
import { whatsappLinkFor } from "@/lib/whatsapp";
import { PhoneValue } from "@/components/PhoneValue";
import { doNotCallWarning } from "@/lib/contacts/doNotCallWarning";
import { flaggedPhonePersonIds } from "@/lib/lusha/doNotCallDb";
import { relativeTime } from "@/lib/i18n/format";
import { getHiringCompanyKeys } from "@/lib/hiring/queries";
import { startupListBadge } from "@/lib/companies/recordMappers";
import { listSavedViews } from "@/lib/contacts/savedViews";
import {
  getContactBoardColumns,
  getContactFilterOptions,
  getContactListPage,
  getSystemViewCounts,
  type ContactListRow,
} from "@/lib/contacts/listQueries";
import {
  SYSTEM_VIEWS,
  resolveActiveView,
  type ActiveView,
  type ActiveViewSavedInput,
} from "@/lib/contacts/views";
import {
  applyAdHocContactFilterOverrides,
  PERSON_STATUSES,
  serializeContactFilters,
  type ContactFilters,
} from "@/lib/contacts/viewFilters";
import {
  ALL_CONTACT_COLUMNS,
  resolveVisibleColumns,
  type ContactColumnKey,
} from "@/lib/contacts/columns";
import { parseContactSort, type ContactSortKey } from "@/lib/contacts/sort";
import { buildActiveFilterChips } from "@/lib/contacts/filterChips";
import { splitViewTabs, type ViewTabItem } from "@/lib/contacts/viewTabs";
import { resolveRoleVisibility, SHOW_ALL_ROLES_PARAM_VALUE } from "@/lib/contacts/roleVisibility";
import { ROLE_GROUP_PLAYBOOK, PRIORITY_BADGE_CLASS } from "@/lib/roleGroupPlaybook";
import { DropdownMenu } from "@/components/DropdownMenu";
import { LinkPendingDot } from "./LinkPendingDot";
import { appendAdHocFilterParams, contactFilterParamsFromSearchParams } from "@/lib/contacts/adHocFilterParams";
import { FilterMenu } from "./FilterMenu";
import { deleteSavedViewAction } from "./viewActions";
import { ColumnPicker } from "./ColumnPicker";
import { linkedinPrefill } from "@/lib/contacts/linkedinCapture";
import { parseProfilePrefill } from "@/lib/contacts/linkedinProfilePrefill";
import { NewContactDialog, type NewContactDialogLabels } from "./NewContactDialog";
import { SaveViewDialog } from "./SaveViewDialog";
import { buildSaveViewSummary } from "@/lib/contacts/filterChips";
import { listOwnerOptions } from "@/lib/contacts/bulkOwnerDb";
import { pickBulkActionsLabels } from "@/lib/contacts/labels";
import { BulkActionsBar } from "./BulkActionsBar";
import { BulkResultToast } from "./BulkResultToast";
import { Board } from "./Board";
import { redirect } from "next/navigation";
import { getOutreachContactsPage } from "@/lib/contacts/outreachViewDb";
import { laneOffersFilter, laneUrl, legacyViewRedirect, OUTREACH_LANES, resolveOutreachLane } from "@/lib/outreach/lanes";
import {
  buildOutreachViewParams,
  parseOutreachViewFilters,
  type OutreachViewSearchParams,
} from "@/lib/contacts/outreachViewParams";
import { ROLE_GROUPS } from "@/lib/roleGroups";
import { CONTACT_TYPES, contactTypeLabel } from "@/lib/contacts/contactType";
import { seniorityLabel, seniorityOptions } from "@/lib/contacts/seniority";
import { COMPANY_CATEGORIES } from "@/lib/companyCategories";
import { MARKETS } from "@/lib/hiring/markets";
import { pickGenerateMessageLabels } from "@/lib/outreach/messageLabels";
import { GenerateMessageButton } from "../outreach/GenerateMessageButton";
import { generateOutreachMessage } from "../outreach/actions";
import { generatePersonOutreachMessageAction } from "./messageActions";
import { outreachRowGenerateTarget } from "@/lib/outreach/generateTarget";
import { TableIcon, BoardIcon, InfoIcon } from "@/components/icons";
import styles from "./page.module.css";
import { SubmitButton } from "@/components/forms/SubmitButton";

export const dynamic = "force-dynamic";
// This page hosts the bulk "Generar mensajes" server action (up to 25 sequential model calls), and a server action inherits
// its host page's maxDuration. 300 is what the admin pages already use, so the plan allows it. Explicit because the platform
// default depends on whether Fluid compute is on (300s with it, 15s without). The loop itself is budgeted below this ceiling
// (BULK_GENERATE_BUDGET_MS in src/lib/contacts/bulkGenerateRun.ts).
export const maxDuration = 300;

const PAGE_SIZE = 50;

interface ContactsPageProps {
  searchParams: Promise<{
    view?: string;
    q?: string;
    page?: string;
    columns?: string;
    bulkResult?: string;
    bulkLimited?: string;
    // /capture/linkedin found nobody: open "Nuevo contacto" with the link loaded.
    new?: string;
    linkedin?: string;
    // LinkedIn extension prefill (see linkedinProfilePrefill.ts); prefixed so they never collide with list filters.
    li_name?: string;
    li_title?: string;
    li_company?: string;
    li_location?: string;
    layout?: string;
    // Ad-hoc filter panel (task 13.3 parity gaps), layered on top of the
    // active view's filters — see applyAdHocContactFilterOverrides.
    owner?: string;
    industryGroup?: string;
    seniority?: string;
    emailStatus?: string;
    // Multi-select status chip (mockup: "Nuevo, Contactado" as ONE chip) —
    // checkboxes sharing `name="status"` produce repeated `?status=` params
    // on a GET form submit, which Next.js parses as string[]; a single
    // value (e.g. a chip-removal link) stays a plain string.
    status?: string | string[];
    // 10-filter parity (contacts.html "Agregar filtro") — company/
    // bdConnected/lastActivityDays are new query params; market/roleGroup/
    // startupsOnly below already exist for the Outreach-view branch and are
    // reused verbatim for the general ad-hoc filter panel (mutually
    // exclusive branches, no collision).
    company?: string;
    hiring?: string;
    bdConnected?: string;
    lastActivityDays?: string;
    hasPhone?: string;
    phoneReview?: string;
    contactType?: string;
    emailVerified?: string;
    // "Outreach" system view filters (task 15a-2; owner decision
    // 2026-09-26): same param names/semantics as `/outreach`'s own
    // searchParams — see src/lib/contacts/outreachViewParams.ts.
    lane?: string;
    roleGroup?: string;
    companyCategory?: string;
    market?: string;
    miamiOnly?: string;
    excludeNever?: string;
    hideOffshore?: string;
    startupsOnly?: string;
    name?: string;
    sort?: string;
    // "Ocultar grupos No priorizar por defecto" (owner decision 2026-09-30,
    // "opción A") — the only escape hatch, `?roles=all` (roleVisibility.ts).
    roles?: string;
  }>;
}

/** Parses the `?bulkResult=` redirect param (bulkActions.ts) into the
 * Spanish banner text — kept server-side (page.tsx) since the two
 * formatters (bulkResultOwner/bulkResultTask) aren't client-safe. */
function bulkResultMessage(
  raw: string | undefined,
  l: Awaited<ReturnType<typeof getDictionary>>["contactList"],
): string | null {
  if (!raw) return null;
  const [kind, a, b] = raw.split(":");
  if (kind === "owner" && a === "forbidden") return l.bulkResultOwnerForbidden;
  if (kind === "owner") return l.bulkResultOwner(Number(a) || 0, Number(b) || 0);
  if (kind === "task") return l.bulkResultTask(Number(a) || 0);
  return null;
}

function columnLabel(
  key: ContactColumnKey,
  l: Awaited<ReturnType<typeof getDictionary>>["contactList"],
): string {
  switch (key) {
    case "company":
      return l.colCompany;
    case "owner":
      return l.colOwner;
    case "status":
      return l.colStatus;
    case "contactType":
      return l.colContactType;
    case "email":
      return l.colEmail;
    case "phone":
      return l.colPhone;
    case "bdConnections":
      return l.colBdConnections;
    case "lastActivity":
      return l.colLastActivity;
    case "industry":
      return l.colIndustry;
    case "country":
      return l.colCountry;
    case "source":
      return l.colSource;
    case "created":
      return l.colCreated;
    case "seniority":
      return l.colSeniority;
  }
}

function columnCell(
  key: ContactColumnKey,
  row: ContactListRow,
  dict: Awaited<ReturnType<typeof getDictionary>>,
  relTime: (d: Date) => string,
  hiringCompanyKeys: Set<string>,
  doNotCallIds: Set<string>,
) {
  const l = dict.contactList;
  switch (key) {
    case "company":
      return row.company ? (
        <>
          <span className="company-logo" aria-hidden="true">
            {companyLogoInitials(row.company)}
          </span>{" "}
          <span className="soft">{row.company}</span>
          {row.companyKey && hiringCompanyKeys.has(row.companyKey) && (
            <span className="badge badge-success no-dot">{l.hiringBadge}</span>
          )}
        </>
      ) : (
        l.ownerNone
      );
    case "owner":
      return row.ownerName ? (
        <span className="owner-chip">
          <Avatar
            id={row.ownerBdId ?? row.ownerName}
            initials={initialsFromName(row.ownerName)}
            variant="bd"
            size="sm"
          />
          {row.ownerName}
        </span>
      ) : (
        l.ownerNone
      );
    case "status": {
      const statusLabel = dict.leadStatuses[row.status as keyof typeof dict.leadStatuses] ?? row.status;
      const knownStatus = PERSON_STATUSES.includes(row.status as (typeof PERSON_STATUSES)[number]);
      return <span className={knownStatus ? `badge badge-${row.status}` : "badge"}>{statusLabel}</span>;
    }
    case "email": {
      if (row.emailStatus === "verified") {
        return (
          <>
            <span className="badge badge-verified">{l.emailVerified}</span> <span className="meta">{row.email}</span>
          </>
        );
      }
      // Badge only: the address stays plain, no strikethrough (owner decision).
      if (row.emailStatus === "bounced") {
        return (
          <>
            <span className="badge badge-danger">{l.emailBounced}</span> <span className="meta">{row.email}</span>
          </>
        );
      }
      if (row.emailStatus === "probable") {
        return (
          <>
            <span className="badge badge-probable">{l.emailProbable}</span> <span className="meta">{row.email}</span>
          </>
        );
      }
      return row.email ? row.email : <span className="badge badge-none">{l.emailNone}</span>;
    }
    case "phone": {
      const value = pickListPhone(row.phone, row.mobilePhone);
      if (!value) return <span className="badge badge-none">{l.phoneNone}</span>;
      // Malformed: bare plain text, as drawn (no cell wrapper, no min-width).
      // Either column counts, like the "Teléfono a revisar" filter (phone-review-marker mockup).
      const review = anyPhoneNeedsReview(row.phone, row.mobilePhone) ? <span className="badge badge-warn no-dot">{l.phoneReviewBadge}</span> : null;
      if (!toTelHref(value))
        return review ? (
          <div className="phone-cell">
            <PhoneValue value={value} labels={l} />
            {review}
          </div>
        ) : (
          <PhoneValue value={value} labels={l} />
        );
      return (
        <div className="phone-cell">
          <PhoneValue
            afterNumber={review}
            value={value}
            whatsappUrl={whatsappLinkFor(value)}
            labels={l}
            call={{ personId: row.id, personName: [row.firstName, row.lastName].filter(Boolean).join(" ") || value }}
            doNotCall={doNotCallIds.has(row.id) ? doNotCallWarning(dict.contactRecord, value) : undefined}
          />
        </div>
      );
    }
    case "bdConnections":
      return row.bdConnections.avatars.length ? (
        <span className="avatar-stack" title={row.bdConnections.title}>
          {row.bdConnections.avatars.map((a) => (
            <Avatar key={a.bdId} id={a.bdId} initials={a.initials} variant="bd" size="sm" />
          ))}
        </span>
      ) : (
        l.ownerNone
      );
    case "lastActivity":
      return row.lastActivity ? `${row.lastActivity.label} · ${relTime(row.lastActivity.createdAt)}` : "—";
    case "contactType":
      // Plain text, em dash when empty — a classification, not
      // a workflow state, so no badge and no "sin dato" pill.
      return contactTypeLabel(row.contactType, l.ownerNone, dict.contactTypes);
    case "industry":
      return row.industry ?? l.ownerNone;
    case "country":
      return row.country ?? l.ownerNone;
    case "source":
      return row.sourceKey ?? l.ownerNone;
    case "created":
      return row.createdAt.toLocaleDateString();
    case "seniority":
      return seniorityLabel(row.seniority, dict.seniorities, l.ownerNone);
  }
}

/**
 * `/contacts` list (task 12.2-12.4; design.md "Routes": "New list. `?view=`,
 * filters and `?layout=board` all live in the query string"; contact-list
 * spec). System views (src/lib/contacts/views.ts) plus a BD's own saved
 * views (src/lib/contacts/savedViews.ts) render as tabs. Column picker
 * (task 13.1; src/lib/contacts/columns.ts) lets a BD choose visible
 * columns beyond Name — persisted onto `saved_view.columns` for a saved
 * view, or via a `?columns=` query override for a system view (no DB row
 * to persist onto). Bulk-action bar/board toggle remain Phase 13/14 scope.
 */
export default async function ContactsPage({ searchParams }: ContactsPageProps) {
  const sp = await searchParams;
  // The retired `moveToEmail` system view is the ready_for_email lane now; old links must not break.
  const legacyRedirect = legacyViewRedirect(sp.view, sp);
  if (legacyRedirect) redirect(legacyRedirect);
  // Normalizes the multi-select status chip's repeated `?status=` params
  // (parsed as string[] by Next.js) down to the same comma-joined shape
  // every other ad-hoc filter/href-building helper below expects.
  const statusQuery = Array.isArray(sp.status) ? sp.status.join(",") : sp.status;
  const me = await getCurrentBd();
  const dict = await getDictionary();
  const l = dict.contactList;
  const page = Math.max(1, Number(sp.page) || 1);

  const [savedViewRows, hiringKeys, ownerOptions, filterOptions] = await Promise.all([
    listSavedViews(me.id),
    getHiringCompanyKeys(),
    listOwnerOptions(),
    getContactFilterOptions(),
  ]);
  /**
   * "Empresa" column's inline "Contratando" badge (mockup) — ONE set for the
   * whole page, never a per-row lookup.
   *
   * Perf fix (owner report: "demora bastante cuando busco"). This used to
   * call `getHiringMatchIndex()`, which resolves every hiring company WITH
   * its full posting set, and then threw all of that away to keep
   * `.keys()`. `getHiringCompanyKeys()` — already awaited right here for the
   * list and count queries — returns the identical set: verified against
   * production, 75 keys each, zero difference in either direction.
   *
   * It also settles what the old comment only hoped for. It claimed the
   * match index kept the badge and the hiring filter from disagreeing, but
   * the filter has always been handed `hiringKeys` from
   * `getHiringCompanyKeys()` (see `getContactListPage` below) — so the two
   * were separate queries that merely happened to agree. Now they are the
   * same set, and cannot drift.
   */
  const hiringCompanyKeysForBadge = hiringKeys;
  const bulkLabels = pickBulkActionsLabels(dict);
  const bulkMessage = bulkResultMessage(sp.bulkResult, l);
  const savedViewsForResolve: ActiveViewSavedInput[] = savedViewRows.map((v) => ({
    id: v.id,
    name: v.name,
    filters: v.filters,
  }));

  // "Outreach" system view (task 15a-2; owner decision 2026-09-26): the
  // candidate set is a hiring-index crossover, not a plain `ContactFilters`
  // WHERE clause (see src/lib/contacts/outreachViewParams.ts), so it's
  // resolved as its own branch rather than added to SYSTEM_VIEWS/
  // resolveActiveView — an empty `filters` here is never actually read for
  // this branch (effectiveFilters/getContactListPage are skipped below).
  const isOutreachView = sp.view === "outreach";
  const activeView: ActiveView = isOutreachView
    ? { viewKey: "outreach", filters: {}, isSaved: false, savedViewId: null, savedViewName: null }
    : resolveActiveView(sp.view, savedViewsForResolve);

  // Ad-hoc filter panel (task 13.3 parity gaps: industryGroup, seniority,
  // owner-by-specific-BD/unassigned, granular emailStatus — task 13.1's
  // deferred "Agregar filtro" scope). Layers on top of the active view's
  // filters field-by-field; an explicit empty selection clears the
  // inherited value instead of being ignored.
  const effectiveFilters: ContactFilters = applyAdHocContactFilterOverrides(
    activeView.filters,
    contactFilterParamsFromSearchParams({ ...sp, status: statusQuery }),
  );

  // "Ocultar grupos No priorizar por defecto" (owner decision 2026-09-30,
  // "opción A") — resolved once, off the FINAL effective filters (so picking
  // "Grupo de rol: Desarrolladores" from the ad-hoc panel always overrides
  // the default, regardless of view/system-view/saved-view origin), then
  // threaded through every read below (page query, count query, view-tab
  // badges), the "Exportar"/CSV href and bulk "select all N filtered"
  // (bulkActions.ts/bulkMessageActions.ts re-resolve it server-side from the
  // forwarded `roles` field), so none of them can disagree on which rows are
  // hidden. The Outreach view (both lanes, outreachViewDb.ts) receives it too;
  // only the follow-up queue is exempt.
  const roleVisibility = resolveRoleVisibility(sp.roles, effectiveFilters.roleGroup);

  // Column picker (task 13.1): a `?columns=` query override wins (used by
  // system views, which have no DB row to persist onto); otherwise a saved
  // view's persisted `columns` (design D7); otherwise the default set.
  const queryColumns = sp.columns ? sp.columns.split(",") : undefined;
  const persistedColumns = activeView.isSaved
    ? savedViewRows.find((v) => v.id === activeView.savedViewId)?.columns
    : undefined;
  const visibleColumns = resolveVisibleColumns(queryColumns ?? persistedColumns);
  const columnLabelsByKey = Object.fromEntries(
    ALL_CONTACT_COLUMNS.map((key) => [key, columnLabel(key, l)]),
  ) as Record<ContactColumnKey, string>;
  const newContactLabels: NewContactDialogLabels = {
    triggerLabel: l.newContactTrigger,
    title: l.newContactTitle,
    firstNameLabel: l.newContactFirstName,
    lastNameLabel: l.newContactLastName,
    linkedinLabel: l.newContactLinkedin,
    linkedinHelp: l.newContactLinkedinHelp,
    emailLabel: l.newContactEmail,
    companyLabel: l.newContactCompany,
    companyCombo: companyComboLabels(l),
    jobTitleLabel: l.newContactJobTitle,
    locationLabel: l.newContactLocation,
    cancelLabel: l.newContactCancel,
    createLabel: l.newContactCreate,
    createAnywayLabel: l.newContactCreateAnyway,
    openExistingLabel: l.newContactOpenExisting,
    duplicateWarningPrefix: l.newContactDuplicateWarningPrefix,
    duplicateWarningBody: l.newContactDuplicateWarningBody,
    existingMatchTitle: l.newContactExistingMatchTitle,
    existingMatchBody: l.newContactExistingMatchBody,
    blockedOwnCompany: l.newContactBlockedOwnCompany,
    invalidRequiresName: l.newContactInvalidRequiresName,
    fromLinkedinTitle: l.newContactFromLinkedinTitle,
    fromLinkedinBody: l.newContactFromLinkedinBody,
    fromLinkedinBadge: l.newContactFromLinkedinBadge,
    reviewTitle: l.newContactReviewTitle,
    reviewBody: l.newContactReviewBody,
    companyNotRead: l.newContactCompanyNotRead,
    fieldNotRead: l.newContactFieldNotRead,
  };

  // Table/board toggle (task 14.1; design.md "Routes": "`?layout=board`
  // all live in the query string"). Board mode groups by derived status
  // instead of paginating a single list, so it fetches
  // `getContactBoardColumns` instead of `getContactListPage`.
  const isBoard = !isOutreachView && sp.layout === "board";
  const sort = parseContactSort(sp.sort);

  const locale = await getLocale();
  const relTime = (d: Date) => relativeTime(d, locale);
  const messageLabels = pickGenerateMessageLabels(dict);
  const outreachFilters = parseOutreachViewFilters(sp);
  const lane = resolveOutreachLane(sp.lane);

  const [listPage, systemViewCounts, boardColumns, outreachPage] = await Promise.all([
    isOutreachView || isBoard
      ? null
      : getContactListPage(
          effectiveFilters,
          me.id,
          sp.q,
          page,
          PAGE_SIZE,
          dict,
          sort,
          hiringKeys,
          roleVisibility.hiddenRoleGroups,
        ),
    getSystemViewCounts(me.id, hiringKeys, roleVisibility.hiddenRoleGroups),
    isBoard
      ? getContactBoardColumns(effectiveFilters, me.id, sp.q, dict, hiringKeys, roleVisibility.hiddenRoleGroups)
      : null,
    isOutreachView
      ? getOutreachContactsPage(me.id, outreachFilters, page, PAGE_SIZE, relTime, dict, {
          lane,
          hiddenRoleGroups: roleVisibility.hiddenRoleGroups,
        })
      : null,
  ]);

  const { rows, total, totalPages, page: currentPage } = listPage ?? {
    rows: [] as ContactListRow[],
    total: 0,
    totalPages: 1,
    page: 1,
  };

  // ONE query for the whole page (never per row): which listed Contacts hold a number Lusha flagged, so the list warns before dialling.
  const doNotCallIds = await flaggedPhonePersonIds(rows);

  const from = total === 0 ? 0 : (currentPage - 1) * PAGE_SIZE + 1;
  const to = Math.min(currentPage * PAGE_SIZE, total);

  function outreachPageHref(targetPage: number): string {
    return `/contacts?${buildOutreachViewParams(sp as OutreachViewSearchParams, targetPage).toString()}`;
  }

  // Ad-hoc filter query params (task 13.3) ride along on every link the
  // page generates (pagination, layout toggle) so they never silently
  // reset when a BD navigates within the same view.
  function withAdHocFilterParams(params: URLSearchParams): URLSearchParams {
    appendAdHocFilterParams(sp, params);
    if (sp.sort !== undefined) params.set("sort", sp.sort);
    if (sp.roles !== undefined) params.set("roles", sp.roles);
    return params;
  }

  // "Mostrar todos" (roleVisibility.ts) — sets the one escape-hatch param,
  // on top of every other currently-active ad-hoc filter/sort/layout, same
  // "preserve everything else" convention as pageHref/layoutHref below.
  function showAllRolesHref(): string {
    if (isOutreachView) {
      return `/contacts?${buildOutreachViewParams({ ...(sp as OutreachViewSearchParams), roles: SHOW_ALL_ROLES_PARAM_VALUE }, 1).toString()}`;
    }
    const params = withAdHocFilterParams(new URLSearchParams());
    params.set("view", activeView.viewKey);
    if (sp.q) params.set("q", sp.q);
    if (sp.layout) params.set("layout", sp.layout);
    if (sp.columns) params.set("columns", sp.columns);
    params.set("roles", SHOW_ALL_ROLES_PARAM_VALUE);
    return `/contacts?${params.toString()}`;
  }

  // FilterMenu.tsx builds its own per-field "remove" hrefs from
  // `filterMenuBaseParams` below (same params this function already
  // builds), so a chip's × always clears exactly one field while keeping
  // every other filter/sort/layout/page-size param untouched.
  const filterMenuBaseParams = (() => {
    const params = withAdHocFilterParams(new URLSearchParams());
    params.set("view", activeView.viewKey);
    if (sp.q) params.set("q", sp.q);
    if (sp.layout) params.set("layout", sp.layout);
    if (sp.columns) params.set("columns", sp.columns);
    return params.toString();
  })();

  function clearAllFiltersHref(): string {
    const params = new URLSearchParams();
    params.set("view", activeView.viewKey);
    if (sp.q) params.set("q", sp.q);
    if (sp.sort) params.set("sort", sp.sort);
    if (sp.columns) params.set("columns", sp.columns);
    return `/contacts?${params.toString()}`;
  }

  const bdNameById = new Map(ownerOptions.map((o) => [o.id, o.name]));
  const activeFilterChips = isOutreachView
    ? []
    : buildActiveFilterChips(effectiveFilters, {
        ownerLabel: (value) =>
          value === "me" ? l.filterOwnerMe : value === "unassigned" ? l.filterOwnerUnassigned : (bdNameById.get(value) ?? value),
        statusLabel: (status) => dict.leadStatuses[status],
        emailStatusLabel: (status) =>
          status === "verified" ? l.emailVerified : status === "probable" ? l.emailProbable : l.emailNone,
        marketLabel: (market) => dict.markets[market],
        roleGroupLabel: (key) => dict.roleGroups[key as keyof typeof dict.roleGroups] ?? key,
        contactTypeLabel: (value) => contactTypeLabel(value, "—", dict.contactTypes),
        seniorityLabel: (value) => seniorityLabel(value, dict.seniorities),
        bdName: (bdId) => bdNameById.get(bdId) ?? bdId,
      });

  // Sortable headers (mockup: "Nombre" and "Última actividad ↓", the
  // latter sorted by default). A plain link toggle, same "no client JS
  // needed" convention as pagination/layout — no asc/desc affordance since
  // the static mockup shows none either.
  function sortHref(target: ContactSortKey): string {
    const params = withAdHocFilterParams(new URLSearchParams());
    params.set("view", activeView.viewKey);
    if (sp.q) params.set("q", sp.q);
    params.set("sort", target);
    return `/contacts?${params.toString()}`;
  }

  // Toolbar-level "Exportar" (contacts.html:95, whole filtered view — not
  // just the bulk selection BulkActionsBar.tsx's own "Exportar" covers).
  // Serializes the ALREADY-RESOLVED `effectiveFilters` straight through, so
  // `/contacts/export` never has to re-resolve `?view=` itself — see that
  // route's doc comment.
  function toolbarExportHref(): string {
    const params = serializeContactFilters(effectiveFilters);
    if (sp.q) params.set("q", sp.q);
    params.set("sort", sort);
    if (visibleColumns.length) params.set("columns", visibleColumns.join(","));
    // CSV export must respect exactly what the list shows (task brief) — the
    // "Ocultos"/"Mostrar todos" state is the one filter `ContactFilters`
    // itself doesn't carry (roleVisibility.ts is deliberately NOT part of
    // the saved-view-persisted shape), so it rides along explicitly here.
    if (sp.roles !== undefined) params.set("roles", sp.roles);
    return `/contacts/export?${params.toString()}`;
  }

  function pageHref(targetPage: number): string {
    const params = withAdHocFilterParams(new URLSearchParams());
    params.set("view", activeView.viewKey);
    if (sp.q) params.set("q", sp.q);
    params.set("page", String(targetPage));
    return `/contacts?${params.toString()}`;
  }

  function layoutHref(target: "table" | "board"): string {
    const params = withAdHocFilterParams(new URLSearchParams());
    params.set("view", activeView.viewKey);
    if (sp.q) params.set("q", sp.q);
    if (target === "board") params.set("layout", "board");
    return `/contacts?${params.toString()}`;
  }

  const currentFiltersQuery = serializeContactFilters(effectiveFilters).toString();
  const saveViewSummaryChips = buildSaveViewSummary(activeFilterChips, visibleColumns.length, l.saveViewColumnsLabel);

  // View-tabs overflow fix (owner-chosen option A, feedback round 18): split
  // every view into pinned tabs (always visible, no horizontal scroll down
  // to ~1024px) vs. a "Más vistas" dropdown — see viewTabs.ts for the pure
  // split and PINNED_VIEW_TAB_KEYS for the owner-chosen set.
  const viewTabItems: ViewTabItem[] = [
    ...SYSTEM_VIEWS.map((v, i) => ({
      key: v.key,
      label: l.views[v.key],
      href: `/contacts?view=${v.key}`,
      active: activeView.viewKey === v.key,
      count: systemViewCounts[i],
    })),
    {
      key: "outreach",
      label: dict.nav.outreach,
      href: "/contacts?view=outreach",
      active: isOutreachView,
      // The active lane's unfiltered size only. Never a sum of both lanes: a contact can be in both.
      count: isOutreachView
        ? lane === "hiring"
          ? outreachPage?.laneSummary.hiring
          : outreachPage?.laneSummary.readyForEmail
        : undefined,
    },
    ...savedViewRows.map((v) => ({
      key: `saved:${v.id}`,
      label: v.name,
      href: `/contacts?view=saved:${v.id}`,
      active: activeView.savedViewId === v.id,
    })),
  ];
  const { pinned: pinnedViewTabs, overflow: overflowViewTabs, activeOverflowItem } = splitViewTabs(viewTabItems);
  const savedViewIdByKey = new Map(savedViewRows.map((v) => [`saved:${v.id}`, v.id]));

  function renderViewTab(item: ViewTabItem, inMenu = false) {
    const baseClassName = inMenu ? "menu-item" : "view-tab";
    const savedId = savedViewIdByKey.get(item.key);
    if (savedId) {
      return (
        <span key={item.key} className={`${baseClassName}${item.active ? " active" : ""}`}>
          <Link href={item.href} aria-current={item.active ? "page" : undefined}>
            {item.label}
          </Link>
          <form action={deleteSavedViewAction} className="inline-block">
            <input type="hidden" name="id" value={savedId} />
            <SubmitButton className={styles.deleteView} ariaLabel={l.deleteView}>
              ×
            </SubmitButton>
          </form>
        </span>
      );
    }
    return (
      <Link
        key={item.key}
        href={item.href}
        className={`${baseClassName}${item.active ? " active" : ""}`}
        aria-current={item.active ? "page" : undefined}
      >
        {item.label}
        {item.count !== undefined && <span className="count">{item.count}</span>}
        {!inMenu && <LinkPendingDot />}
      </Link>
    );
  }

  const hiddenRolesIndicator = roleVisibility.isDefaultActive ? (
    <>
      <span className="dropdown">
        <span className="chip" title={l.hiddenRolesExceptionHint}>
          <span className="chip-target">
            <span className="k">{l.hiddenRolesChipLabel}:</span>{" "}
            {roleVisibility.hiddenRoleGroups
              .map((key) => dict.roleGroups[key as keyof typeof dict.roleGroups] ?? key)
              .join(", ")}{" "}
            ({l.hiddenRolesExceptionLabel})
          </span>
        </span>
        <details className="dropdown">
          <summary
            className="btn btn-ghost btn-sm btn-icon"
            aria-label={dict.common.roleGroupFilterHintLabel}
            title={dict.common.roleGroupFilterHintLabel}
          >
            <InfoIcon className="icon" />
          </summary>
          <div className="menu left" style={{ width: 280 }}>
            <div className="menu-label">{dict.common.roleGroupFilterHintMenuLabel}</div>
            {roleVisibility.hiddenRoleGroups.map((key) => {
              const entry = ROLE_GROUP_PLAYBOOK[key];
              return (
                <a key={key} className="menu-item" href={`/playbook#${key}`}>
                  <span className={`${PRIORITY_BADGE_CLASS[entry.priority]} no-dot`}>
                    {entry.priorityLabel}
                  </span>
                  {dict.roleGroups[key as keyof typeof dict.roleGroups] ?? key}
                </a>
              );
            })}
            <div className="menu-sep" />
            <a className="menu-item" href="/playbook">
              {dict.common.roleGroupFilterGuideLink}
            </a>
          </div>
        </details>
      </span>
      <Link href={showAllRolesHref()} className="btn btn-ghost btn-sm">
        {l.showAllRolesLabel}
      </Link>
    </>
  ) : null;

  return (
    <main className="page">
      <div className="page-header">
        <div className="titles">
          <div className="eyebrow">{l.pageTitle}</div>
          <h1>
            {l.pageTitle.toLowerCase()}
            <span className="dot">.</span>
          </h1>
          <p className="meta">{l.subtitle}</p>
        </div>
        <div className="actions">
          {!isOutreachView && (
            <div className="segmented" role="group" aria-label={l.layoutTable + " / " + l.layoutBoard}>
              <Link href={layoutHref("table")} className={isBoard ? "" : "on"} aria-current={isBoard ? undefined : "page"}>
                <TableIcon className="icon" />
                {l.layoutTable}
                <LinkPendingDot />
              </Link>
              <Link href={layoutHref("board")} className={isBoard ? "on" : ""} aria-current={isBoard ? "page" : undefined}>
                <BoardIcon className="icon" />
                {l.layoutBoard}
                <LinkPendingDot />
              </Link>
            </div>
          )}
          <Link href="/contacts/import" className="btn btn-secondary">
            {dict.contactsImport.pageTitle}
          </Link>
          <NewContactDialog
            labels={newContactLabels}
            defaultOpen={sp.new === "1"}
            initialLinkedin={linkedinPrefill(sp.linkedin)}
            initialPrefill={parseProfilePrefill({ name: sp.li_name, title: sp.li_title, company: sp.li_company, location: sp.li_location })}
          />
        </div>
      </div>

      <nav className="view-tabs" aria-label={l.savedViewsGroupLabel}>
        {pinnedViewTabs.map((item) => renderViewTab(item))}
        {activeOverflowItem && renderViewTab(activeOverflowItem)}
        <DropdownMenu
          trigger={<>{l.moreViews} ▾</>}
          triggerClassName="view-tab"
          ariaLabel={l.moreViews}
          align="left"
        >
          {overflowViewTabs.map((item) => renderViewTab(item, true))}
        </DropdownMenu>
        <SaveViewDialog
          labels={{
            triggerLabel: l.saveView,
            title: l.saveViewDialogTitle,
            nameLabel: l.saveViewNameLabel,
            includesLabel: l.saveViewIncludesLabel,
            helpText: l.saveViewHelp,
            cancelLabel: l.newContactCancel,
            saveLabel: l.saveView,
          }}
          filtersQuery={currentFiltersQuery}
          summaryChips={saveViewSummaryChips}
        />
      </nav>

      {isOutreachView && outreachPage && (
        <>
          <nav className="view-tabs" aria-label={dict.outreach.laneNavLabel}>
            {OUTREACH_LANES.map((key) => {
              const active = key === lane;
              // Unfiltered lane size for both lanes; the filtered count is the table footer's "de N".
              const n = key === "hiring" ? outreachPage.laneSummary.hiring : outreachPage.laneSummary.readyForEmail;
              return (
                <Link
                  key={key}
                  href={laneUrl(key, sp.roles)}
                  className={`view-tab${active ? " active" : ""}`}
                  aria-current={active ? "page" : undefined}
                >
                  {key === "hiring" ? dict.outreach.laneHiringLabel : dict.outreach.laneReadyLabel}
                  <span className="count">{n}</span>
                  <LinkPendingDot />
                </Link>
              );
            })}
          </nav>
          <p className="meta lane-legend">
            {lane === "hiring"
              ? dict.outreach.laneHiringLegend(outreachPage.hiringCompanyCount)
              : dict.outreach.laneReadyLegend(
                  outreachPage.laneSummary.readyForEmail,
                  outreachPage.laneSummary.sources.backfill,
                  outreachPage.laneSummary.sources.emailSent,
                  outreachPage.laneSummary.sources.linkedin,
                )}
          </p>
        </>
      )}

      {isOutreachView ? (
        <section className="panel">
          <div className="eyebrow">{dict.common.filterEyebrow}</div>
          <form method="get" action="/contacts" className="filter-toolbar">
            <input type="hidden" name="view" value="outreach" />
            <input type="hidden" name="lane" value={lane} />
            {sp.roles === SHOW_ALL_ROLES_PARAM_VALUE && <input type="hidden" name="roles" value={SHOW_ALL_ROLES_PARAM_VALUE} />}
            <div className="filter-field">
              <label htmlFor="roleGroup">{dict.common.roleGroupLabel}</label>
              <select id="roleGroup" name="roleGroup" defaultValue={sp.roleGroup ?? ""}>
                <option value="">{dict.common.allGroups}</option>
                {ROLE_GROUPS.map((g) => (
                  <option key={g.key} value={g.key}>
                    {dict.roleGroups[g.key]}
                  </option>
                ))}
              </select>
            </div>
            <div className="filter-field">
              <label htmlFor="name">{dict.outreach.nameFilterLabel}</label>
              <input
                id="name"
                name="name"
                type="text"
                defaultValue={sp.name ?? ""}
                placeholder={dict.outreach.nameFilterPlaceholder}
              />
            </div>
            <div className="filter-field">
              <label htmlFor="companyCategory">{dict.home.companyCategoryLabel}</label>
              <select id="companyCategory" name="companyCategory" defaultValue={sp.companyCategory ?? ""}>
                <option value="">{dict.home.allCategories}</option>
                {COMPANY_CATEGORIES.map((c) => (
                  <option key={c.key} value={c.key}>
                    {dict.companyCategories[c.key]}
                  </option>
                ))}
              </select>
            </div>
            {laneOffersFilter(lane, "market") && (
              <>
                <div className="filter-field">
                  <label htmlFor="market">{dict.common.marketLabel}</label>
                  <select id="market" name="market" defaultValue={sp.market ?? ""}>
                    <option value="">{dict.common.allMarkets}</option>
                    {MARKETS.map((m) => (
                      <option key={m} value={m}>
                        {dict.markets[m]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="filter-checkbox-group" role="group">
                  {sp.market === "us" && (
                    <div className="filter-checkbox">
                      <label htmlFor="miamiOnly" className="checkbox-label">
                        <input id="miamiOnly" name="miamiOnly" type="checkbox" defaultChecked={sp.miamiOnly === "on"} />
                        {dict.common.miamiOnlyLabel}
                      </label>
                    </div>
                  )}
                  <div className="filter-checkbox">
                    <label htmlFor="excludeNever" className="checkbox-label">
                      <input id="excludeNever" name="excludeNever" type="checkbox" defaultChecked={sp.excludeNever === "on"} />
                      {dict.outreach.excludeNeverMessaged}
                    </label>
                  </div>
                  <div className="filter-checkbox">
                    <label htmlFor="hideOffshore" className="checkbox-label">
                      <input id="hideOffshore" name="hideOffshore" type="checkbox" defaultChecked={sp.hideOffshore === "on"} />
                      {dict.common.hideOffshoreLabel}
                    </label>
                  </div>
                  <div className="filter-checkbox">
                    <label htmlFor="startupsOnly" className="checkbox-label">
                      <input id="startupsOnly" name="startupsOnly" type="checkbox" defaultChecked={sp.startupsOnly === "on"} />
                      {dict.outreach.startupsOnlyLabel}
                    </label>
                  </div>
                </div>
              </>
            )}
            <button type="submit" className="filter-submit">
              {dict.common.filter}
            </button>
          </form>
        </section>
      ) : (
        <div className="toolbar">
          <FilterMenu
            baseParamsQuery={filterMenuBaseParams}
            chips={activeFilterChips}
            ownerSelectOptions={[
              { value: "me", label: l.filterOwnerMe },
              { value: "unassigned", label: l.filterOwnerUnassigned },
              ...ownerOptions.map((o) => ({ value: o.id, label: o.name })),
            ]}
            bdConnectedOptions={ownerOptions.map((o) => ({ value: o.id, label: o.name }))}
            statusOptions={PERSON_STATUSES.map((s) => ({ value: s, label: dict.leadStatuses[s] }))}
            emailStatusOptions={[
              { value: "verified", label: l.emailVerified },
              { value: "probable", label: l.emailProbable },
              { value: "none", label: l.emailNone },
            ]}
            marketOptions={MARKETS.map((m) => ({ value: m, label: dict.markets[m] }))}
            roleGroupOptions={ROLE_GROUPS.map((g) => ({ value: g.key, label: dict.roleGroups[g.key] }))}
            contactTypeOptions={CONTACT_TYPES.map((t) => ({ value: t, label: dict.contactTypes[t] }))}
            lastActivityOptions={[
              { value: "7", label: l.filterLastActivity7d },
              { value: "30", label: l.filterLastActivity30d },
              { value: "90", label: l.filterLastActivity90d },
            ]}
            industryGroupOptions={filterOptions.industryGroups.map((v) => ({ value: v, label: v }))}
            seniorityOptions={seniorityOptions(filterOptions.seniorities, dict.seniorities)}
            labels={{
              addFilterLabel: l.filtersPanelLabel,
              removeFilterLabel: l.filterRemoveLabel,
              applyLabel: l.filtersApply,
              cancelLabel: l.newContactCancel,
              anyLabel: l.filterOwnerAny,
              booleanOnLabel: l.filterBooleanOn,
              roleGroupFilterHintLabel: dict.common.roleGroupFilterHintLabel,
              roleGroupFilterHintMenuLabel: dict.common.roleGroupFilterHintMenuLabel,
              roleGroupFilterGuideLink: dict.common.roleGroupFilterGuideLink,
            }}
          />
          {activeFilterChips.length > 0 && (
            <Link href={clearAllFiltersHref()} className="btn btn-ghost btn-sm">
              {l.filtersClearAll}
            </Link>
          )}
          {hiddenRolesIndicator}
          {!isBoard && (
            <>
              <span className="spacer" />
              <span className="meta">
                {l.sortedByPrefix} <strong className="soft">{sort === "name" ? l.colName : l.colLastActivity}</strong>
              </span>
              <ColumnPicker
                viewKey={activeView.viewKey}
                allColumns={ALL_CONTACT_COLUMNS}
                visibleColumns={visibleColumns}
                columnLabels={columnLabelsByKey}
                labels={{
                  pickerLabel: l.columnsPickerLabel,
                  helpText: l.columnsPickerHelp,
                  nameLabel: l.colName,
                  applyLabel: l.columnsApply,
                  applyPendingLabel: l.columnsApplyPending,
                  resetLabel: l.columnsReset,
                  moveUpLabel: l.columnsMoveUp,
                  moveDownLabel: l.columnsMoveDown,
                }}
              />
              {/* A plain <a>, never a <Link>: Link prefetches, and prefetching a route handler RUNS it (the 5,000-row CSV
                  query, on every render and live-update refresh). */}
              <a href={toolbarExportHref()} className="btn btn-secondary btn-sm">
                {l.bulkExport}
              </a>
            </>
          )}
        </div>
      )}

      {/* Same chip and "mostrar todos" as the other views: the outreach lanes hide the "No priorizar" groups too. */}
      {isOutreachView && hiddenRolesIndicator && <div className="toolbar">{hiddenRolesIndicator}</div>}

      <BulkResultToast message={bulkMessage} variant={sp.bulkResult === "owner:forbidden" ? "error" : "success"} />
      {sp.bulkLimited === "1" && (
        <div className="alert alert-warn mb-lg">
          <p>{l.bulkLimitedNotice}</p>
        </div>
      )}

      {isOutreachView ? (
        outreachPage && lane === "hiring" && !outreachPage.hiringCompanyCount ? (
          // Same two-tier empty state as /outreach (parity gap closed): no
          // hiring companies synced at all is a different, more actionable
          // message than "synced, but none of your contacts match".
          <p className="muted">
            {dict.outreach.noHiringCompaniesPrefix}
            <Link href="/hiring">{dict.outreach.noHiringCompaniesLinkText}</Link>
            {dict.outreach.noHiringCompaniesSuffix}
          </p>
        ) : outreachPage && lane === "hiring" && outreachPage.hiringCompanyCount > 0 && !outreachPage.rows.length ? (
          <p className="muted">
            {dict.outreach.noMatchingContacts(
              outreachPage.hiringCompanyCount,
              Boolean(sp.roleGroup),
              sp.excludeNever === "on",
              Boolean(sp.companyCategory),
              sp.startupsOnly === "on",
            )}
          </p>
        ) : outreachPage && outreachPage.rows.length > 0 ? (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>{dict.outreach.tableName}</th>
                  <th>{dict.outreach.tablePosition}</th>
                  <th>{dict.outreach.tableCompany}</th>
                  <th>{dict.outreach.tableLastContact}</th>
                  <th>{dict.outreach.tablePreviousContact}</th>
                  <th>{dict.outreach.tableWhy}</th>
                  <th>{dict.outreach.tableMessage}</th>
                </tr>
              </thead>
              <tbody>
                {outreachPage.rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link href={`/contacts/${r.personId ?? r.id}`} className="name">
                        {[r.firstName, r.lastName].filter(Boolean).join(" ") || l.ownerNone}
                      </Link>
                    </td>
                    <td>{r.position ?? "—"}</td>
                    <td className="nowrap">
                      {r.company ?? "—"}
                      {startupListBadge(r.isStartup) === "startup" && (
                        <span className="badge badge-brand" title={r.startupReason ?? undefined}>
                          {dict.outreach.startupBadge}
                        </span>
                      )}
                      {startupListBadge(r.isStartup) === "unclassified" && (
                        <span className="badge badge-none" title={dict.outreach.startupUnclassifiedHint}>
                          {dict.outreach.startupUnclassifiedBadge}
                        </span>
                      )}
                      {r.offshoreHeavy && (
                        <span className="badge badge-offshore">
                          {dict.common.offshoreBadge(r.offshoreItCount, r.latamItCount)}
                        </span>
                      )}
                    </td>
                    <td className="nowrap meta">{r.lastActivity ? `${r.lastActivity.label} · ${relTime(r.lastActivity.createdAt)}` : "—"}</td>
                    <td className="nowrap">
                      {r.previousContact ? (
                        <>
                          <span className="owner-chip">
                            <Avatar
                              id={r.previousContact.bdId}
                              initials={initialsFromName(r.previousContact.name)}
                              variant="bd"
                              size="sm"
                            />
                            {r.previousContact.name}
                          </span>
                          <div className="meta">
                            {r.previousContact.label}
                            {r.previousContact.at ? ` · ${formatDayMonth(r.previousContact.at)}` : ""}
                          </div>
                        </>
                      ) : (
                        <span className="meta">— {dict.outreach.previousContactNone}</span>
                      )}
                    </td>
                    <td>
                      <div className="reason-chips">
                        {r.reasons.map((reason) => (
                          <span
                            key={reason}
                            className={
                              r.relationshipTier === "dormant"
                                ? "badge badge-neutral no-dot"
                                : r.isLeadership
                                  ? "badge badge-success no-dot"
                                  : "badge no-dot"
                            }
                          >
                            {reason}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td>
                      {(() => {
                        const target = outreachRowGenerateTarget(r);
                        if (target.kind === "none") {
                          return (
                            <>
                              <span className="badge badge-danger">{dict.outreach.generateUnavailable}</span>
                              <div className="meta">{dict.outreach.generateUnavailableReason}</div>
                            </>
                          );
                        }
                        return (
                          <GenerateMessageButton
                            boundAction={
                              target.kind === "contact"
                                ? generateOutreachMessage.bind(null, target.id, locale)
                                : generatePersonOutreachMessageAction.bind(null, target.id, locale)
                            }
                            labels={messageLabels}
                          />
                        );
                      })()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="table-footer">
              <span>{l.showingRange((currentPage - 1) * PAGE_SIZE + 1, Math.min(currentPage * PAGE_SIZE, outreachPage.total), outreachPage.total)}</span>
              <div className="row">
                {outreachPage.page > 1 && (
                  <Link href={outreachPageHref(outreachPage.page - 1)} className="btn btn-secondary btn-sm">
                    {l.prevPage}
                  </Link>
                )}
                <span>{l.pageOf(outreachPage.page, outreachPage.totalPages)}</span>
                {outreachPage.page < outreachPage.totalPages && (
                  <Link href={outreachPageHref(outreachPage.page + 1)} className="btn btn-secondary btn-sm">
                    {l.nextPage}
                  </Link>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="empty">
            <p>{l.noResults}</p>
          </div>
        )
      ) : isBoard ? (
        <>
          {/* mockups/contacts-board.html:76 — "Las personas de la propia
              empresa nunca se muestran". Not board-specific enforcement: the
              identity resolver skips own-company matches at ingest time
              (src/lib/identity/matcher.ts skip_own_company), so no person
              row for an Avalith teammate ever exists to filter out, in
              either the table or the board. This note just surfaces that
              existing, already-universal invariant in the one place the
              mockup calls it out. */}
          <p className="meta mb-lg">{l.boardOwnCompanyNote}</p>
          <Board columns={boardColumns ?? []} dict={dict} tableHref={layoutHref("table")} />
        </>
      ) : rows.length === 0 ? (
        <div className="empty">
          <p>{l.noResults}</p>
        </div>
      ) : (
        <BulkActionsBar
          labels={bulkLabels}
          ownerOptions={ownerOptions}
          canReassignOwner={isAdminRole(me)}
          meId={me.id}
          view={activeView.viewKey}
          q={sp.q}
          page={currentPage}
          columns={visibleColumns}
          locale={locale}
          messageLabels={messageLabels}
          total={total}
          filtersQuery={currentFiltersQuery}
          sort={sort}
          roles={sp.roles}
          wholeViewExportHref={toolbarExportHref()}
        >
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th className="col-check">
                    <input type="checkbox" id="select-all-contacts" aria-label={l.bulkSelectAllLabel} />
                  </th>
                  <th className={sort === "name" ? "sorted" : undefined}>
                    <Link href={sortHref("name")} >
                      {l.colName}
                      {sort === "name" && <span className="sort">↓</span>}
                    </Link>
                  </th>
                  {visibleColumns.map((key) =>
                    key === "lastActivity" ? (
                      <th key={key} className={sort === "lastActivity" ? "sorted" : undefined}>
                        <Link href={sortHref("lastActivity")} >
                          {columnLabel(key, l)}
                          {sort === "lastActivity" && <span className="sort">↓</span>}
                        </Link>
                      </th>
                    ) : (
                      <th key={key}>{columnLabel(key, l)}</th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td className="col-check">
                      <input type="checkbox" name="personId" value={row.id} aria-label={row.firstName ?? row.id} />
                    </td>
                    <td>
                      <div className="cell-person">
                        <Avatar
                          id={row.id}
                          initials={initialsFromName(
                            [row.firstName, row.lastName].filter(Boolean).join(" ") || row.id,
                          )}
                        />
                        <div>
                          <Link href={`/contacts/${row.id}`} className="name">
                            {[row.firstName, row.lastName].filter(Boolean).join(" ") || l.ownerNone}
                          </Link>
                          {row.jobTitle && <div className="sub">{row.jobTitle}</div>}
                        </div>
                      </div>
                    </td>
                    {visibleColumns.map((key) => (
                      <td key={key} className={key === "created" ? "nowrap meta" : undefined}>
                        {columnCell(key, row, dict, relTime, hiringCompanyKeysForBadge, doNotCallIds)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="table-footer">
              <span>{l.showingRange(from, to, total)}</span>
              <div className="row">
                {currentPage > 1 && (
                  <Link href={pageHref(currentPage - 1)} className="btn btn-secondary btn-sm">
                    {l.prevPage}
                  </Link>
                )}
                <span>{l.pageOf(currentPage, totalPages)}</span>
                {currentPage < totalPages && (
                  <Link href={pageHref(currentPage + 1)} className="btn btn-secondary btn-sm">
                    {l.nextPage}
                  </Link>
                )}
              </div>
            </div>
          </div>
        </BulkActionsBar>
      )}
    </main>
  );
}
