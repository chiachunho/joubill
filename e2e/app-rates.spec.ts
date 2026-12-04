import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";
import type { APIRequestContext, Page } from "@playwright/test";
import type { Pool } from "@neondatabase/serverless";

import * as schema from "../src/db/schema";
import { expect, test, type Seeded } from "./fixtures";
import { addExpense } from "./helpers";

// Issues #195 / #196: 貨幣與匯率 is saved by one 儲存, a custom rate is edited in its own line,
// and a change that would re-convert old records lists them with a checkbox each, unticked =
// those records keep the rate they had (a lock), ticked = they take the new one.
//
// Every case starts from a saved group rate, so a lock freezes records at that rate and never
// needs a market rate from the network.

async function putRate(request: APIRequestContext, groupId: number, base: string, rate: number) {
  const res = await request.put(`/api/groups/${groupId}/rates`, {
    data: { base, quote: "TWD", rate, lockExisting: false },
  });
  expect(res.ok(), await res.text()).toBe(true);
}

/** A 1,000-unit expense in `currency`, split between the two seeded members. */
function addForeign(request: APIRequestContext, seeded: Seeded, currency: string) {
  return addExpense(request, seeded.groupId, {
    amount: 1000,
    currency,
    shareType: "equal",
    payers: [{ payerId: seeded.userId, amount: 1000 }],
    splits: [
      { debtorId: seeded.userId, amount: 500 },
      { debtorId: seeded.partnerId, amount: 500 },
    ],
  });
}

async function pinOf(dbPool: Pool, expenseId: number): Promise<number | null> {
  const [row] = await drizzle(dbPool, { schema })
    .select({ fxRate: schema.expenses.fxRate })
    .from(schema.expenses)
    .where(eq(schema.expenses.id, expenseId));
  return row.fxRate === null ? null : Number(row.fxRate);
}

async function rateOf(dbPool: Pool, groupId: number, base: string): Promise<number | null> {
  const [row] = await drizzle(dbPool, { schema })
    .select({ rate: schema.groupExchangeRates.rate })
    .from(schema.groupExchangeRates)
    .where(
      and(eq(schema.groupExchangeRates.groupId, groupId), eq(schema.groupExchangeRates.base, base)),
    );
  return row ? Number(row.rate) : null;
}

function rateField(page: Page, base: string) {
  return page.getByRole("textbox", { name: `1 ${base} 換多少 TWD` });
}

async function save(page: Page) {
  const button = page.getByRole("button", { name: "儲存" });
  await expect(button).toBeEnabled();
  await button.click();
  // Saved and read back: nothing left to save. (Callers poll the rows, since the button is
  // also disabled while the requests are in flight.)
  await expect(button).toBeDisabled();
}

