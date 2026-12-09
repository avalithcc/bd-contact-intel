/**
 * The screen a Sellbird-discovered domain must pass before anything from it enters the CRM.
 *
 * WHY THIS EXISTS. Sellbird finds companies by searching the web for careers pages that mention a role we care
 * about. Its query excludes the big ATS hosts by domain (greenhouse, lever, workday, linkedin, indeed, glassdoor,
 * ziprecruiter and a dozen more), and that is all the screening there is. The first real run returned 380 domains,
 * of which 364 were unknown to the CRM, and the unknown population contained job boards, recruiting marketplaces
 * and venture funds sitting next to genuine targets. A job board's careers page mentions every role in the market,
 * so it matches every query we will ever write: it is the single most likely thing to come back, and the single
 * least useful.
 *
 * Importing one would create a CRM company called "Built In NYC" with a decision maker and a verified address, and
 * an outreach draft offering engineering capacity to a listings site. That is the same class of error as reading a
 * job board's own posting list as a lead list.
 *
 * WHAT THIS DELIBERATELY DOES NOT REJECT: IT consultancies and software services firms. They look like competitors
 * and the instinct is to drop them, but the owner's trained ICP names them explicitly ("IT Services & Software
 * Consultancies (subcontracting delivery capacity)") and the CRM's own data agrees: Capgemini, Cognizant, EPAM and
 * NTT Data are all marked `qualified` and hold 64 people between them. They buy delivery capacity. Screening them
 * out would discard the best-qualified accounts in the file.
 *
 * WHY A DENY LIST AND NOT A CLASSIFIER. Every entry here is a domain or token observed in a real run, and the cost
 * of a wrong call is asymmetric: a job board that slips through costs a polluted company row and a wasted
 * verification credit, while a real target wrongly rejected is invisible - nobody ever learns it was dropped. So the
 * rules are narrow and literal, every rejection names the rule that fired, and `screenDomain` returns the reason
 * rather than a boolean, so a caller can log what it dropped and a human can audit the drop.
 *
 * THE TOKEN RULES ARE THE RISKY PART. A substring test on a company's domain is how a real target gets silently
 * dropped: "careers" matches `careers-r-us.com` (a board) and would also match a company that happened to put the
 * word in its domain. They are kept because an unbounded long tail of niche boards cannot be enumerated, but each
 * one is anchored (a leading or trailing label, or a whole label) rather than matched anywhere in the string, and
 * each is listed with the real domain that motivated it.
 */

/** Why a domain was rejected. Returned rather than a boolean so the caller can log and a human can audit. */
export type ScreenReason =
  | "job_board"
  | "recruiting_marketplace"
  | "investor"
  | "ats_host"
  | "not_a_company"
  | "malformed";

export type ScreenVerdict = { pass: true } | { pass: false; reason: ScreenReason; rule: string };

/**
 * Job boards and listings sites observed in the 2026-12-09 run. A board's careers page names every role in the
 * market, so it matches every query we write.
 */
const JOB_BOARDS = new Set([
  "builtin.com",
  "builtinaustin.com",
  "builtinnyc.com",
  "builtinsf.com",
  "careerbuilder.com",
  "career.com",
  "career.io",
  "careerexplorer.com",
  "cryptocurrencyjobs.co",
  "bettingjobs.com",
  "dailyremote.com",
  "bandana.com",
  "analyticsengineeringjobs.com",
  "aog.jobs",
  "9am.careers",
  "cybersecurityjob.co.uk",
  "cybersecurityjobsite.com",
  "betterengineer.com",
  "coursereport.com",
  "datatalks.club",
  "consultancy.uk",
  "contractoruk.com",
  "build5nines.com",
  // Vanity hiring TLDs whose brand label is a GENERIC WORD, so the site is a board rather than one company own
  // careers page. Listed explicitly because the TLD alone cannot tell "startup.jobs" from "fanduel.careers".
  "startup.jobs",
  "simplify.jobs",
  "ecommerce.jobs",
  "sorce.jobs",
  "scale.jobs",
  "notify.careers",
  "principled.careers",
]);

/**
 * Talent marketplaces and staffing agencies: they sell the same thing we do, to the same buyer, and a "hiring"
 * signal on their site is their own bench, not a client's need. Distinct from a consultancy, which BUYS capacity.
 */
const RECRUITING = new Set([
  "arc.dev",
  "braintrust.dev",
  "apexsystems.com",
  "aigamingrecruitment.io",
  "boston-link.com",
  "certainadvantage.co.uk",
  "acuityconsultants.co.za",
  "co-workertech.com",
  "arm.co.uk",
]);

/** Venture funds. They publish portfolio job pages, so they rank for every role query. They do not buy delivery. */
const INVESTORS = new Set([
  "accel.com",
  "b.capital",
  "blackbird.vc",
  "blumbergcapital.com",
  "canaan.com",
  // A .capital domain that really is a fund. The TLD is NOT evidence on its own: cocos.capital is an Argentine
  // broker, a genuine fintech target already in the CRM with open roles, so .capital stays off the TLD rule.
  "hivemind.capital",
]);

/** Hosted ATS and aggregator infrastructure. Sellbird's query excludes many; these are the ones that still got through. */
const ATS_HOSTS = new Set([
  "coupang.jobs",
  "app.swibit.com",
]);

