import type { Pool } from "@neondatabase/serverless";
import type { APIRequestContext } from "@playwright/test";

import { todayIn } from "../src/lib/day";
import { expect, test, type Seeded } from "./fixtures";
import { addExpense, auditActions, balances } from "./helpers";

// Issue #201, the backend of 結算方式: 合併換算 converts each record at its own rate, 保留各幣別
// gives each foreign currency one group rate for all its records (pins paused, not deleted)
// and creates a missing rate at today's market rate the first time a currency is used.
//
// Market rates come from `exchange_rates`, seeded here, so nothing needs the network. That
// table is shared by the whole database: each case uses a currency no other spec touches
// (SGD, AUD, GBP), past days of its own, and only removes the rows it inserted itself.

const TZ = "Asia/Taipei";

/**
 * Seeds `base`→TWD market rates (day → rate), runs `body`, then removes the rows it added.
 * A row already cached for a day (today's, fetched for real) is kept and its rate is what
 * `body` gets back for that day.
 */
async function withMarketRates(
  dbPool: Pool,
  base: string,
  rows: Record<string, number>,
  body: (rates: Record<string, number>) => Promise<void>,
) {
  const added: string[] = [];
  const actual: Record<string, number> = {};
  for (const [day, rate] of Object.entries(rows)) {
    const res = await dbPool.query(
      `INSERT INTO exchange_rates (base, quote, rate, as_of_date) VALUES ($1, 'TWD', $2, $3)
       ON CONFLICT DO NOTHING`,
      [base, rate, day],
    );
    if (res.rowCount) added.push(day);
    const { rows: read } = await dbPool.query(
      "SELECT rate FROM exchange_rates WHERE base = $1 AND quote = 'TWD' AND as_of_date = $2",
      [base, day],
    );
    actual[day] = Number(read[0].rate);
  }
  try {
    await body(actual);
  } finally {
    if (added.length > 0) {
      await dbPool.query(
        "DELETE FROM exchange_rates WHERE base = $1 AND quote = 'TWD' AND as_of_date = ANY($2::date[])",
        [base, added],
      );
    }
  }
}

/** 100 in `currency`, paid by the signed-in user and owed by the partner. */
function lend(
  request: APIRequestContext,
  seeded: Seeded,
  currency: string,
  opts: { spentAt?: string; fxRate?: number } = {},
) {
  return addExpense(request, seeded.groupId, {
    amount: 100,
    currency,
    shareType: "exact",
    payers: [{ payerId: seeded.userId, amount: 100 }],
    splits: [{ debtorId: seeded.partnerId, amount: 100 }],
    ...opts,
  });
}

async function patchSettings(request: APIRequestContext, groupId: number, data: object) {
  const res = await request.patch(`/api/groups/${groupId}/settings`, { data });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as { settlementMode: string; settlementCurrency: string };
}

type Preview = {
  balances: { userId: number; before: number; after: number }[];
  newRates: { base: string; quote: string; rate: number }[];
  unavailableRates: string[];
  pins: { before: number; after: number };
};

async function preview(request: APIRequestContext, groupId: number, data: object) {
  const res = await request.post(`/api/groups/${groupId}/settings/preview`, { data });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as Preview;
}

async function groupRates(dbPool: Pool, groupId: number) {
  const { rows } = await dbPool.query(
    "SELECT base, quote, rate FROM group_exchange_rates WHERE group_id = $1 ORDER BY base",
    [groupId],
  );
  return (rows as { base: string; quote: string; rate: string }[]).map((r) => ({
    base: r.base,
    quote: r.quote,
    rate: Number(r.rate),
  }));
}

/** The preview's "after" column, in the shape `balances()` returns. */
const afterOf = (p: Preview) =>
  new Map(p.balances.filter((b) => Math.abs(b.after) >= 0.005).map((b) => [b.userId, b.after]));