test.describe("Custom rates, edited in the list", () => {
  test("a rate no record uses is saved without asking about old records", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    await putRate(authedPage.request, seeded.groupId, "KRW", 0.02);
    await authedPage.goto(`/app/groups/${seeded.groupId}/settings/rates`);

    await rateField(authedPage, "KRW").fill("0.025");
    await expect(authedPage.getByRole("button", { name: "儲存" })).toBeEnabled();
    await expect(authedPage.getByText("這些改動會碰到舊紀錄")).toHaveCount(0);
    await save(authedPage);

    await expect.poll(() => rateOf(dbPool, seeded.groupId, "KRW")).toBe(0.025);
  });

  for (const ticked of [false, true]) {
    test(`a changed rate ${ticked ? "re-converts" : "leaves"} old records when the box is ${
      ticked ? "ticked" : "left unticked"
    }`, async ({ authedPage, seeded, dbPool }) => {
      await putRate(authedPage.request, seeded.groupId, "JPY", 0.2);
      const expenseId = await addForeign(authedPage.request, seeded, "JPY");
      await authedPage.goto(`/app/groups/${seeded.groupId}/settings/rates`);

      await rateField(authedPage, "JPY").fill("0.22");
      await expect(authedPage.getByText("這些改動會碰到舊紀錄")).toBeVisible();
      const box = authedPage.getByRole("checkbox", { name: "JPY 的 1 筆也改用 0.22" });
      await expect(box).not.toBeChecked();
      if (ticked) await box.click();
      await save(authedPage);

      await expect.poll(() => rateOf(dbPool, seeded.groupId, "JPY")).toBe(0.22);
      await expect.poll(() => pinOf(dbPool, expenseId)).toBe(ticked ? null : 0.2);
    });
  }

  test("two currencies, one ticked and one not, are each saved their own way", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    await putRate(authedPage.request, seeded.groupId, "JPY", 0.2);
    await putRate(authedPage.request, seeded.groupId, "KRW", 0.02);
    const jpy = await addForeign(authedPage.request, seeded, "JPY");
    const krw = await addForeign(authedPage.request, seeded, "KRW");
    await authedPage.goto(`/app/groups/${seeded.groupId}/settings/rates`);

    await rateField(authedPage, "JPY").fill("0.22");
    await rateField(authedPage, "KRW").fill("0.025");
    await authedPage.getByRole("checkbox", { name: "KRW 的 1 筆也改用 0.025" }).click();
    await expect(
      authedPage.getByRole("checkbox", { name: "JPY 的 1 筆也改用 0.22" }),
    ).not.toBeChecked();
    await save(authedPage);

    await expect.poll(() => rateOf(dbPool, seeded.groupId, "KRW")).toBe(0.025);
    await expect.poll(() => pinOf(dbPool, jpy)).toBe(0.2);
    expect(await pinOf(dbPool, krw)).toBeNull();
  });

  test("a deleted rate is struck through until saved, and 復原 undoes it", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    await putRate(authedPage.request, seeded.groupId, "JPY", 0.2);
    await authedPage.goto(`/app/groups/${seeded.groupId}/settings/rates`);

    await authedPage.getByRole("button", { name: "刪除 JPY 自訂匯率" }).click();
    await expect(rateField(authedPage, "JPY")).toBeDisabled();
    await expect(rateField(authedPage, "JPY")).toHaveValue("0.2");
    await authedPage.getByRole("button", { name: "復原 JPY 自訂匯率" }).click();

    await expect(rateField(authedPage, "JPY")).toBeEnabled();
    await expect(rateField(authedPage, "JPY")).toHaveValue("0.2");
    await expect(authedPage.getByRole("button", { name: "儲存" })).toBeDisabled();
    await expect.poll(() => rateOf(dbPool, seeded.groupId, "JPY")).toBe(0.2);
  });

  for (const ticked of [false, true]) {
    test(`deleting a rate ${ticked ? "moves" : "keeps"} old records ${
      ticked ? "to market rates when ticked" : "at the rate when left unticked"
    }`, async ({ authedPage, seeded, dbPool }) => {
      await putRate(authedPage.request, seeded.groupId, "JPY", 0.2);
      const expenseId = await addForeign(authedPage.request, seeded, "JPY");
      await authedPage.goto(`/app/groups/${seeded.groupId}/settings/rates`);

      await authedPage.getByRole("button", { name: "刪除 JPY 自訂匯率" }).click();
      const box = authedPage.getByRole("checkbox", { name: "JPY 的 1 筆也改回市場匯率" });
      await expect(box).not.toBeChecked();
      if (ticked) await box.click();
      await save(authedPage);

      await expect.poll(() => rateOf(dbPool, seeded.groupId, "JPY")).toBeNull();
      await expect.poll(() => pinOf(dbPool, expenseId)).toBe(ticked ? null : 0.2);
    });
  }
});

