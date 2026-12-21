import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkSpendHeadroom } from "@/lib/monid/spend";
import { createMonidClient, type FetchLike } from "@/lib/monid/client";

const usage = (cost: unknown) => ({ getUsage: async () => ({ ok: true as const, value: { runs: 3, cost: cost as number, to: "2026-12-31" } }) });
const env = (cap?: string) => ({ MONID_MONTHLY_SPEND_CAP_USD: cap });

describe("checkSpendHeadroom", () => {
  it("fails closed on an unset, blank, negative, NaN or infinite cap, without reading usage", async () => {
    for (const bad of [undefined, "", "  ", "-1", "NaN", "Infinity", "abc", "1e3", "$5"]) {
      let reads = 0;
      const r = await checkSpendHeadroom({ client: { getUsage: async () => { reads++; return { ok: true as const, value: { runs: 0, cost: 0, to: null } }; } }, env: env(bad) });
      assert.deepEqual(r, { ok: false, reason: "invalid_cap" }, `cap ${bad}`);
      assert.equal(reads, 0);
    }
  });

  it("0 is the kill switch and spends no read", async () => {
    const r = await checkSpendHeadroom({ client: { getUsage: async () => { throw new Error("must not read"); } }, env: env("0") });
    assert.deepEqual(r, { ok: false, reason: "kill_switch", capUsd: 0 });
  });

  it("refuses at or over the cap and names both numbers", async () => {
    assert.deepEqual(await checkSpendHeadroom({ client: usage(5.2), env: env("5") }), { ok: false, reason: "cap_reached", capUsd: 5, observedUsd: 5.2, window: "month", to: "2026-12-31" });
    // equal is refused: 0.003 against "0.003" must not slip through on a float comparison of a sum
    assert.equal((await checkSpendHeadroom({ client: usage(0.003), env: env("0.003") })).ok, false);
  });

  it("allows below the cap and reports the numbers", async () => {
    assert.deepEqual(await checkSpendHeadroom({ client: usage(0.00015), env: env("5") }), { ok: true, capUsd: 5, observedUsd: 0.00015, window: "month", to: "2026-12-31" });
  });

  it("a cost that is not a finite number >= 0 is unreadable, never read as zero", async () => {
    for (const bad of [null, undefined, "", "  ", "lots", Number.NaN, -0.5, Number.POSITIVE_INFINITY, {}]) {
      assert.deepEqual(await checkSpendHeadroom({ client: usage(bad), env: env("5") }), { ok: false, reason: "usage_unreadable", window: "month" }, String(bad));
    }
  });

  it("a plain decimal string cost is read as that number", async () => {
    assert.deepEqual(await checkSpendHeadroom({ client: usage("1.5"), env: env("5") }), { ok: true, capUsd: 5, observedUsd: 1.5, window: "month", to: "2026-12-31" });
  });

  it("refuses a cap above the typo bound, including a 400-digit string that Number() turns into Infinity", async () => {
    for (const huge of ["99999999", "10000.01", "9".repeat(400)]) {
      assert.deepEqual(await checkSpendHeadroom({ client: usage(0), env: env(huge) }), { ok: false, reason: "invalid_cap" }, huge.slice(0, 12));
    }
    assert.equal((await checkSpendHeadroom({ client: usage(0), env: env("10000") })).ok, true);
  });

  it("producer and consumer on one path: a real usage body with no `to` and a null cost", async () => {
    const via = (body: unknown) => createMonidClient({ config: { apiKey: "k", baseUrl: "https://x.test" }, fetchImpl: (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as FetchLike });
    assert.deepEqual(await checkSpendHeadroom({ client: via({ totals: { runs: 2, cost: 9 } }), env: env("5") }), { ok: false, reason: "cap_reached", capUsd: 5, observedUsd: 9, window: "month", to: null });
    assert.deepEqual(await checkSpendHeadroom({ client: via({ totals: { runs: 1, cost: null }, to: "2026-12-31" }), env: env("5") }), { ok: false, reason: "usage_unavailable", capUsd: 5, window: "month" });
  });

  it("an unavailable usage endpoint refuses rather than assuming zero spend", async () => {
    const r = await checkSpendHeadroom({ client: { getUsage: async () => ({ ok: false as const, status: 500 }) }, env: env("5") });
    assert.deepEqual(r, { ok: false, reason: "usage_unavailable", capUsd: 5, window: "month" });
  });

  it("asks usage for the calendar month window", async () => {
    const seen: string[] = [];
    await checkSpendHeadroom({ client: { getUsage: async (range: string) => { seen.push(range); return { ok: true as const, value: { runs: 0, cost: 0, to: null } }; } }, env: env("5") });
    assert.deepEqual(seen, ["month"]);
  });

  it("a usage response without `to` still refuses with a null reset instead of crashing", async () => {
    const client = { getUsage: async () => ({ ok: true as const, value: { runs: 1, cost: 9, to: null } }) };
    assert.deepEqual(await checkSpendHeadroom({ client, env: env("5") }), { ok: false, reason: "cap_reached", capUsd: 5, observedUsd: 9, window: "month", to: null });
  });
});