test.describe("結算方式", () => {
  test("switching back and forth moves balances, pausing and restoring a record's own rate", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    const { request } = authedPage;
    const day = "2018-05-01";
    const today = todayIn(TZ);
    await withMarketRates(dbPool, "SGD", { [day]: 20, [today]: 22 }, async (market) => {
      // Seeded: the user is +150 TWD. One SGD record at the day's market rate, one pinned at 30.
      await lend(request, seeded, "SGD", { spentAt: day });
      await lend(request, seeded, "SGD", { spentAt: day, fxRate: 30 });
      const merged = await balances(request, seeded.groupId);
      expect(merged.get(seeded.userId)).toBeCloseTo(150 + 100 * market[day] + 100 * 30, 2);

      // To 保留各幣別: SGD has no group rate, so the save adds today's market rate and both
      // records use it; the pin is paused.
      const toKept = await preview(request, seeded.groupId, { settlementMode: "per_currency" });
      expect(toKept.newRates).toEqual([{ base: "SGD", quote: "TWD", rate: market[today] }]);
      expect(toKept.unavailableRates).toEqual([]);
      expect(toKept.pins).toEqual({ before: 1, after: 0 });
      const mine = toKept.balances.find((b) => b.userId === seeded.userId)!;
      expect(mine.before).toBeCloseTo(merged.get(seeded.userId)!, 2);
      expect(mine.after).toBeCloseTo(150 + 200 * market[today], 2);

      const saved = await patchSettings(request, seeded.groupId, {
        settlementMode: "per_currency",
      });
      expect(saved.settlementMode).toBe("per_currency");
      expect(await groupRates(dbPool, seeded.groupId)).toEqual([
        { base: "SGD", quote: "TWD", rate: market[today] },
      ]);
      // The preview's numbers are the balances right after the save.
      expect(await balances(request, seeded.groupId)).toEqual(afterOf(toKept));

      // /balance lists each person's balance per original currency.
      const res = await request.get(`/api/groups/${seeded.groupId}/balance`);
      const body = (await res.json()) as {
        settlementMode: string;
        balances: { userId: number; byCurrency: { currency: string; amount: number }[] }[];
      };
      expect(body.settlementMode).toBe("per_currency");
      expect(body.balances.find((b) => b.userId === seeded.userId)?.byCurrency).toEqual([
        { currency: "TWD", amount: 150 },
        { currency: "SGD", amount: 200 },
      ]);

      // Back to 合併換算: the group rate stays (the unpinned record keeps using it) and the
      // pinned record is back on its own 30.
      const toMerged = await preview(request, seeded.groupId, { settlementMode: "merged" });
      expect(toMerged.newRates).toEqual([]);
      expect(toMerged.pins).toEqual({ before: 0, after: 1 });
      expect(toMerged.balances.find((b) => b.userId === seeded.userId)?.after).toBeCloseTo(
        150 + 100 * market[today] + 100 * 30,
        2,
      );
      await patchSettings(request, seeded.groupId, { settlementMode: "merged" });
      expect(await balances(request, seeded.groupId)).toEqual(afterOf(toMerged));
      expect(await groupRates(dbPool, seeded.groupId)).toHaveLength(1);

      // Both switches are in the feed; the rate added on the way is part of the first.
      expect(
        (await auditActions(dbPool, seeded.groupId)).filter((a) => a === "settlement_mode_changed"),
      ).toHaveLength(2);
    });
  });

  test("a typed rate is saved with the switch instead of the market rate", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    const { request } = authedPage;
    const day = "2018-06-01";
    await withMarketRates(dbPool, "SGD", { [day]: 20 }, async () => {
      await lend(request, seeded, "SGD", { spentAt: day });
      const draft = { settlementMode: "per_currency", rates: [{ base: "SGD", rate: 23.5 }] };

      const p = await preview(request, seeded.groupId, draft);
      expect(p.newRates).toEqual([]);
      await patchSettings(request, seeded.groupId, draft);

      expect(await groupRates(dbPool, seeded.groupId)).toEqual([
        { base: "SGD", quote: "TWD", rate: 23.5 },
      ]);
      expect(await balances(request, seeded.groupId)).toEqual(afterOf(p));
      expect((await balances(request, seeded.groupId)).get(seeded.userId)).toBeCloseTo(
        150 + 2350,
        2,
      );
    });
  });

  test("rates are refused with 合併換算, and nothing else in the request is saved", async ({
    authedPage,
    seeded,
  }) => {
    const url = `/api/groups/${seeded.groupId}/settings`;
    const res = await authedPage.request.patch(url, {
      data: {
        timezone: "Asia/Tokyo",
        settlementMode: "merged",
        rates: [{ base: "JPY", rate: 0.2 }],
      },
    });
    expect(res.status()).toBe(400);
    const after = (await (await authedPage.request.get(url)).json()) as { timezone: string };
    expect(after.timezone).toBe("Asia/Taipei");
  });

  test("a currency new to a 保留各幣別 group gets its rate once, at today's market rate", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    const { request } = authedPage;
    const today = todayIn(TZ);
    await withMarketRates(dbPool, "AUD", { [today]: 21 }, async (market) => {
      // No foreign record yet, so the switch itself adds nothing.
      await patchSettings(request, seeded.groupId, { settlementMode: "per_currency" });
      expect(await groupRates(dbPool, seeded.groupId)).toEqual([]);

      await lend(request, seeded, "AUD");
      await lend(request, seeded, "AUD");
      expect(await groupRates(dbPool, seeded.groupId)).toEqual([
        { base: "AUD", quote: "TWD", rate: market[today] },
      ]);
      expect(
        (await auditActions(dbPool, seeded.groupId)).filter((a) => a === "group_rate_created"),
      ).toHaveLength(1);
      expect((await balances(request, seeded.groupId)).get(seeded.userId)).toBeCloseTo(
        150 + 200 * market[today],
        2,
      );
    });
  });

  test("under 合併換算 a new currency creates no group rate", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    // No market rate needed: nothing converts here (the card's ≈ line is best effort), and
    // seeding today's AUD row would race the case above, which owns it.
    await lend(authedPage.request, seeded, "AUD");
    expect(await groupRates(dbPool, seeded.groupId)).toEqual([]);
  });

  test("a used currency's rate can't be deleted, and nothing is locked", async ({
    authedPage,
    seeded,
  }) => {
    const { request } = authedPage;
    const groupId = seeded.groupId;
    await patchSettings(request, groupId, { settlementMode: "per_currency" });

    const put = (base: string, rate: number, lockExisting = false) =>
      request.put(`/api/groups/${groupId}/rates`, {
        data: { base, quote: "TWD", rate, lockExisting },
      });
    // Set first, so the record below needs no market rate.
    expect((await put("GBP", 40)).ok()).toBe(true);
    expect((await put("KRW", 0.024)).ok()).toBe(true);
    await lend(request, seeded, "GBP");

    const rates = await request.get(`/api/groups/${groupId}/rates`);
    const body = (await rates.json()) as {
      settlementMode: string;
      recordCounts: Record<string, number>;
      rates: { base: string; recordCount: number }[];
    };
    expect(body.settlementMode).toBe("per_currency");
    expect(body.recordCounts).toMatchObject({ GBP: 1, TWD: 1 });
    expect(body.rates.map((r) => [r.base, r.recordCount])).toEqual([
      ["GBP", 1],
      ["KRW", 0],
    ]);

    const del = (base: string, lock = false) =>
      request.delete(`/api/groups/${groupId}/rates?base=${base}&quote=TWD${lock ? "&lock=1" : ""}`);
    expect((await del("GBP")).status()).toBe(409);
    expect((await put("GBP", 41, true)).status()).toBe(400);
    expect((await del("KRW", true)).status()).toBe(400);
    // Changing it is fine, and an unused currency's rate still goes.
    expect((await put("GBP", 41)).ok()).toBe(true);
    expect((await del("KRW")).ok()).toBe(true);
  });
});
