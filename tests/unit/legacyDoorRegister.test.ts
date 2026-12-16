/**
 * The legacy generate door's register (src/lib/outreach/legacyContactRegister.ts).
 *
 * The `/contacts` queue serves rows a BD has their own `contact` row for through `generateOutreachMessage`, and that
 * table has NO country column, so those rows resolved to neutral for everybody. Measured on 2026-12-14: 8 of the 18
 * Argentines in the hiring lane and 12 of the first 500 ready_for_email rows. The resolution now goes through
 * person_id_map to the mapped person.
 *
 * These are source-shape assertions, the same pattern sequencePayrollOffer uses, because the function is one database
 * read: what can go wrong is WHICH table and WHICH column it reads, and that is visible in the source but invisible to
 * any stub that answers whatever the test asked for.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";

const SRC = readFileSync("src/lib/outreach/legacyContactRegister.ts", "utf8");

describe("legacyContactRegister", () => {
  it("reads the PERSON's own country, never the company's", () => {
    // The mutation: `company.country` instead of `person.country`. It would resolve, it would even look right on a
    // multinational's Argentine office, and it is the exact rule the feature exists to refuse - one country field on an
    // employer decided the language of 357 contacts wrongly, and 523 Argentines work for non-Argentine companies.
    assert.match(SRC, /select\(\{ country: person\.country \}\)/);
    assert.doesNotMatch(SRC, /company\.country/, "the employer's country must never reach the register");
    assert.doesNotMatch(SRC, /\bphone\b/, "a +54 number is not the owner's rule either");
  });

  it("joins through person_id_map on the 'contact' legacy table, the same link the queue itself uses", () => {
    // The mutation: re-deriving the pairing from profile_key or a verified email. company-key aliases have slipped
    // through that way before; person_id_map is the canonical mapping, and it is what listOutreachCandidates joins.
    assert.match(SRC, /from\(personIdMap\)/);
    assert.match(SRC, /eq\(personIdMap\.legacyTable, "contact"\)/);
    assert.match(SRC, /eq\(personIdMap\.legacyId, contactId\)/);
    assert.doesNotMatch(SRC, /profileKey|verifiedEmail/, "the pairing is read, not re-derived");
  });

  it("answers neutral rather than throwing when nothing maps", () => {
    // person_id_map.person_id IS NULLABLE (a contact skipped at migration maps to no person), and 23.176 of 28.062
    // mapped persons have no country of their own. Both must read as today's behaviour, not as an error.
    assert.match(SRC, /row\?\.country \?\? null/, "a missing row and a null country both fall through to the default");
    assert.match(SRC, /\.limit\(1\)/, "one row, so a duplicated mapping cannot fan out");
  });

  it("delegates the AR rule instead of restating it", () => {
    // The mutation: an inline `country === "Argentina"` here. Two copies of the rule means no single mutation fails it,
    // which is how the timeframe guard ended up unfalsifiable.
    assert.match(SRC, /personRegisterDefault\(/);
    assert.doesNotMatch(SRC, /"Argentina"|'Argentina'|"AR"|'AR'/, "the country rule lives in one place");
  });
});
