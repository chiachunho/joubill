import type { Pool } from "@neondatabase/serverless";
import type { APIRequestContext } from "@playwright/test";

import { todayIn } from "../src/lib/day";
import { formatMoney } from "../src/lib/money";
import { fmtRate } from "../src/lib/rate-draft";
import { expect, type Seeded, test } from "./fixtures";
import { addExpense, auditActions, balances, editExpense } from "./helpers";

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
  test("switching back and forth moves balances, pausing and restoring a record's own rate, and clears rates not kept", async ({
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

      // Back to 合併換算 with no rate kept (issue #208): the group rate goes, the unpinned record
      // returns to its own day's market rate and the pinned one to its own 30.
      const toMerged = await preview(request, seeded.groupId, { settlementMode: "merged" });
      expect(toMerged.newRates).toEqual([]);
      expect(toMerged.pins).toEqual({ before: 0, after: 1 });
      expect(toMerged.balances.find((b) => b.userId === seeded.userId)?.after).toBeCloseTo(
        150 + 100 * market[day] + 100 * 30,
        2,
      );
      await patchSettings(request, seeded.groupId, { settlementMode: "merged" });
      expect(await balances(request, seeded.groupId)).toEqual(afterOf(toMerged));
      expect(await groupRates(dbPool, seeded.groupId)).toEqual([]);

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

  test("switching back keeps only the rates sent with it, and previews the balance it leaves", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    const { request } = authedPage;
    const day = "2018-07-02";
    await withMarketRates(dbPool, "SGD", { [day]: 20 }, async () => {
      await lend(request, seeded, "SGD", { spentAt: day });
      await patchSettings(request, seeded.groupId, {
        settlementMode: "per_currency",
        rates: [{ base: "SGD", rate: 23.5 }],
      });

      // The page sends the rows left unstruck as `rates`; a kept rate converts every record.
      const kept = { settlementMode: "merged", rates: [{ base: "SGD", rate: 24 }] };
      const p = await preview(request, seeded.groupId, kept);
      expect(p.balances.find((b) => b.userId === seeded.userId)?.after).toBeCloseTo(150 + 2400, 2);
      await patchSettings(request, seeded.groupId, kept);
      expect(await groupRates(dbPool, seeded.groupId)).toEqual([
        { base: "SGD", quote: "TWD", rate: 24 },
      ]);
      expect(await balances(request, seeded.groupId)).toEqual(afterOf(p));
    });
  });

  test("a rate change alone previews the balance the save leaves", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    const { request } = authedPage;
    const day = "2018-08-01";
    await withMarketRates(dbPool, "SGD", { [day]: 20 }, async () => {
      await lend(request, seeded, "SGD", { spentAt: day });
      const put = (rate: number) =>
        request.put(`/api/groups/${seeded.groupId}/rates`, {
          data: { base: "SGD", quote: "TWD", rate, lockExisting: false },
        });
      expect((await put(25)).ok()).toBe(true);

      // No 結算方式 or 結算貨幣 change: only the list's own PUT, applied to every old record.
      const p = await preview(request, seeded.groupId, {
        rateEdits: { put: [{ base: "SGD", rate: 30 }], remove: [] },
      });
      expect(p.newRates).toEqual([]);
      expect(p.balances.find((b) => b.userId === seeded.userId)?.after).toBeCloseTo(
        150 + 100 * 30,
        2,
      );
      expect((await put(30)).ok()).toBe(true);
      expect(await balances(request, seeded.groupId)).toEqual(afterOf(p));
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

// Issue #201, the decisions PR 3 made on the backend: under 保留各幣別 a typed rate is not
// stored (new records) and does not replace a paused one (edits), and a 結算貨幣 change is logged.
test.describe("結算方式: rates sent by old clients, and the 結算貨幣 event", () => {
  async function pin(dbPool: Pool, expenseId: number) {
    const { rows } = await dbPool.query("SELECT fx_rate, fx_quote FROM expenses WHERE id = $1", [
      expenseId,
    ]);
    const r = rows[0] as { fx_rate: string | null; fx_quote: string | null };
    return { fxRate: r.fx_rate === null ? null : Number(r.fx_rate), fxQuote: r.fx_quote };
  }

  test("a typed rate is ignored, not refused, and a paused one survives an edit", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    const { request } = authedPage;
    const groupId = seeded.groupId;
    // Pinned while still on 合併換算, then switched: the pin is paused.
    const pinned = await lend(request, seeded, "GBP", { fxRate: 30 });
    const put = await request.put(`/api/groups/${groupId}/rates`, {
      data: { base: "GBP", quote: "TWD", rate: 40, lockExisting: false },
    });
    expect(put.ok(), await put.text()).toBe(true);
    await patchSettings(request, groupId, { settlementMode: "per_currency" });

    // A new record with a rate (a page left open from before the switch) saves, without a pin.
    const fresh = await lend(request, seeded, "GBP", { fxRate: 33 });
    expect(await pin(dbPool, fresh)).toEqual({ fxRate: null, fxQuote: null });

    // An edit sending another rate keeps the paused pin as it was.
    const edit = await editExpense(request, groupId, pinned, {
      amount: 100,
      currency: "GBP",
      fxRate: 35,
      shareType: "exact",
      payers: [{ payerId: seeded.userId, amount: 100 }],
      splits: [{ debtorId: seeded.partnerId, amount: 100 }],
    });
    expect(edit.ok(), await edit.text()).toBe(true);
    expect(await pin(dbPool, pinned)).toEqual({ fxRate: 30, fxQuote: "TWD" });

    // Both records convert at the group's 40; back on 合併換算 (keeping the 40) the pin applies
    // again.
    expect((await balances(request, groupId)).get(seeded.userId)).toBeCloseTo(150 + 8000, 2);
    await patchSettings(request, groupId, {
      settlementMode: "merged",
      rates: [{ base: "GBP", rate: 40 }],
    });
    expect((await balances(request, groupId)).get(seeded.userId)).toBeCloseTo(150 + 3000 + 4000, 2);
  });

  /** A group rate of 40 for EUR, one record following it and one with its own 30, on 保留各幣別. */
  async function pausedGroup(request: APIRequestContext, seeded: Seeded) {
    const put = await request.put(`/api/groups/${seeded.groupId}/rates`, {
      data: { base: "EUR", quote: "TWD", rate: 40 },
    });
    expect(put.ok(), await put.text()).toBe(true);
    const plain = await lend(request, seeded, "EUR");
    const own = await lend(request, seeded, "EUR", { fxRate: 30 });
    await patchSettings(request, seeded.groupId, { settlementMode: "per_currency" });
    // Both at the group's 40 (the 30 is paused); the seeded records leave the user +150.
    expect((await balances(request, seeded.groupId)).get(seeded.userId)).toBeCloseTo(8150, 2);
    return { plain, own };
  }

  test("a switch back deleting the rate can keep every old record at it (issue #208)", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    const { request } = authedPage;
    const groupId = seeded.groupId;
    const { plain, own } = await pausedGroup(request, seeded);

    const body = {
      settlementMode: "merged",
      oldRecords: [{ base: "EUR", followers: "keep", pinned: "keep" }],
    };
    // Nothing moves, and the preview says so.
    expect(afterOf(await preview(request, groupId, body)).get(seeded.userId)).toBeCloseTo(8150, 2);
    await patchSettings(request, groupId, body);

    expect(await groupRates(dbPool, groupId)).toEqual([]);
    expect(await pin(dbPool, plain)).toEqual({ fxRate: 40, fxQuote: "TWD" });
    // The record's own 30 is replaced by the 40 it used, and logged so it can be looked up.
    expect(await pin(dbPool, own)).toEqual({ fxRate: 40, fxQuote: "TWD" });
    expect((await balances(request, groupId)).get(seeded.userId)).toBeCloseTo(8150, 2);

    const { rows: locks } = await dbPool.query(
      `SELECT after FROM record_audit_log WHERE group_id = $1 AND action = 'rate_locked'`,
      [groupId],
    );
    expect(locks).toHaveLength(1);
    expect(locks[0].after).toMatchObject({ kind: "rateLock", base: "EUR", quote: "TWD", rate: 40 });
    // The record whose own rate was replaced is listed only as cleared, below.
    expect(locks[0].after.expenseIds).toEqual([plain]);
    const { rows: cleared } = await dbPool.query(
      `SELECT after FROM record_audit_log WHERE group_id = $1 AND action = 'rate_pins_cleared'`,
      [groupId],
    );
    expect(cleared).toHaveLength(1);
    expect(cleared[0].after).toMatchObject({
      kind: "ratePinsCleared",
      cause: "settlement_mode_changed",
      base: "EUR",
      rate: 40,
      expenseIds: [own],
      cleared: [{ id: own, currency: "EUR", rate: 30, quote: "TWD" }],
    });
  });

  for (const restore of [false, true]) {
    test(`a switch back keeping the rate ${
      restore ? "brings a paused own rate back" : "can leave a paused own rate out"
    }`, async ({ authedPage, seeded, dbPool }) => {
      const { request } = authedPage;
      const groupId = seeded.groupId;
      const { plain, own } = await pausedGroup(request, seeded);

      const body = {
        settlementMode: "merged",
        rates: [{ base: "EUR", rate: 40 }],
        oldRecords: [{ base: "EUR", followers: "change", pinned: restore ? "change" : "keep" }],
      };
      const expected = restore ? 150 + 4000 + 3000 : 8150;
      expect(afterOf(await preview(request, groupId, body)).get(seeded.userId)).toBeCloseTo(
        expected,
        2,
      );
      await patchSettings(request, groupId, body);

      expect(await groupRates(dbPool, groupId)).toEqual([{ base: "EUR", quote: "TWD", rate: 40 }]);
      expect(await pin(dbPool, plain)).toEqual({ fxRate: null, fxQuote: null });
      expect(await pin(dbPool, own)).toEqual(
        restore ? { fxRate: 30, fxQuote: "TWD" } : { fxRate: null, fxQuote: null },
      );
      expect((await balances(request, groupId)).get(seeded.userId)).toBeCloseTo(expected, 2);
      expect((await auditActions(dbPool, groupId)).includes("rate_locked")).toBe(false);
    });
  }

  test("oldRecords are refused with a switch to 保留各幣別", async ({ authedPage, seeded }) => {
    const res = await authedPage.request.patch(`/api/groups/${seeded.groupId}/settings`, {
      data: {
        settlementMode: "per_currency",
        oldRecords: [{ base: "EUR", followers: "keep", pinned: "keep" }],
      },
    });
    expect(res.status()).toBe(400);
  });

  test("changing the settlement currency is logged once, and not when it stays", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    const { request } = authedPage;
    const events = async () =>
      (await auditActions(dbPool, seeded.groupId)).filter(
        (a) => a === "settlement_currency_changed",
      );
    // A record with its own rate: the change clears it (issue #208), logged once for the group.
    const pinned = await lend(request, seeded, "GBP", { fxRate: 30 });
    await patchSettings(request, seeded.groupId, { settlementCurrency: "TWD" });
    expect(await events()).toHaveLength(0);
    expect(await pin(dbPool, pinned)).toEqual({ fxRate: 30, fxQuote: "TWD" });
    await patchSettings(request, seeded.groupId, { settlementCurrency: "USD" });
    expect(await events()).toHaveLength(1);
    expect(await pin(dbPool, pinned)).toEqual({ fxRate: null, fxQuote: null });
    const { rows: cleared } = await dbPool.query(
      `SELECT after FROM record_audit_log WHERE group_id = $1 AND action = 'rate_pins_cleared'`,
      [seeded.groupId],
    );
    expect(cleared).toHaveLength(1);
    expect(cleared[0].after).toMatchObject({
      kind: "ratePinsCleared",
      cause: "settlement_currency_changed",
      expenseIds: [pinned],
      cleared: [{ id: pinned, currency: "GBP", rate: 30, quote: "TWD" }],
    });
    const { rows } = await dbPool.query(
      `SELECT after FROM record_audit_log
        WHERE group_id = $1 AND action = 'settlement_currency_changed'`,
      [seeded.groupId],
    );
    expect(rows[0].after).toMatchObject({
      kind: "settlementCurrencyChanged",
      from: "TWD",
      to: "USD",
    });
  });
});

test.describe("結算方式 in the App", () => {
  test("switching to 保留各幣別 previews the balances, saves, and lists each balance's make-up", async ({
    authedPage: page,
    seeded,
    dbPool,
  }) => {
    const day = "2018-07-01";
    const today = todayIn(TZ);
    await withMarketRates(dbPool, "HKD", { [day]: 4, [today]: 4.25 }, async (market) => {
      await lend(page.request, seeded, "HKD", { spentAt: day });
      await page.goto(`/app/groups/${seeded.groupId}/settings/rates`);

      const kept = page.getByRole("radio", { name: /保留各幣別/ });
      await expect(page.getByRole("radio", { name: /合併換算/ })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect(page.getByText(/儲存後，餘額會這樣變/)).toHaveCount(0);
      await kept.click();

      // The preview: the user goes from 150 + 100 × the day's rate to 150 + 100 × today's.
      await expect(page.getByText("儲存後，餘額會這樣變（TWD）")).toBeVisible();
      await expect(
        page.getByText(formatMoney(150 + 100 * market[day], "TWD", { signed: true }), {
          exact: true,
        }),
      ).toBeVisible();
      // HKD is in use with no rate: a row is added, empty, today's market rate as placeholder.
      const field = page.getByRole("textbox", { name: "1 HKD 換多少 TWD" });
      await expect(field).toHaveValue("");
      await expect(field).toHaveAttribute("placeholder", fmtRate(market[today]));

      const save = page.getByRole("button", { name: "儲存" });
      await expect(save).toBeEnabled();
      await save.click();
      // Saved: straight to the group page, which lists each balance's make-up.
      await expect(page).toHaveURL(new RegExp(`/app/groups/${seeded.groupId}$`));
      await expect(page.getByText("NT$150 + HK$100", { exact: true })).toBeVisible();
      await expect
        .poll(async () => (await groupRates(dbPool, seeded.groupId)).map((r) => r.base))
        .toEqual(["HKD"]);

      // A rate with records can't be deleted: its count stands where 刪除 was.
      await page.goto(`/app/groups/${seeded.groupId}/settings/rates`);
      await expect(page.getByText("1 筆", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "刪除 HKD 自訂匯率" })).toHaveCount(0);
    });
  });

  test("switching back to 合併換算 keeps the rates and asks about the paused own rates", async ({
    authedPage: page,
    seeded,
    dbPool,
  }) => {
    const { request } = page;
    const put = await request.put(`/api/groups/${seeded.groupId}/rates`, {
      data: { base: "EUR", quote: "TWD", rate: 40 },
    });
    expect(put.ok(), await put.text()).toBe(true);
    await lend(request, seeded, "EUR");
    const own = await lend(request, seeded, "EUR", { fxRate: 30 });
    await patchSettings(request, seeded.groupId, { settlementMode: "per_currency" });

    await page.goto(`/app/groups/${seeded.groupId}/settings/rates`);
    await page.getByRole("radio", { name: /合併換算/ }).click();
    // The rate stays listed, not struck (issue #208).
    await expect(page.getByRole("textbox", { name: "1 EUR 換多少 TWD" })).toBeEnabled();
    const chf = page.getByRole("group", { name: "EUR 40 留著", exact: true });
    const paused = chf.getByRole("group", { name: /^自己填過匯率的（保留各幣別時暫停）/ });
    await expect(paused.getByRole("radio", { name: /^繼續用 40/ })).toBeChecked();
    await paused.getByRole("radio", { name: /^恢復紀錄上的匯率/ }).check();

    const save = page.getByRole("button", { name: "儲存" });
    await expect(save).toBeEnabled();
    await save.click();
    await expect(page).toHaveURL(new RegExp(`/app/groups/${seeded.groupId}$`));
    const { rows } = await dbPool.query("SELECT fx_rate FROM expenses WHERE id = $1", [own]);
    expect(Number(rows[0].fx_rate)).toBe(30);
    expect(await groupRates(dbPool, seeded.groupId)).toEqual([
      { base: "EUR", quote: "TWD", rate: 40 },
    ]);
  });

  test("the record forms have no rate field under 保留各幣別", async ({
    authedPage: page,
    seeded,
  }) => {
    const { request } = page;
    const put = await request.put(`/api/groups/${seeded.groupId}/rates`, {
      data: { base: "GBP", quote: "TWD", rate: 40, lockExisting: false },
    });
    expect(put.ok(), await put.text()).toBe(true);
    const id = await lend(request, seeded, "GBP");
    await patchSettings(request, seeded.groupId, { settlementMode: "per_currency" });

    await page.goto(`/app/groups/${seeded.groupId}/expenses/${id}/edit`);
    // The partner's line under the exact split reads the same, so take the first.
    await expect(page.getByText("≈ NT$4,000", { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/匯率（1 GBP/)).toHaveCount(0);
    await page.getByRole("link", { name: "修改匯率" }).click();
    await expect(page).toHaveURL(new RegExp(`/app/groups/${seeded.groupId}/settings/rates$`));
  });

  test("a group can be created on 保留各幣別", async ({ authedPage: page, dbPool }) => {
    const title = `E2E mode group ${Date.now()}`;
    try {
      await page.goto("/app/groups/new");
      await page.getByPlaceholder("例如：東京旅行").fill(title);
      const merged = page.getByRole("radio", { name: /合併換算/ });
      await expect(merged).toHaveAttribute("aria-checked", "true");
      await page.getByRole("radio", { name: /保留各幣別/ }).click();
      await page.getByRole("button", { name: "建立群組" }).click();
      await expect(page).toHaveURL(/\/app\/groups\/\d+$/);
      const { rows } = await dbPool.query("SELECT settlement_mode FROM groups WHERE title = $1", [
        title,
      ]);
      expect(rows[0].settlement_mode).toBe("per_currency");
    } finally {
      // Records first, as `e2e/fixtures.ts` does (`src/lib/group-delete.ts` needs the app's env).
      await dbPool.query(
        "DELETE FROM expenses WHERE group_id IN (SELECT id FROM groups WHERE title = $1)",
        [title],
      );
      await dbPool.query("DELETE FROM groups WHERE title = $1", [title]);
    }
  });
});
