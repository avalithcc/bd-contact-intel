/**
 * Every domain asserted here came out of a REAL Sellbird discovery run (2026-12-09, 380 domains, preset "hiring"
 * via TinyFish). None is invented, because the screen's whole job is to survive this specific noise.
 *
 * Every test names the mutation it catches. The asymmetry that shapes them: a job board that slips through costs a
 * polluted company row and a wasted verification credit, and someone notices. A real target wrongly rejected is
 * INVISIBLE - nobody learns it was dropped. So the accept side is tested at least as hard as the reject side.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeDomain, parentOfCareersSubdomain, screenDomain } from "@/lib/sellbird/screen";

/** Real targets from the same run. Mutation: widening any rule until a genuine company gets dropped. */
const REAL_TARGETS = [
  "adyen.com",
  "airwallex.com",
  "atlassian.com",
  "stripe.com",
  "revolut.com",
  "snowflake.com",
  "twilio.com",
  "deel.com",
  "deliveryhero.com",
  "bigcommerce.com",
  "brankas.com",
  "britepayments.com",
  "charliehealth.com",
  "bask.health",
  "atomlearning.com",
  "amboss.com",
  "bgaming.com",
  "whatnot.com",
  "okta.com",
  "hubspot.com",
];

test("every real target in the run passes the screen", () => {
  for (const d of REAL_TARGETS) {
    const v = screenDomain(d);
    assert.equal(v.pass, true, `${d} was rejected: ${v.pass === false ? `${v.reason} / ${v.rule}` : ""}`);
  }
});

/**
 * The owner's trained ICP names "IT Services & Software Consultancies (subcontracting delivery capacity)", and the
 * CRM marks these four `qualified` with 64 people between them. Mutation: adding a "looks like a competitor" rule,
 * which would discard the best-qualified accounts in the file.
 */
test("IT consultancies pass: the ICP names them and the CRM has them qualified", () => {
  for (const d of ["capgemini.com", "cognizant.com", "epam.com", "nttdata.com", "deloitte.com", "abstract-technology.de"]) {
    assert.equal(screenDomain(d).pass, true, `${d} must not be screened out as a competitor`);
  }
});

test("job boards from the run are rejected as job boards", () => {
  for (const d of ["builtin.com", "builtinnyc.com", "careerbuilder.com", "cryptocurrencyjobs.co", "dailyremote.com", "bettingjobs.com", "bandana.com"]) {
    const v = screenDomain(d);
    assert.equal(v.pass, false, `${d} slipped through`);
    if (v.pass === false) assert.equal(v.reason, "job_board");
  }
});

/** A talent marketplace sells what we sell; a "hiring" signal there is its own bench, not a client's need. */
test("staffing and talent marketplaces are rejected, and NOT as job boards", () => {
  for (const d of ["arc.dev", "braintrust.dev", "apexsystems.com", "aigamingrecruitment.io"]) {
    const v = screenDomain(d);
    assert.equal(v.pass, false, `${d} slipped through`);
    if (v.pass === false) assert.equal(v.reason, "recruiting_marketplace", `${d} should be told apart from a listings site`);
  }
});

/**
 * Mutation: dropping the investment-TLD rule. Its witness is not hypothetical: Sellbird own cohort builder, with
 * the signals properly curated, returned FOUR companies for "we know who decides AND they have open roles on a real
 * board" - and three were venture funds (blumbergcapital.com, b.capital, hivemind.capital). A fund careers page
 * aggregates its portfolio postings, so it fires every signal harder than a genuine target. hivemind.capital was
 * the one the deny list missed, which is why the TLD rule exists.
 */
test("investment TLDs are rejected: no signal can tell a fund from a hiring company", () => {
  for (const d of ["hivemind.capital", "example.vc", "someone.ventures", "a.fund"]) {
    const v = screenDomain(d);
    assert.equal(v.pass, false, `${d} slipped through`);
    if (v.pass === false) assert.equal(v.reason, "investor");
  }
  // The registrable name may contain the word without being a fund.
  assert.equal(screenDomain("capitalone.com").pass, true, "a TLD rule must not become a substring rule");
  assert.equal(screenDomain("venturebeat.com").pass, true, "a TLD rule must not become a substring rule");
  // Mutation: putting `.capital` back on the TLD rule. cocos.capital is an Argentine broker the CRM already tracks
  // with open IT roles - a genuine fintech target. It surfaced in the CRM seed list, which is how the rule was
  // caught dropping it. Funds that use .capital are denied by name instead.
  assert.equal(screenDomain("cocos.capital").pass, true, "a real fintech on .capital must survive");
  assert.equal(screenDomain("hivemind.capital").pass, false, "a fund on .capital is denied by name");
});

