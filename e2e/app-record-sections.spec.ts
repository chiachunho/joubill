import { expect, test } from "./fixtures";
import { addExpense } from "./helpers";

/**
 * The record list groups by month, and lists a month one day at a time once any of its
 * days has more than 5 records; rows in a day section don't repeat the day.
 */
test.describe("Record list sections", () => {
  test("a busy day splits its month into day sections", async ({ authedPage, seeded }) => {
    const tag = `E2E busy ${Date.now()}`;
    for (let i = 0; i < 6; i++) {
      await addExpense(authedPage.request, seeded.groupId, {
        amount: 100,
        currency: "TWD",
        shareType: "equal",
        spentAt: "2026-01-15",
        payers: [{ payerId: seeded.userId, amount: 100 }],
        splits: [{ debtorId: seeded.userId, amount: 100 }],
        description: `${tag} ${i}`,
      });
    }
    await addExpense(authedPage.request, seeded.groupId, {
      amount: 50,
      currency: "TWD",
      shareType: "equal",
      spentAt: "2026-01-03",
      payers: [{ payerId: seeded.userId, amount: 50 }],
      splits: [{ debtorId: seeded.userId, amount: 50 }],
      description: `${tag} quiet`,
    });

    await authedPage.goto(`/app/groups/${seeded.groupId}`);
    await expect(authedPage.getByText(`${tag} 0`)).toBeVisible();
    await expect(authedPage.getByText("2026/01/15", { exact: true })).toBeVisible();
    await expect(authedPage.getByText("2026/01/03", { exact: true })).toBeVisible();
    await expect(authedPage.getByText("2026/01", { exact: true })).toHaveCount(0);
    await expect(authedPage.getByText("15 日", { exact: true })).toHaveCount(0);
  });
});
