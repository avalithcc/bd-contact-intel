import { generateText } from "ai";
import { judgeHiringPosts } from "@/lib/hiring/postJudge";
import { recordDiscoveryLeads, recordPostSignals, savePollOutcomes, selectDuePersons } from "@/lib/hiring/postPollDb";
import { fetchPloidPosts } from "@/lib/hiring/postPollPloid";
import { abandonStalePending, type PostPollRunDeps } from "@/lib/hiring/postPollRun";
import { createMonidClient } from "@/lib/monid/client";
import { getMonidConfig } from "@/lib/monid/config";
import { checkSpendHeadroom } from "@/lib/monid/spend";

/** The judge has no bound of its own; one batch past this is abandoned (its posts come back unjudged) so a person cannot outlive the budget arithmetic. */
const JUDGE_TIMEOUT_MS = 45_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The ONLY file that touches `@/db` or builds a Monid client. The client exists only when getMonidConfig allows it (Vercel production). */
function buildClient() {
  const cfg = getMonidConfig();
  return cfg.ok ? { ok: true as const, client: createMonidClient({ config: cfg.config }) } : { ok: false as const, reason: cfg.reason };
}

type GenerateArgs = Parameters<typeof generateText>[0];
const boundedGenerate = ((opts: GenerateArgs) => generateText({ ...opts, abortSignal: AbortSignal.timeout(JUDGE_TIMEOUT_MS) } as GenerateArgs)) as typeof generateText;

let cached: ReturnType<typeof buildClient> | undefined;
const monid = () => (cached ??= buildClient());

export const realPostPollDeps: PostPollRunDeps = {
  clock: Date.now,
  async gate() {
    const m = monid();
    if (!m.ok) return { ok: false, reason: m.reason };
    const spend = await checkSpendHeadroom({ client: m.client });
    return spend.ok ? { ok: true } : { ok: false, reason: spend.reason };
  },
  selectDue: async (limit, refreshHours) => {
    const due = await selectDuePersons(limit, refreshHours);
    return { rows: abandonStalePending(due.rows, Date.now()), total: due.total };
  },
  async fetchPosts(person) {
    const m = monid();
    return m.ok ? fetchPloidPosts(m.client, person, sleep, (outcome, at) => savePollOutcomes([outcome], at)) : { kind: "error", message: m.reason };
  },
  judge: (posts) => judgeHiringPosts(posts, boundedGenerate),
  recordSignals: (rows) => recordPostSignals(rows),
  recordLeads: (personId, leads) => recordDiscoveryLeads(personId, leads),
  saveOutcome: (outcome, at) => savePollOutcomes([outcome], at),
};

