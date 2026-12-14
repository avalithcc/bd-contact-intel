"use server";

/**
 * Bulk "Generar mensajes" (mockups/contacts.html `.bulk-bar`) — smallest
 * faithful version per owner decision: reuses the SAME per-person generator
 * `/contacts/[id]` already calls (generatePersonMessage.ts
 * generatePersonOutreachMessage), looped sequentially (never
 * Promise.all — one AI Gateway call at a time) over the selected ids,
 * capped at MAX_BULK_GENERATE_MESSAGES (src/lib/contacts/bulkMessages.ts;
 * flagged in the checklist as needing owner confirmation on the exact
 * number). `person.id` is the correct id space here (NOT the legacy
 * `contact.id` `/outreach`'s generateOutreachMessage reads) since `/contacts`
 * table rows are unified Contacts — using the wrong generator would return
 * "not found" for any person without a legacy `contact` row.
 *
 * Called directly from a client component (BulkGenerateMessagesButton.tsx)
 * as a plain async function — not wired to `useActionState`/a `<form>` — so
 * it can't live inside BulkActionsBar's single shared `<form>` (nested
 * forms aren't valid HTML, and this needs to return a result array to
 * render, not redirect).
 */
import { getCurrentBd } from "@/lib/queries";
import { sanitizeBulkPersonIds } from "@/lib/contacts/bulkOwner";
import { capBulkGenerateMessageIds, MAX_BULK_GENERATE_MESSAGES } from "@/lib/contacts/bulkMessages";
import { getContactIdsForFilters, getContactListRowsByIds } from "@/lib/contacts/listQueries";
import { resolveBulkRoleVisibility } from "@/lib/contacts/bulkTargetIds";
import { BULK_RUN_OUT_OF_TIME, runBulkGenerate } from "@/lib/contacts/bulkGenerateRun";
import { getDictionary } from "@/lib/i18n/server";
import { generateBulkPersonOutreachMessage } from "@/lib/outreach/generatePersonMessage";
import { readStoredPostingDescriptions } from "@/lib/hiring/postingDescriptionFill";
import type { Locale } from "@/lib/i18n/locales";
import type { GenerateOutreachMessageResult } from "@/app/(app)/outreach/actions";
import type { ContactFilters } from "@/lib/contacts/viewFilters";
import type { ContactSortKey } from "@/lib/contacts/sort";

export interface BulkGenerateMessageResult {
  personId: string;
  name: string;
  result: GenerateOutreachMessageResult;
}

export interface BulkGenerateMessagesResponse {
  results: BulkGenerateMessageResult[];
  wasCapped: boolean;
}

/** "Seleccionar los N" filter-wide mode still caps Generar mensajes at
 * MAX_BULK_GENERATE_MESSAGES (25) — the mockup's "select all N" doesn't
 * mean "generate a message for all N", only the owner/task/export actions
 * scale to the full filtered set. When `filterTarget` is given, ids are
 * re-derived server-side (same getContactIdsForFilters guarantee as the
 * other bulk actions) instead of trusting client-sent ids. */
export async function bulkGenerateMessagesAction(
  locale: Locale,
  rawPersonIds: string[],
  filterTarget?: { filters: ContactFilters; q?: string; sort: ContactSortKey; roles?: string } | null,
): Promise<BulkGenerateMessagesResponse> {
  const me = await getCurrentBd();
  const dict = await getDictionary();

  let ids: string[];
  let wasCapped: boolean;
  if (filterTarget) {
    // "Seleccionar los N" MUST act on exactly what the list shows — same
    // roleVisibility.ts resolution as the table (BulkGenerateMessagesButton
    // forwards `roles` alongside filters/q/sort).
    const roleVisibility = resolveBulkRoleVisibility(filterTarget.roles, filterTarget.filters);
    const derived = await getContactIdsForFilters(
      filterTarget.filters,
      me.id,
      filterTarget.q,
      filterTarget.sort,
      dict,
      MAX_BULK_GENERATE_MESSAGES,
      undefined,
      roleVisibility.hiddenRoleGroups,
    );
    ids = derived.ids;
    wasCapped = derived.total > derived.ids.length;
  } else {
    const sanitized = sanitizeBulkPersonIds(rawPersonIds);
    ({ ids, wasCapped } = capBulkGenerateMessageIds(sanitized));
  }

  const rows = ids.length ? await getContactListRowsByIds(ids, dict) : [];
  const rowById = new Map(rows.map((row) => [row.id, row]));

  // Job-ad text is read from STORAGE only: the bulk path adds no network time. This request already carries up to 25 sequential AI
  // calls under a budgeted deadline (BULK_GENERATE_BUDGET_MS), so a fetch phase here would eat headroom nobody measured. The trade-off: a company whose
  // postings have no stored description gets no ad text in a bulk draft (the generic email, exactly as before). The companies that
  // matter are prefilled by the daily auto run; a BD who wants the ad text for any other one drafts a single contact, and that
  // path fetches it and stores it for everyone after.
  // Bulk never offers the payroll conversion: generateBulkPersonOutreachMessage has no parameter for it (tests/unit/personMessageForm.test.ts).
  // Sequential by design (owner decision) and deadline-budgeted: see runBulkGenerate. The clock starts here, so the reads above
  // are not charged to the budget.
  const run = await runBulkGenerate({
    ids,
    generate: (personId) => generateBulkPersonOutreachMessage(personId, locale, readStoredPostingDescriptions),
    skipped: BULK_RUN_OUT_OF_TIME,
  });
  const results: BulkGenerateMessageResult[] = run.map(({ id: personId, result }) => {
    const row = rowById.get(personId);
    const name = row ? [row.firstName, row.lastName].filter(Boolean).join(" ") || personId : personId;
    return { personId, name, result };
  });

  return { results, wasCapped };
}
