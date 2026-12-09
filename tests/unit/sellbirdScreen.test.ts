/**
 * Two kinds of input, kept distinct on purpose:
 *
 *  - OBSERVED domains, from a real Sellbird discovery run (2026-12-09, 380 domains, preset "hiring" via TinyFish).
 *    These are what the screen must survive, and they are the reason the deny lists hold what they hold.
 *  - CONSTRUCTED lookalikes (careerscience.com, jobscience.co.uk, bloglovin.com, example.vc, careers.com.ar). The
 *    run contained no near-miss, so a rule could be widened into a substring test and nothing observed would
 *    notice. These exist to fail when that happens. They are labelled where they appear; an earlier version of
 *    this header claimed "none is invented", which was simply false.
 *
 * Every test names the mutation it catches, and the name must be TRUE: a review found that the stated mutation
 * `sub === r.label` -> `sub.includes(r.label)` survived every assertion here, because every lookalike had exactly
 * two labels and the subdomain rule never ran on them. The three-label lookalikes below exist to kill it.
 *
 * The asymmetry that shapes all of this: a job board that slips through costs a polluted company row and a wasted
 * verification credit, and someone notices. A real target wrongly rejected is INVISIBLE - nobody learns it was
 * dropped. So the accept side is tested at least as hard as the reject side.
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
  // Only the careers labels get a parent: `jobs.` is not offered as a re-point candidate.
  assert.equal(parentOfCareersSubdomain("jobs.example.com"), null);
  assert.equal(parentOfCareersSubdomain("adyen.com"), null);
});

/**
 * Mutation: returning the parent WITHOUT re-screening it. That walks a domain the screen just rejected back in
 * through the one door this file leaves open, and the re-point path is the door nobody audits.
 */
test("a parent that is itself rejected is not offered as a company", () => {
  // Preconditions asserted, so this test fails loudly if either domain ever leaves its deny set, rather than
  // passing for the wrong reason.
  assert.equal(screenDomain("builtin.com").pass, false, "precondition: builtin.com is a denied job board");
  assert.equal(screenDomain("arc.dev").pass, false, "precondition: arc.dev is a denied talent marketplace");
  assert.equal(parentOfCareersSubdomain("careers.builtin.com"), null);
  assert.equal(parentOfCareersSubdomain("career.arc.dev"), null);
  // ...while a parent that passes is still handed back, or the fix would have broken the feature.
  assert.equal(parentOfCareersSubdomain("careers.adyen.com"), "adyen.com");

  // KNOWN LIMIT, asserted so it is a recorded decision and not a surprise: the big ATS hosts are NOT in the deny
  // sets, because Sellbird's own discovery query already excludes them by domain, so they never reach this screen
  // and the file's rule is that every entry was observed in a real run. If that upstream exclusion is ever
  // removed, `career.lever.co` yields `lever.co` as though it were a target, and THIS is the line that changes.
  assert.equal(parentOfCareersSubdomain("career.lever.co"), "lever.co");
});

/**
 * CONSTRUCTED. Mutation: treating `labels.length > 2` as "has a subdomain". Under a two-part public suffix the
 * first label IS part of the registrable name, so that reading both rejected real names and made the parent helper
 * hand back a public suffix as though `com.ar` were a company.
 */
test("a two-part public suffix is not a subdomain", () => {
  for (const d of ["careers.com.ar", "career.co.uk", "jobscience.co.uk", "blog.com.br"]) {
    assert.equal(screenDomain(d).pass, true, `${d} is a registrable name, not a hiring host`);
    assert.equal(parentOfCareersSubdomain(d), null, `${d} must not yield a public suffix as a company`);
  }
  // The real subdomain case under the same suffix still works, so the guard did not simply disable the rule.
  assert.equal(screenDomain("careers.luxoft.com.ar").pass, false);
  assert.equal(parentOfCareersSubdomain("careers.luxoft.com.ar"), "luxoft.com.ar");
});

/**
 * Mutation: deny-listing a rejection whose scope is a HOSTNAME. `jobs.stripe.com` is Stripe's hiring host; if a
 * caller writes it to a permanent deny list that matches by parent, stripe.com is lost forever. `reason` alone
 * cannot tell the two apart - this one is `job_board`, exactly like builtin.com.
 */
test("a rejection says whether the registrable domain or only the host is unusable", () => {
  const board = screenDomain("builtin.com");
  assert.equal(board.pass === false && board.scope, "domain");
  for (const host of ["jobs.stripe.com", "blog.stripe.com", "career.luxoft.com", "pearson.jobs"]) {
    const v = screenDomain(host);
    assert.equal(v.pass === false && v.scope, "hostname", `${host} must never be deny-listed`);
  }
  const fund = screenDomain("example.vc");
  assert.equal(fund.pass === false && fund.scope, "domain");
});

/** Mutation: deleting an entry from the ATS_HOSTS or NOT_A_COMPANY sets, which no assertion used to witness. */
test("the ATS and non-company entries from the run are rejected, each as its own reason", () => {
  const ats = screenDomain("app.swibit.com");
  assert.equal(ats.pass === false && ats.reason, "ats_host");
  const nonCompany = screenDomain("anitab.org");
  assert.equal(nonCompany.pass === false && nonCompany.reason, "not_a_company");
});

/** Mutation: letting a name, an address or a bare label through as if it were a domain. */
test("normalizeDomain matches the schema's normalization and refuses a non-hostname", () => {
  assert.equal(normalizeDomain("HTTPS://WWW.Adyen.com/careers?x=1"), "adyen.com");
  assert.equal(normalizeDomain("https://sub.Example.CO.uk/"), "sub.example.co.uk");
  assert.equal(normalizeDomain("adyen.com."), "adyen.com");
  // The strips LOOP and the port goes: a single pass left `www.x.com` here, and a surviving port made the last
  // label `vc:443`, which walked `stripe.vc:443` straight past the investment-TLD rule.
  assert.equal(normalizeDomain("www.www.adyen.com"), "adyen.com");
  assert.equal(normalizeDomain("adyen.com.."), "adyen.com");
  assert.equal(normalizeDomain("adyen.com:443"), "adyen.com");
  assert.equal(screenDomain("example.vc:443").pass, false, "a port must not hide an investment TLD");
  for (const bad of ["", "   ", "localhost", "Adyen", "someone@adyen.com", "two words.com"]) {
    assert.equal(normalizeDomain(bad), null, `"${bad}" must not normalize to a domain`);
  }
  // The reason is asserted, not just the rejection: "malformed" is what tells a caller this was never a domain and
  // so belongs on no list at all.
  const bare = screenDomain("Adyen");
  assert.equal(bare.pass === false && bare.reason, "malformed");
});
