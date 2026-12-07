import { expect, test } from "./fixtures";
import { addExpense, addSettlement } from "./helpers";

/**
 * The record list's filter: applied by the server (the list is paged), across dimensions
 * AND-ed and within one OR-ed, with 只看我的 (`involves=me`) as its own switch. The page
 * keeps the filter per group in sessionStorage, shows it as chips and sums what matched.
 *
 * Seeded: the fixture's 300 TWD expense today (the user paid, both share). Added here: a
 * 1,000 JPY expense the partner paid and alone shares, with a note and a pinned rate (so
 * the sum needs no market rate), and a 100 TWD repayment from the user to the partner.
 */
test.describe("Record list filter", () => {
  async function seedRecords(
    request: Parameters<typeof addExpense>[0],
    seeded: { groupId: number; userId: number; partnerId: number },
  ) {
    const description = `E2E filter JPY ${Date.now()}`;
    const jpyId = await addExpense(request, seeded.groupId, {
      amount: 1000,
      currency: "JPY",
      fxRate: 0.2,
      shareType: "equal",
      spentAt: "2026-01-02",
      payers: [{ payerId: seeded.partnerId, amount: 1000 }],
      splits: [{ debtorId: seeded.partnerId, amount: 1000 }],
      note: "E2E filter note",
      description,
    });
    const settlementId = await addSettlement(
      request,
      seeded.groupId,
      seeded.userId,
      seeded.partnerId,
      100,
    );
    return { jpyId, settlementId, description };
  }

  type ListBody = {
    expenses: { id: number }[];
    total: number;
    summary: {
      matched: number;
      expenses: { converted: number; byCurrency: { currency: string; amount: number }[] } | null;
      refunds: { converted: number } | null;
      settlements: { converted: number } | null;
      net: { converted: number; byCurrency: { currency: string; amount: number }[] } | null;
    } | null;
  };

  test("the server filters, sums and counts", async ({ authedPage, seeded }) => {
    const { request } = authedPage;
    const { jpyId, settlementId } = await seedRecords(request, seeded);
    const list = async (qs: string) => {
      const res = await request.get(`/api/groups/${seeded.groupId}/expenses?${qs}`);
      expect(res.status(), await res.text()).toBe(200);
      return (await res.json()) as ListBody;
    };

    const byPartner = await list(`payer=${seeded.partnerId}`);
    expect(byPartner.expenses.map((e) => e.id)).toEqual([jpyId]);
    expect(byPartner.total).toBe(3);
    expect(byPartner.summary?.matched).toBe(1);
    expect(byPartner.summary?.expenses?.byCurrency).toEqual([{ currency: "JPY", amount: 1000 }]);
    expect(byPartner.summary?.expenses?.converted).toBeCloseTo(200, 2);
    // The user neither paid nor shares it: nothing to their net.
    expect(byPartner.summary?.net).toEqual({ converted: 0, byCurrency: [] });

    // 只看我的: the partner-only JPY expense is not the user's.
    const mine = await list("involves=me");
    // 只看我的 alone filters the list but adds no totals.
    expect(mine.summary).toBeNull();
    expect(mine.expenses.map((e) => e.id).sort()).toEqual([seeded.expenseId, settlementId].sort());

    // AND across dimensions, OR within one.
    expect((await list(`payer=${seeded.partnerId}&currency=TWD`)).expenses).toEqual([]);
    expect((await list("currency=JPY,TWD&type=expense")).expenses).toHaveLength(2);
    expect((await list("note=yes")).expenses.map((e) => e.id)).toEqual([jpyId]);
    expect((await list("from=2026-01-01&to=2026-01-31")).expenses.map((e) => e.id)).toEqual([
      jpyId,
    ]);

    // Each kind sums apart; the net is the user's paid − owed over what matched.
    const repaid = await list("type=settlement");
    expect(repaid.summary?.expenses).toBeNull();
    expect(repaid.summary?.refunds).toBeNull();
    expect(repaid.summary?.settlements?.converted).toBeCloseTo(100, 2);
    expect(repaid.summary?.net?.converted).toBeCloseTo(100, 2);

    // The seeded 300 TWD (paid by the user, 150 each) and the repayment: +150 and +100.
    const twd = await list("currency=TWD");
    expect(twd.summary?.expenses?.converted).toBeCloseTo(300, 2);
    expect(twd.summary?.settlements?.converted).toBeCloseTo(100, 2);
    expect(twd.summary?.net?.converted).toBeCloseTo(250, 2);

    // No filter: no summary, as before.
    expect((await list("")).summary).toBeNull();

    for (const bad of ["currency=XYZ", "payer=abc", "from=2026-02-31", "involves=you"]) {
      const res = await request.get(`/api/groups/${seeded.groupId}/expenses?${bad}`);
      expect(res.status(), bad).toBe(400);
    }

    const facets = (await (
      await request.get(`/api/groups/${seeded.groupId}/expenses/facets?currency=JPY`)
    ).json()) as {
      matched: number;
      currenciesUsed: string[];
      payer: Record<string, number>;
      currency: Record<string, number>;
    };
    expect(facets.matched).toBe(1);
    expect(facets.currenciesUsed).toEqual(["JPY", "TWD"]);
    // The currency counts leave the currency filter out; the payer counts keep it.
    expect(facets.currency).toEqual({ JPY: 1, TWD: 2 });
    expect(facets.payer).toEqual({ [String(seeded.partnerId)]: 1 });
  });

  test("the panel's filter lasts for the session and survives opening a record", async ({
    authedPage,
    seeded,
  }) => {
    const { description } = await seedRecords(authedPage.request, seeded);
    const groupPath = `/app/groups/${seeded.groupId}`;
    await authedPage.goto(groupPath);

    await authedPage.getByRole("button", { name: /^篩選/ }).click();
    let dialog = authedPage.getByRole("dialog");
    await dialog.getByRole("button", { name: /^JPY/ }).click();
    await dialog.getByRole("button", { name: /^顯示 1 筆/ }).click();

    await expect(authedPage.getByRole("button", { name: "移除篩選：JPY" })).toBeVisible();
    await expect(authedPage.getByText(/符合 1 筆/)).toBeVisible();
    await expect(authedPage.getByText(seeded.expenseDescription)).toHaveCount(0);
    // Not in the URL.
    await expect(authedPage).toHaveURL(new RegExp(`${groupPath}$`));

    // Open the record and come back: still filtered.
    await authedPage.getByText(description).click();
    await expect(authedPage).toHaveURL(/\/expenses\/\d+\/edit/);
    await authedPage.getByRole("button", { name: "返回" }).click();
    await expect(authedPage).toHaveURL(new RegExp(`${groupPath}$`));
    await expect(authedPage.getByRole("button", { name: "移除篩選：JPY" })).toBeVisible();

    // A reload keeps it too.
    await authedPage.reload();
    await expect(authedPage.getByRole("button", { name: "移除篩選：JPY" })).toBeVisible();
    await expect(authedPage.getByText(seeded.expenseDescription)).toHaveCount(0);

    // Another tab is another session: no filter there.
    const other = await authedPage.context().newPage();
    await other.goto(groupPath);
    await expect(other.getByText(seeded.expenseDescription)).toBeVisible();
    await expect(other.getByRole("button", { name: "移除篩選：JPY" })).toHaveCount(0);
    await other.close();

    await authedPage.getByRole("button", { name: /^篩選/ }).click();
    dialog = authedPage.getByRole("dialog");
    await dialog.getByRole("button", { name: /^JPY/ }).click();
    await dialog.getByRole("button", { name: /^還款/ }).click();
    await dialog.getByRole("button", { name: /^顯示 1 筆/ }).click();
    await expect(authedPage.getByRole("button", { name: "移除篩選：還款" })).toBeVisible();
    await expect(authedPage.getByText(description)).toHaveCount(0);

    await authedPage.getByRole("button", { name: "清除篩選" }).click();
    await expect(authedPage.getByText(description)).toBeVisible();
  });

  test.describe("custom range", () => {
    // The calendar opens on the browser's month and the fixture dates its expense in
    // Asia/Taipei; on a runner in UTC the two disagree for the first hours of a month.
    test.use({ timezoneId: "Asia/Taipei" });

    test("自訂 opens the calendar inside the panel and filters by the picked days", async ({
      authedPage,
      seeded,
    }) => {
      // The JPY record is dated 2026-01-02; the fixture's expense is today.
      const { description } = await seedRecords(authedPage.request, seeded);
      await authedPage.goto(`/app/groups/${seeded.groupId}`);

      await authedPage.getByRole("button", { name: /^篩選/ }).click();
      const dialog = authedPage.getByRole("dialog");
      await dialog.getByRole("button", { name: "自訂" }).click();
      // The calendar opens straight away. It once closed the moment it opened: it took focus
      // before the panel's focus trap had let go, which read as a focus moving outside.
      const calendar = authedPage.getByRole("grid");
      await expect(calendar).toBeVisible();

      // This month, first day to last: today's expense is in, the January one is out.
      const days = calendar.locator('[role="gridcell"]:not(.day-outside)');
      await days.first().click();
      await days.last().click();
      await expect(calendar).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: /~/ })).toBeVisible();

      await dialog.getByRole("button", { name: /^顯示 \d+ 筆/ }).click();
      await expect(authedPage.getByText(seeded.expenseDescription)).toBeVisible();
      await expect(authedPage.getByText(description)).toHaveCount(0);
    });
  });
});
