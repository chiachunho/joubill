import type { APIRequestContext } from "@playwright/test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import * as schema from "../src/db/schema";
import { expect, test } from "./fixtures";
import { addExpense, addSettlement, auditActions, balances, editExpense } from "./helpers";

/**
 * 封存 (issue #210): records that net to zero move out of the current ledger into an archive,
 * frozen at the rates of the day. These pin what fails silently: a selection that doesn't
 * balance being archived anyway, an archived record still counting or still editable, the
 * frozen rate moving with the group's settings, and a merge losing records.
 */

type Archive = { id: number; name: string; recordCount: number; expenseTotal: number };

async function archive(request: APIRequestContext, groupId: number, recordIds: number[]) {
  return request.post(`/api/groups/${groupId}/archives`, { data: { recordIds } });
}

async function archived(request: APIRequestContext, groupId: number, recordIds: number[]) {
  const res = await archive(request, groupId, recordIds);
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { id: number }).id;
}

async function listIds(request: APIRequestContext, groupId: number, archiveId?: number) {
  const q = archiveId ? `?archive=${archiveId}` : "";
  const res = await request.get(`/api/groups/${groupId}/expenses${q}`);
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { expenses: { id: number }[] }).expenses.map((e) => e.id).sort();
}

async function getArchive(request: APIRequestContext, groupId: number, archiveId: number) {
  const res = await request.get(`/api/groups/${groupId}/archives/${archiveId}`);
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as Archive;
}