/** Not a company we could sell engineering delivery to: a professional nonprofit, a certification body. */
const NOT_A_COMPANY = new Set([
  "anitab.org",
  "careercenter.iapmo.org",
]);

/**
 * Anchored label rules for the long tail no list can enumerate. Each is matched against the domain's LABELS, never
 * as a free substring, so `jobs.example.com` fires and `jobsonsoftware.com` does not. The real domain that
 * motivated each rule is named, because a rule with no witness is a rule nobody can audit.
 */
const LABEL_RULES: { label: string; reason: ScreenReason; rule: string }[] = [
  // `career.luxoft.com`, `career.softserveinc.com`, `career.deploja.se`, `career.dripify.com`: a careers SUBDOMAIN is
  // the company's hiring site, not its own domain. The parent is the company; importing the subdomain would create a
  // second company row for one business. Rejected here so the caller can re-point at the parent deliberately.
  { label: "career", reason: "ats_host", rule: "careers subdomain, not the company domain" },
  { label: "careers", reason: "ats_host", rule: "careers subdomain, not the company domain" },
  // `blog.gigsremote.com`: a blog host, and the article is about jobs elsewhere.
  { label: "blog", reason: "not_a_company", rule: "blog subdomain" },
  // `jobs.*` across many hosts.
  { label: "jobs", reason: "job_board", rule: "jobs subdomain" },
];

/** Normalizes the way `company.domain` is normalized in this schema: lowercase, no protocol, no www., no path. */
export function normalizeDomain(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === "") return null;
  const withoutScheme = trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  const host = withoutScheme.split(/[/?#]/)[0].replace(/^www\./, "").replace(/\.$/, "");
  // A domain needs at least one dot and no whitespace or @: anything else is a name, an address or a typo.
  if (!host.includes(".") || /[\s@]/.test(host)) return null;
  return host;
}

export function screenDomain(raw: string): ScreenVerdict {
  const domain = normalizeDomain(raw);
  if (domain === null) return { pass: false, reason: "malformed", rule: "not a hostname" };

  if (JOB_BOARDS.has(domain)) return { pass: false, reason: "job_board", rule: "known job board" };
  if (RECRUITING.has(domain)) return { pass: false, reason: "recruiting_marketplace", rule: "known staffing or talent marketplace" };
  if (INVESTORS.has(domain)) return { pass: false, reason: "investor", rule: "known venture fund" };
  if (ATS_HOSTS.has(domain)) return { pass: false, reason: "ats_host", rule: "known ATS or aggregator host" };
  if (NOT_A_COMPANY.has(domain)) return { pass: false, reason: "not_a_company", rule: "known nonprofit or certification body" };

  // Label rules apply only to a SUBDOMAIN label, never to the registrable name itself: a company legitimately named
  // "jobs.com" would be a job board anyway, but "careers" as the second-level name of a real business must survive.
  const labels = domain.split(".");
  if (labels.length > 2) {
    const sub = labels[0];
    for (const r of LABEL_RULES) {
      if (sub === r.label) return { pass: false, reason: r.reason, rule: r.rule };
    }
  }
  // A trailing `.jobs` or `.careers` TLD is a hiring SITE, not a company domain - but it is usually one real
  // company own careers page under a vanity TLD (fanduel.careers, grab.careers, pearson.jobs), not a board. The
  // first version of this rule rejected all of them as job boards and silently discarded three real targets, which
  // is the invisible-drop failure this file warns about. So it is now the same case as a careers SUBDOMAIN: not
  // importable as given, re-pointable at the brand. The generic-word ones are in JOB_BOARDS above and already
  // returned before this point.
  // Investment TLDs. Found because Sellbird own cohort builder ranked hivemind.capital in its TOP FOUR: a fund
  // careers page aggregates its whole PORTFOLIO job postings, so it fires OPEN_ROLES with many roles and
  // CONTACT_FOUND plus DECISION_MAKER_TITLE from its team page - it satisfies every signal better than a real
  // target does. No signal can tell them apart, which is the blind spot this whole file covers. These TLDs are
  // registered almost exclusively by investment firms, so the TLD alone is the evidence. `.capital` was in this
  // list and is NOT: cocos.capital is an Argentine broker the CRM already tracks with open roles, so the TLD would
  // have silently dropped a real target - the same invisible drop as the first vanity-TLD rule. Funds on .capital
  // go in the deny list above, by name.
  const tld = labels[labels.length - 1];
  if (tld === "vc" || tld === "ventures" || tld === "fund") {
    return { pass: false, reason: "investor", rule: `.${tld} TLD is an investment firm` };
  }
  if (tld === "jobs" || tld === "careers") {
    return { pass: false, reason: "ats_host", rule: `.${tld} vanity TLD: a careers site, re-point at the brand` };
  }

  return { pass: true };
}

/** The parent domain of a careers subdomain, so a rejected `career.luxoft.com` can be re-pointed at `luxoft.com`. */
export function parentOfCareersSubdomain(raw: string): string | null {
  const domain = normalizeDomain(raw);
  if (domain === null) return null;
  const labels = domain.split(".");
  if (labels.length <= 2) return null;
  if (!LABEL_RULES.some((r) => r.label === labels[0] && r.reason === "ats_host")) return null;
  return labels.slice(1).join(".");
}
