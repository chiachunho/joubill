import { todayIn } from "../src/lib/day";
import { call, mkToken } from "./mcp";
import { expect, test } from "./fixtures";

// Issue #201 through MCP: under 保留各幣別, get_group lists the group rates, a write in a new
// currency reports the rate it creates as newRates (in the dry run and after the write), and
// get_balance adds each person's byCurrency.
//
// Today's market rate comes from `exchange_rates`, seeded here, so nothing needs the network.
// That table is shared: CNY is a currency no other spec uses, and only a row this case added
// is removed. A row already cached for today (fetched for real) is kept and used as it is.

const TZ = "Asia/Taipei";

test("per-currency groups show their rates, newRates and byCurrency", async ({
  authedPage,
  seeded,
  dbPool,
}) => {
  const groupId = seeded.groupId;
  const today = todayIn(TZ);
  const seededRate = await dbPool.query(
    `INSERT INTO exchange_rates (base, quote, rate, as_of_date) VALUES ('CNY', 'TWD', 4.5, $1)
     ON CONFLICT DO NOTHING`,
    [today],
  );
  try {
    const { rows } = await dbPool.query(
      "SELECT rate FROM exchange_rates WHERE base = 'CNY' AND quote = 'TWD' AND as_of_date = $1",
      [today],
    );
    const rate = Number(rows[0].rate);
    const cny = { base: "CNY", quote: "TWD", rate };

    const patch = await authedPage.request.patch(`/api/groups/${groupId}/settings`, {
      data: { settlementMode: "per_currency" },
    });
    expect(patch.ok(), await patch.text()).toBe(true);

    const { token } = await mkToken(dbPool, seeded.userId, { groupIds: [groupId] });

    const group = await call(authedPage.request, token, "get_group", { groupId });
    expect(group.structuredContent).toMatchObject({
      settlementMode: "per_currency",
      settlementCurrency: "TWD",
      groupRates: [],
    });
    const listed = await call(authedPage.request, token, "list_groups", {});
    expect(
      (listed.structuredContent!.groups as { groupId: number; settlementMode: string }[]).find(
        (g) => g.groupId === groupId,
      )?.settlementMode,
    ).toBe("per_currency");

    // 100 CNY, paid by me and owed by the partner.
    const args = {
      groupId,
      amount: 100,
      currency: "CNY",
      description: "E2E per-currency dinner",
      split: { type: "exact", amounts: [{ member: seeded.partnerId, amount: 100 }] },
    };
    const dry = await call(authedPage.request, token, "add_expense", { ...args, dryRun: true });
    expect(dry.structuredContent).toMatchObject({ status: "dry_run", newRates: [cny] });
    const none = await dbPool.query("SELECT 1 FROM group_exchange_rates WHERE group_id = $1", [
      groupId,
    ]);
    expect(none.rowCount).toBe(0);

    const created = await call(authedPage.request, token, "add_expense", args);
    expect(created.structuredContent).toMatchObject({ status: "created", newRates: [cny] });

    const after = await call(authedPage.request, token, "get_group", { groupId });
    expect(after.structuredContent!.groupRates).toEqual([cny]);

    // The currency has its rate now: a second write creates none.
    const again = await call(authedPage.request, token, "add_expense", { ...args, dryRun: true });
    expect(again.structuredContent).not.toHaveProperty("newRates");

    // Seeded: 300 TWD, 150 each. So I am owed 150 TWD and 100 CNY.
    const bal = await call(authedPage.request, token, "get_balance", { groupId });
    const mine = (
      bal.structuredContent!.balances as {
        memberId: number;
        amount: number;
        byCurrency: { currency: string; amount: number }[];
      }[]
    ).find((b) => b.memberId === seeded.userId);
    expect(mine?.byCurrency).toEqual([
      { currency: "TWD", amount: 150 },
      { currency: "CNY", amount: 100 },
    ]);
    expect(mine?.amount).toBeCloseTo(150 + 100 * rate, 2);
  } finally {
    if (seededRate.rowCount) {
      await dbPool.query(
        "DELETE FROM exchange_rates WHERE base = 'CNY' AND quote = 'TWD' AND as_of_date = $1",
        [today],
      );
    }
  }
});