test("venture funds are rejected: they publish portfolio job pages but buy no delivery", () => {
  for (const d of ["accel.com", "b.capital", "blackbird.vc", "canaan.com", "blumbergcapital.com"]) {
    const v = screenDomain(d);
    assert.equal(v.pass, false, `${d} slipped through`);
    if (v.pass === false) assert.equal(v.reason, "investor");
  }
});

/**
 * Mutation: matching the label rules as free substrings instead of whole labels. That is the change that silently
 * drops a real company, so both halves are pinned: the subdomain fires, the lookalike second-level name does not.
 */
test("a careers SUBDOMAIN is rejected, but the same word inside a registrable name is not", () => {
  for (const d of ["career.luxoft.com", "career.softserveinc.com", "career.deploja.se", "career.dripify.com"]) {
    const v = screenDomain(d);
    assert.equal(v.pass, false, `${d} slipped through`);
    if (v.pass === false) assert.equal(v.reason, "ats_host");
  }
  // Not from the run: the lookalikes that a substring rule would wrongly kill.
  assert.equal(screenDomain("careerscience.com").pass, true, "a substring rule would wrongly drop this");
  assert.equal(screenDomain("jobscience.io").pass, true, "a substring rule would wrongly drop this");
  assert.equal(screenDomain("bloglovin.com").pass, true, "a substring rule would wrongly drop this");
});

/**
 * Mutation: the FIRST version of the vanity-TLD rule, which rejected every .jobs/.careers domain as a job board.
 * Running it over the whole 380-domain run showed it had silently discarded fanduel.careers, grab.careers and
 * pearson.jobs - three real targets - which is exactly the invisible drop the screen is written to avoid. The rule
 * now tells a BRAND under a vanity TLD apart from a GENERIC WORD under one, and both halves are pinned here.
 */
test("a vanity hiring TLD on a real brand is re-pointable, not a job board", () => {
  for (const d of ["fanduel.careers", "grab.careers", "pearson.jobs"]) {
    const v = screenDomain(d);
    assert.equal(v.pass, false, `${d} is still not importable as given`);
    if (v.pass === false) {
      assert.equal(v.reason, "ats_host", `${d} is a real company careers site, not a listings board`);
      assert.match(v.rule, /re-point at the brand/);
    }
  }
});

test("a vanity hiring TLD on a generic word IS a job board", () => {
  for (const d of ["startup.jobs", "simplify.jobs", "ecommerce.jobs", "notify.careers"]) {
    const v = screenDomain(d);
    assert.equal(v.pass, false, `${d} slipped through`);
    if (v.pass === false) assert.equal(v.reason, "job_board", `${d} is a listings site, not one company careers page`);
  }
});

test("the remaining .jobs hosts from the run are still rejected", () => {
  for (const d of ["aog.jobs", "coupang.jobs", "9am.careers"]) {
    assert.equal(screenDomain(d).pass, false, `${d} slipped through`);
  }
});

/** Mutation: dropping the parent helper, which is how a rejected careers subdomain still becomes a usable company. */
test("a rejected careers subdomain yields its parent company domain", () => {
  assert.equal(parentOfCareersSubdomain("career.luxoft.com"), "luxoft.com");
  assert.equal(parentOfCareersSubdomain("careers.example.co.uk"), "example.co.uk");
  // Only for the careers case: a job board's parent is still a job board, so it must not be offered as a company.
  assert.equal(parentOfCareersSubdomain("jobs.example.com"), null);
  assert.equal(parentOfCareersSubdomain("adyen.com"), null);
});

/** Mutation: letting a name, an address or a bare label through as if it were a domain. */
test("normalizeDomain matches the schema's normalization and refuses a non-hostname", () => {
  assert.equal(normalizeDomain("HTTPS://WWW.Adyen.com/careers?x=1"), "adyen.com");
  assert.equal(normalizeDomain("https://sub.Example.CO.uk/"), "sub.example.co.uk");
  assert.equal(normalizeDomain("adyen.com."), "adyen.com");
  for (const bad of ["", "   ", "localhost", "Adyen", "someone@adyen.com", "two words.com"]) {
    assert.equal(normalizeDomain(bad), null, `"${bad}" must not normalize to a domain`);
  }
  assert.equal(screenDomain("Adyen").pass, false);
});
