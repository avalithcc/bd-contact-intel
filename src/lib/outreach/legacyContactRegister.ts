/**
 * The Spanish register for a generation that starts from a LEGACY `contact` row.
 *
 * The problem this closes, measured on 2026-12-14 by calling the screen's own query: the `/contacts` queue serves two
 * kinds of row, and the ones a BD has their own contact row for generate through `generateOutreachMessage`, which reads
 * the legacy `contact` table. THAT TABLE HAS NO COUNTRY COLUMN, so those rows resolved to neutral no matter who they
 * were - 8 of the 18 Argentines in the hiring lane and 12 of the 135 in the first page of ready_for_email. Not wrong
 * Spanish, but the feature silently working on some rows and not others, which is the failure shape this repo keeps
 * paying for.
 *
 * THE LINK IS CANONICAL, NOT A GUESS. `person_id_map` with legacy_table = 'contact' is the same mapping
 * listOutreachCandidates joins through to put `personId` on every row it returns; this reads that table directly rather
 * than re-deriving the pairing from a profile key or an email, which is how company-key aliases have slipped through
 * before. Nothing about the ranking, the queue's selector or which action a row routes to changes here.
 *
 * `person_id_map.person_id` IS NULLABLE (a contact skipped at migration maps to no person), and a mapped person may
 * have no country of their own - 23.176 of 28.062 do not. Both answer neutral, which is today's behaviour.
 */
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { person, personIdMap } from "@/db/schema";
import { personRegisterDefault } from "@/lib/outreach/personRegister";
import type { SpanishRegister } from "@/lib/outreach/spanishRegisterRule";

export async function legacyContactRegister(contactId: string): Promise<SpanishRegister> {
  const [row] = await db
    .select({ country: person.country })
    .from(personIdMap)
    .innerJoin(person, eq(person.id, personIdMap.personId))
    .where(and(eq(personIdMap.legacyTable, "contact"), eq(personIdMap.legacyId, contactId)))
    .limit(1);
  return personRegisterDefault(row?.country ?? null);
}