test.describe("貨幣與匯率, saved at once", () => {
  test("a new settlement currency and time zone go out with one 儲存, and the old rates go", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    const db = drizzle(dbPool, { schema });
    await putRate(authedPage.request, seeded.groupId, "JPY", 0.2);
    await authedPage.goto(`/app/groups/${seeded.groupId}/settings/rates`);
    await expect(rateField(authedPage, "JPY")).toHaveValue("0.2");

    await authedPage.getByRole("combobox", { name: "結算貨幣" }).click();
    await authedPage.getByRole("option", { name: "USD", exact: true }).click();
    await expect(authedPage.getByText(/儲存後整本帳改換算成 USD/)).toBeVisible();
    await expect(authedPage.getByText("自訂匯率（換成 USD）")).toBeVisible();
    await expect(rateField(authedPage, "JPY")).toHaveCount(0);

    await authedPage.getByRole("combobox", { name: "時區" }).click();
    await authedPage.getByRole("option", { name: "Asia/Tokyo (UTC+9)" }).click();
    // Nothing is written before 儲存, and no dialog asks.
    await expect(authedPage.getByRole("dialog")).toHaveCount(0);
    const [before] = await db
      .select()
      .from(schema.groups)
      .where(eq(schema.groups.id, seeded.groupId));
    expect([before.settlementCurrency, before.timezone]).toEqual(["TWD", "Asia/Taipei"]);

    await save(authedPage);

    await expect
      .poll(async () => {
        const [after] = await db
          .select()
          .from(schema.groups)
          .where(eq(schema.groups.id, seeded.groupId));
        return [after.settlementCurrency, after.timezone];
      })
      .toEqual(["USD", "Asia/Tokyo"]);
    await expect.poll(() => rateOf(dbPool, seeded.groupId, "JPY")).toBeNull();
  });

  test("a retry after a failed rate still applies to every record under the new currency", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    const expenseId = await addForeign(authedPage.request, seeded, "JPY");
    await authedPage.goto(`/app/groups/${seeded.groupId}/settings/rates`);

    await authedPage.getByRole("combobox", { name: "結算貨幣" }).click();
    await authedPage.getByRole("option", { name: "USD", exact: true }).click();
    await authedPage.getByRole("button", { name: "新增幣別" }).click();
    await authedPage.getByRole("combobox", { name: "幣別" }).click();
    await authedPage.getByRole("option", { name: "JPY", exact: true }).click();
    await authedPage.getByRole("textbox", { name: "1 JPY 換多少 USD" }).fill("0.0067");

    // The currency goes through; the rate's first PUT fails.
    let failed = false;
    await authedPage.route(`**/api/groups/${seeded.groupId}/rates`, async (route) => {
      if (route.request().method() === "PUT" && !failed) {
        failed = true;
        return route.fulfill({ status: 500, json: { error: "E2E: failed once" } });
      }
      return route.fallback();
    });
    await authedPage.getByRole("button", { name: "儲存" }).click();
    await expect(authedPage.getByText("E2E: failed once")).toBeVisible();

    // The retry belongs to the currency switch: no old-records box, nothing locked.
    await expect(authedPage.getByText("這些改動會碰到舊紀錄")).toHaveCount(0);
    await save(authedPage);
    await expect.poll(() => rateOf(dbPool, seeded.groupId, "JPY")).toBe(0.0067);
    expect(await pinOf(dbPool, expenseId)).toBeNull();
  });

  test("picking the saved currency again brings its rates back, and leaving drops the draft", async ({
    authedPage,
    seeded,
  }) => {
    await putRate(authedPage.request, seeded.groupId, "JPY", 0.2);
    await authedPage.goto(`/app/groups/${seeded.groupId}/settings/rates`);

    await authedPage.getByRole("combobox", { name: "結算貨幣" }).click();
    await authedPage.getByRole("option", { name: "USD", exact: true }).click();
    await expect(rateField(authedPage, "JPY")).toHaveCount(0);
    await authedPage.getByRole("combobox", { name: "結算貨幣" }).click();
    await authedPage.getByRole("option", { name: "TWD", exact: true }).click();
    await expect(rateField(authedPage, "JPY")).toHaveValue("0.2");
    await expect(authedPage.getByRole("button", { name: "儲存" })).toBeDisabled();

    await rateField(authedPage, "JPY").fill("0.3");
    await authedPage.goto(`/app/groups/${seeded.groupId}/settings`);
    await authedPage.goto(`/app/groups/${seeded.groupId}/settings/rates`);
    await expect(rateField(authedPage, "JPY")).toHaveValue("0.2");
  });
});

// Issue #201: 預設貨幣 became 結算貨幣, and `defaultCurrency` became `settlementCurrency`. A page
// left open across the deploy still sends the old name, and older MCP clients read it, so the
// settings route takes either and answers with both until the alias is removed.
test.describe("結算貨幣 under its old field name", () => {
  test("PATCH settings with defaultCurrency still saves, and both names come back", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    const db = drizzle(dbPool, { schema });
    const res = await authedPage.request.patch(`/api/groups/${seeded.groupId}/settings`, {
      data: { defaultCurrency: "USD" },
    });
    expect(res.ok(), await res.text()).toBe(true);
    expect(await res.json()).toMatchObject({ settlementCurrency: "USD", defaultCurrency: "USD" });

    const get = await authedPage.request.get(`/api/groups/${seeded.groupId}/settings`);
    expect(await get.json()).toMatchObject({ settlementCurrency: "USD", defaultCurrency: "USD" });

    // The migration's trigger keeps the old column (read by the previous release) in step.
    const [row] = await db.select().from(schema.groups).where(eq(schema.groups.id, seeded.groupId));
    expect([row.settlementCurrency, row.defaultCurrencyLegacy]).toEqual(["USD", "USD"]);
  });

  test("the new name wins when a body sends both", async ({ authedPage, seeded }) => {
    const res = await authedPage.request.patch(`/api/groups/${seeded.groupId}/settings`, {
      data: { settlementCurrency: "JPY", defaultCurrency: "USD" },
    });
    expect(res.ok(), await res.text()).toBe(true);
    expect(await res.json()).toMatchObject({ settlementCurrency: "JPY", defaultCurrency: "JPY" });
  });
});
