import { expect, test } from "./fixtures";
import {
  addExpense,
  addSettlement,
  auditActions,
  balances,
  editExpense,
  type ExpenseBody,
  legs,
  mkPlaceholder,
} from "./helpers";

/**
 * Restoring a deleted record. The risk is in the SQL: every column has to survive the trip
 * through `deleted_records`, and the group may have changed while the record was gone.
 */
function half(me: number, partner: number, amount: number): ExpenseBody {
  return {
    amount,
    shareType: "equal",
    payers: [{ payerId: me, amount }],
    splits: [
      { debtorId: me, amount: amount / 2 },
      { debtorId: partner, amount: amount / 2 },
    ],
  };
}

const restoreUrl = (groupId: number, recordId: number) =>
  `/api/groups/${groupId}/deleted-records/${recordId}/restore`;

test.describe("Restoring a deleted record", () => {
  test("every column and child row comes back as it was", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    const { request } = authedPage;
    const g = seeded.groupId;
    const id = await addExpense(request, g, {
      amount: 100,
      shareType: "shares",
      payers: [
        { payerId: seeded.userId, amount: 60 },
        { payerId: seeded.partnerId, amount: 40 },
      ],
      splits: [
        { debtorId: seeded.userId, amount: 25, splitValue: 1 },
        { debtorId: seeded.partnerId, amount: 75, splitValue: 3 },
      ],
      currency: "JPY",
      fxRate: 0.2123456789,
      note: "兩行\n備註",
      spentAt: "2026-01-31",
    });
    await dbPool.query(
      "INSERT INTO expense_receipts (expense_id, file_id, position) VALUES ($1,'b',1), ($1,'a',0)",
      [id],
    );
    await dbPool.query("UPDATE expenses SET notice_message_id = 77 WHERE id = $1", [id]);

    // Whole rows, so a column this feature doesn't know about can't be dropped unnoticed.
    const snapshot = async () => {
      const [record, receipts] = await Promise.all([
        dbPool.query(
          `SELECT to_jsonb(e) - 'updated_at' - 'spent_at' - 'created_at' AS row,
                  date_trunc('milliseconds', created_at) AS created_at
             FROM expenses e WHERE id = $1`,
          [id],
        ),
        dbPool.query(
          "SELECT file_id, position FROM expense_receipts WHERE expense_id = $1 ORDER BY position",
          [id],
        ),
      ]);
      return { record: record.rows, receipts: receipts.rows, legs: await legs(dbPool, id) };
    };
    const before = await snapshot();
    const owed = await balances(request, g);

    expect((await request.delete(`/api/groups/${g}/expenses/${id}`)).ok()).toBe(true);
    expect((await snapshot()).record).toEqual([]);

    const res = await request.post(restoreUrl(g, id));
    expect(res.status(), await res.text()).toBe(200);
    expect(await res.json()).toEqual({ type: "expense", refundIds: [] });

    expect(await snapshot()).toEqual(before);
    expect(await balances(request, g)).toEqual(owed);
    expect(await auditActions(dbPool, g, id)).toEqual(["created", "deleted", "restored"]);

    const again = await request.post(restoreUrl(g, id));
    expect(again.status()).toBe(409);
    expect(await again.json()).toEqual({ error: "已經復原了" });
  });

  test("two members restoring at once: one record, one refusal", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    const { request } = authedPage;
    const { groupId: g, expenseId } = seeded;
    await request.delete(`/api/groups/${g}/expenses/${expenseId}`);

    const answers = await Promise.all([
      request.post(restoreUrl(g, expenseId)),
      request.post(restoreUrl(g, expenseId)),
    ]);
    expect(answers.map((r) => r.status()).sort()).toEqual([200, 409]);
    expect((await legs(dbPool, expenseId)).splits).toHaveLength(2);
    expect((await auditActions(dbPool, g, expenseId)).filter((a) => a === "restored")).toHaveLength(
      1,
    );
  });

  test("an expense brings back the refunds deleted with it, not one deleted before", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    const { request } = authedPage;
    const g = seeded.groupId;
    const expenseId = await addExpense(request, g, half(seeded.userId, seeded.partnerId, 200));
    const refund = async (amount: number) => {
      const res = await request.post(`/api/groups/${g}/expenses/${expenseId}/refunds`, {
        data: { amount, currency: "TWD", receivedBy: seeded.userId },
      });
      return ((await res.json()) as { id: number }).id;
    };
    const early = await refund(10);
    const kept = await refund(20);
    await request.delete(`/api/groups/${g}/refunds/${early}`);
    const owed = await balances(request, g);
    const keptLegs = await legs(dbPool, kept);
    await request.delete(`/api/groups/${g}/expenses/${expenseId}`);

    // The expense has to come first.
    const alone = await request.post(restoreUrl(g, kept));
    expect(alone.status()).toBe(409);
    expect(await alone.json()).toEqual({ error: "要先復原原本的支出" });

    const history = await request.get(`/api/groups/${g}/activity?record=${expenseId}`);
    expect(((await history.json()) as { restorable: unknown }).restorable).toEqual({
      type: "expense",
      refunds: 1,
    });

    const res = await request.post(restoreUrl(g, expenseId));
    expect(await res.json()).toEqual({ type: "expense", refundIds: [kept] });
    expect(await legs(dbPool, kept)).toEqual(keptLegs);
    expect(await balances(request, g)).toEqual(owed);

    // Its expense is back, so the other one can now follow by itself.
    expect((await request.post(restoreUrl(g, early))).ok()).toBe(true);
  });

  test("a ratio refund is shared back by the expense's split as it is now", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    const { request } = authedPage;
    const g = seeded.groupId;
    const { userId: me, partnerId: partner } = seeded;
    const expenseId = await addExpense(request, g, half(me, partner, 200));
    const created = await request.post(`/api/groups/${g}/expenses/${expenseId}/refunds`, {
      data: { amount: 20, currency: "TWD", receivedBy: me },
    });
    const { id: refundId } = (await created.json()) as { id: number };
    await request.delete(`/api/groups/${g}/refunds/${refundId}`);
    await editExpense(request, g, expenseId, {
      amount: 200,
      shareType: "equal",
      payers: [{ payerId: me, amount: 200 }],
      splits: [{ debtorId: partner, amount: 200 }],
    });

    expect((await request.post(restoreUrl(g, refundId))).ok()).toBe(true);
    expect((await legs(dbPool, refundId)).payers).toEqual([{ payerId: partner, amount: 20 }]);
  });

  test("refuses, by name, when someone on it was removed from the group", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    const { request } = authedPage;
    const g = seeded.groupId;
    const name = `E2E 大文 ${Date.now()}`;
    const ghost = await mkPlaceholder(request, g, name);
    const id = await addExpense(request, g, half(seeded.userId, ghost, 100));
    await request.delete(`/api/groups/${g}/expenses/${id}`);
    // Its only record is deleted, so the member can go, and their `users` row with them.
    expect((await request.delete(`/api/groups/${g}/members/${ghost}`)).ok()).toBe(true);

    const res = await request.post(restoreUrl(g, id));
    expect(res.status()).toBe(409);
    expect(await res.json()).toEqual({ error: `${name}已不在群組裡，這筆無法復原` });
    const rows = await dbPool.query("SELECT id FROM expenses WHERE id = $1", [id]);
    expect(rows.rows).toEqual([]);
  });

  test("a record deleted before a member was merged comes back under the merged one", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    const { request } = authedPage;
    const g = seeded.groupId;
    const me = seeded.userId;
    const ghost = await mkPlaceholder(request, g, `E2E ghost ${Date.now()}`);
    const id = await addExpense(request, g, {
      amount: 90,
      shareType: "equal",
      payers: [
        { payerId: me, amount: 30 },
        { payerId: ghost, amount: 60 },
      ],
      splits: [
        { debtorId: me, amount: 30 },
        { debtorId: ghost, amount: 30 },
        { debtorId: seeded.partnerId, amount: 30 },
      ],
    });
    await request.delete(`/api/groups/${g}/expenses/${id}`);
    const merged = await request.post(`/api/groups/${g}/members/${ghost}/merge`, {
      data: { intoUserId: me },
    });
    expect(merged.ok(), await merged.text()).toBe(true);

    expect((await request.post(restoreUrl(g, id))).ok()).toBe(true);
    const back = await legs(dbPool, id);
    expect(back.payers).toEqual([{ payerId: me, amount: 90 }]);
    expect(back.splits.map((s) => [s.debtorId, s.amount, s.shareType, s.splitValue])).toEqual(
      [
        [me, 60, "shares", 2],
        [seeded.partnerId, 30, "shares", 1],
      ].sort((a, b) => Number(a[0]) - Number(b[0])),
    );
  });

  test("a rate typed for an old settlement currency is dropped", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    const { request } = authedPage;
    const g = seeded.groupId;
    const id = await addExpense(request, g, {
      ...half(seeded.userId, seeded.partnerId, 1000),
      currency: "JPY",
      fxRate: 0.2,
    });
    await request.delete(`/api/groups/${g}/expenses/${id}`);
    await dbPool.query("UPDATE groups SET settlement_currency = 'USD' WHERE id = $1", [g]);

    expect((await request.post(restoreUrl(g, id))).ok()).toBe(true);
    const { rows } = await dbPool.query("SELECT fx_rate, fx_quote FROM expenses WHERE id = $1", [
      id,
    ]);
    expect(rows).toEqual([{ fx_rate: null, fx_quote: null }]);
  });

  test("a rate change while it was deleted reaches it like the records that stayed", async ({
    authedPage,
    seeded,
  }) => {
    const { request } = authedPage;
    const g = seeded.groupId;
    const { userId: me, partnerId: partner } = seeded;
    const rate = (value: number, choice: object) =>
      request.put(`/api/groups/${g}/rates`, {
        data: { base: "JPY", quote: "TWD", rate: value, ...choice },
      });
    await rate(0.21, {});
    const jpy = { ...half(me, partner, 1000), currency: "JPY" };
    const follows = await addExpense(request, g, jpy);
    const typed = await addExpense(request, g, { ...jpy, fxRate: 0.25 });
    const stays = await addExpense(request, g, jpy);
    const before = await balances(request, g);
    for (const id of [follows, typed]) await request.delete(`/api/groups/${g}/expenses/${id}`);

    // Old records are kept at 0.21, so everything adds up as before once they are back.
    expect((await rate(0.3, { followers: "keep", pinned: "keep" })).ok()).toBe(true);
    for (const id of [follows, typed]) await request.post(restoreUrl(g, id));
    expect(await balances(request, g)).toEqual(before);

    // Rates of their own given up: all three convert at the new one, deleted at the time or not.
    for (const id of [follows, typed]) await request.delete(`/api/groups/${g}/expenses/${id}`);
    expect((await rate(0.4, { followers: "change", pinned: "change" })).ok()).toBe(true);
    for (const id of [follows, typed]) await request.post(restoreUrl(g, id));
    for (const id of [follows, typed, stays]) {
      const detail = await request.get(`/api/groups/${g}/expenses/${id}`);
      expect(((await detail.json()) as { fxRate: number | null }).fxRate).toBeNull();
    }
  });

  test("another group's member can't restore it, nor reach it through their own group", async ({
    authedPage,
    seeded,
  }) => {
    const { request } = authedPage;
    await request.delete(`/api/groups/${seeded.groupId}/expenses/${seeded.expenseId}`);

    const outside = await request.post(restoreUrl(seeded.foreignGroupId, seeded.expenseId));
    expect(outside.status()).toBe(403);
    const never = await request.post(restoreUrl(seeded.groupId, 2_000_000_000));
    expect(never.status()).toBe(404);
  });

  test("a restored settlement is new to a beancount file that never had it", async ({
    authedPage,
    seeded,
  }) => {
    const { request } = authedPage;
    const g = seeded.groupId;
    const base = `/api/groups/${g}/beancount/export`;
    const id = await addSettlement(request, g, seeded.partnerId, seeded.userId, 50);
    await request.get(`${base}?range=all`);

    // Deleted and restored between two files: they never saw it go.
    await request.delete(`/api/groups/${g}/settlements/${id}`);
    await request.post(restoreUrl(g, id));
    const summary = async () => (await request.get(`${base}/summary?range=new`)).json();
    expect(await summary()).toMatchObject({ included: 0, corrected: 0 });

    // Deleted, exported (the file reverses it), then restored: the next one writes it again.
    await request.delete(`/api/groups/${g}/settlements/${id}`);
    expect(await (await request.get(`${base}?range=new`)).text()).toContain(
      'joubill_correction: "deleted"',
    );
    await request.post(restoreUrl(g, id));
    expect(await summary()).toMatchObject({ included: 1, corrected: 0 });
    const text = await (await request.get(`${base}?range=new`)).text();
    expect(text).toContain(`joubill_id: "${id}"`);
    expect(text).toContain("還款");
    expect(await summary()).toMatchObject({ included: 0, corrected: 0 });
  });

  test("delete, then restore from the activity feed", async ({ authedPage, seeded }) => {
    const { request } = authedPage;
    const owed = await balances(request, seeded.groupId);
    await authedPage.goto(`/app/groups/${seeded.groupId}/expenses/${seeded.expenseId}/edit`);
    await authedPage.getByRole("button", { name: "刪除", exact: true }).click();
    const dialog = authedPage.getByRole("dialog");
    await expect(dialog.getByText("刪除後可以到動態紀錄復原。")).toBeVisible();
    await dialog.getByRole("button", { name: "刪除", exact: true }).click();
    await authedPage.waitForURL(`**/app/groups/${seeded.groupId}`);

    await authedPage.goto(`/app/groups/${seeded.groupId}/activity`);
    await authedPage.getByRole("link", { name: /刪除了/ }).click();
    await authedPage.getByRole("button", { name: "復原這筆支出" }).click();

    await authedPage.waitForURL(`**/expenses/${seeded.expenseId}/edit`);
    await expect(authedPage.getByPlaceholder("例如：晚餐、機票")).toHaveValue(
      seeded.expenseDescription,
    );
    expect(await balances(request, seeded.groupId)).toEqual(owed);

    await authedPage.goto(`/app/groups/${seeded.groupId}/activity?record=${seeded.expenseId}`);
    await expect(authedPage.getByText("復原了支出")).toBeVisible();
    await expect(authedPage.getByRole("button", { name: /復原這筆/ })).toHaveCount(0);
  });
});