test.describe("Archives", () => {
  test("only a selection that nets to zero is archived, and it leaves the current ledger", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    const { request } = authedPage;
    const g = seeded.groupId;

    // The seeded expense alone leaves the partner owing 150.
    expect((await archive(request, g, [seeded.expenseId])).status()).toBe(409);

    const settlementId = await addSettlement(request, g, seeded.partnerId, seeded.userId, 150);
    const id = await archived(request, g, [seeded.expenseId, settlementId]);

    expect(await balances(request, g)).toEqual(new Map());
    expect(await listIds(request, g)).toEqual([]);
    expect(await listIds(request, g, id)).toEqual([seeded.expenseId, settlementId].sort());
    expect(await getArchive(request, g, id)).toMatchObject({ recordCount: 2, expenseTotal: 300 });

    const candidates = await request.get(`/api/groups/${g}/archives/candidates`);
    expect(((await candidates.json()) as { records: unknown[] }).records).toEqual([]);

    expect(await auditActions(dbPool, g)).toContain("ledger_archived");
  });

  test("an archived record refuses every edit", async ({ authedPage, seeded }) => {
    const { request } = authedPage;
    const g = seeded.groupId;
    const settlementId = await addSettlement(request, g, seeded.partnerId, seeded.userId, 150);
    await archived(request, g, [seeded.expenseId, settlementId]);

    const edit = await editExpense(request, g, seeded.expenseId, {
      amount: 500,
      shareType: "equal",
      payers: [{ payerId: seeded.userId, amount: 500 }],
      splits: [
        { debtorId: seeded.userId, amount: 250 },
        { debtorId: seeded.partnerId, amount: 250 },
      ],
    });
    expect(edit.status()).toBe(409);
    expect((await request.delete(`/api/groups/${g}/expenses/${seeded.expenseId}`)).status()).toBe(
      409,
    );
    expect((await request.delete(`/api/groups/${g}/settlements/${settlementId}`)).status()).toBe(
      409,
    );
    const refund = await request.post(`/api/groups/${g}/expenses/${seeded.expenseId}/refunds`, {
      data: { amount: 10, currency: "TWD", receivedBy: seeded.userId },
    });
    expect(refund.status()).toBe(409);

    // The detail still opens, and says where the record went.
    const detail = await request.get(`/api/groups/${g}/expenses/${seeded.expenseId}`);
    expect(detail.ok()).toBe(true);
    expect(((await detail.json()) as { archive: { id: number } | null }).archive).not.toBeNull();
  });

  test("a refund is archived with its expense or not at all", async ({ authedPage, seeded }) => {
    const { request } = authedPage;
    const g = seeded.groupId;
    const res = await request.post(`/api/groups/${g}/expenses/${seeded.expenseId}/refunds`, {
      data: { amount: 100, currency: "TWD", receivedBy: seeded.userId },
    });
    expect(res.status(), await res.text()).toBe(201);
    const { id: refundId } = (await res.json()) as { id: number };
    // 300 − 100 split two ways: the partner owes 100.
    const settlementId = await addSettlement(request, g, seeded.partnerId, seeded.userId, 100);

    expect((await archive(request, g, [seeded.expenseId, settlementId])).status()).toBe(409);
    const id = await archived(request, g, [seeded.expenseId, refundId, settlementId]);
    expect(await listIds(request, g, id)).toEqual(
      [seeded.expenseId, refundId, settlementId].sort(),
    );
  });

  test("an archive keeps the rate of the day it was archived", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    const { request } = authedPage;
    const g = seeded.groupId;
    // 1,000 JPY at a typed 0.2: the partner owes 100 more, 250 in all.
    const jpy = await addExpense(request, g, {
      amount: 1000,
      currency: "JPY",
      fxRate: 0.2,
      shareType: "equal",
      payers: [{ payerId: seeded.userId, amount: 1000 }],
      splits: [
        { debtorId: seeded.userId, amount: 500 },
        { debtorId: seeded.partnerId, amount: 500 },
      ],
    });
    const settlementId = await addSettlement(request, g, seeded.partnerId, seeded.userId, 250);
    const id = await archived(request, g, [seeded.expenseId, jpy, settlementId]);
    expect(await getArchive(request, g, id)).toMatchObject({ expenseTotal: 500 });

    const [row] = await drizzle(dbPool, { schema })
      .select({ rate: schema.expenses.archivedRate })
      .from(schema.expenses)
      .where(eq(schema.expenses.id, jpy));
    expect(Number(row.rate)).toBe(0.2);

    // A new settlement currency clears the current ledger's pins; the archive's stay frozen.
    const patch = await request.patch(`/api/groups/${g}/settings`, {
      data: { settlementCurrency: "USD" },
    });
    expect(patch.ok(), await patch.text()).toBe(true);
    expect(await getArchive(request, g, id)).toMatchObject({ expenseTotal: 500 });

    const filtered = await request.get(`/api/groups/${g}/expenses?archive=${id}&currency=JPY`);
    const { summary } = (await filtered.json()) as {
      summary: { currency: string; expenses: { converted: number } | null };
    };
    expect(summary.currency).toBe("TWD");
    expect(summary.expenses?.converted).toBe(200);
  });

  test("two archives merge into one, and an archive can be renamed", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    const { request } = authedPage;
    const g = seeded.groupId;
    const s1 = await addSettlement(request, g, seeded.partnerId, seeded.userId, 150);
    const first = await archived(request, g, [seeded.expenseId, s1]);

    const e2 = await addExpense(request, g, {
      amount: 200,
      shareType: "equal",
      payers: [{ payerId: seeded.userId, amount: 200 }],
      splits: [
        { debtorId: seeded.userId, amount: 100 },
        { debtorId: seeded.partnerId, amount: 100 },
      ],
    });
    const s2 = await addSettlement(request, g, seeded.partnerId, seeded.userId, 100);
    const second = await archived(request, g, [e2, s2]);

    const merge = await request.post(`/api/groups/${g}/archives/${first}/merge`, {
      data: { fromArchiveId: second },
    });
    expect(merge.ok(), await merge.text()).toBe(true);
    expect(await getArchive(request, g, first)).toMatchObject({
      recordCount: 4,
      expenseTotal: 500,
    });
    expect((await request.get(`/api/groups/${g}/archives/${second}`)).status()).toBe(404);
    expect(await listIds(request, g, first)).toEqual([seeded.expenseId, s1, e2, s2].sort());

    const rename = await request.patch(`/api/groups/${g}/archives/${first}`, {
      data: { name: "東京之旅" },
    });
    expect(rename.ok(), await rename.text()).toBe(true);
    expect(await getArchive(request, g, first)).toMatchObject({ name: "東京之旅" });

    const actions = await auditActions(dbPool, g);
    expect(actions).toContain("archives_merged");
    expect(actions).toContain("archive_renamed");
  });

  test("an archive of another group is not found", async ({ authedPage, seeded }) => {
    const { request } = authedPage;
    const settlementId = await addSettlement(
      request,
      seeded.groupId,
      seeded.partnerId,
      seeded.userId,
      150,
    );
    const id = await archived(request, seeded.groupId, [seeded.expenseId, settlementId]);
    // The member's own group, but the id in the other's path: 403 before the lookup.
    expect(
      (await request.get(`/api/groups/${seeded.foreignGroupId}/archives/${id}`)).status(),
    ).toBe(403);
    expect(
      (await request.get(`/api/groups/${seeded.groupId}/archives/${id + 100000}`)).status(),
    ).toBe(404);
  });

  test("the group page offers to archive a settled ledger, and the archive opens read-only", async ({
    authedPage: page,
    seeded,
  }) => {
    const g = seeded.groupId;
    await addSettlement(page.request, g, seeded.partnerId, seeded.userId, 150);

    await page.goto(`/app/groups/${g}`);
    await expect(page.getByText(/大家的帳都結清了/)).toBeVisible();
    await page.getByRole("button", { name: "封存 2 筆" }).click();

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("支出 1 · 還款 1")).toBeVisible();
    await dialog.getByLabel("名稱").fill("E2E 旅行");
    await dialog.getByRole("button", { name: "封存", exact: true }).click();

    await expect(page).toHaveURL(new RegExp(`/app/groups/${g}/archives/\\d+$`));
    await expect(page.getByRole("heading", { name: /E2E 旅行/ })).toBeVisible();
    await expect(page.getByText(seeded.expenseDescription)).toBeVisible();

    // The record opens read-only, naming its archive.
    await page.getByText(seeded.expenseDescription).click();
    await expect(page.getByText(/已封存，不能修改或刪除/)).toBeVisible();
    await expect(page.getByRole("button", { name: "儲存" })).toHaveCount(0);
    await expect(page.getByLabel("金額")).toBeDisabled();

    // The current ledger is empty, with the way to the archive under it.
    await page.goto(`/app/groups/${g}`);
    await expect(page.getByText("還沒有任何紀錄")).toBeVisible();
    await page.getByRole("link", { name: "已封存的帳" }).click();
    await expect(page.getByRole("link", { name: /E2E 旅行/ })).toBeVisible();
  });

  test("不用 hides the prompt until the ledger changes", async ({ authedPage: page, seeded }) => {
    const g = seeded.groupId;
    await addSettlement(page.request, g, seeded.partnerId, seeded.userId, 150);
    await page.goto(`/app/groups/${g}`);
    // The time-zone prompt has a 不用 too when the runner's zone isn't the group's.
    await page
      .locator("section")
      .filter({ hasText: "大家的帳都結清了" })
      .getByRole("button", { name: "不用" })
      .click();
    await expect(page.getByText(/大家的帳都結清了/)).toHaveCount(0);
    await page.reload();
    await expect(page.getByText("所有帳款已結清")).toBeVisible();
    await expect(page.getByText(/大家的帳都結清了/)).toHaveCount(0);
  });

  test("the selection page refuses a pick that doesn't net to zero", async ({
    authedPage: page,
    seeded,
  }) => {
    const g = seeded.groupId;
    await addSettlement(page.request, g, seeded.partnerId, seeded.userId, 150);
    await page.goto(`/app/groups/${g}/archives/new`);
    await expect(page.getByText("已選 2 / 2 筆")).toBeVisible();
    await expect(page.getByText("每人都是 0")).toBeVisible();

    await page.getByRole("checkbox", { name: seeded.expenseDescription }).click();
    await expect(page.getByText("還有 2 人不是 0")).toBeVisible();
    await expect(page.getByRole("button", { name: "封存 1 筆" })).toBeDisabled();
  });

  test("a CSV of an archive that isn't the group's says the archive is missing", async ({
    authedPage,
    seeded,
  }) => {
    const res = await authedPage.request.get(
      `/api/groups/${seeded.groupId}/export?format=csv&archive=2147483647`,
    );
    expect(res.status()).toBe(404);
    expect(await res.json()).toEqual({ error: "archive not found" });
  });
});
