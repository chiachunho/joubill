import { neon } from "@neondatabase/serverless";

import up from "../scripts/next-release/0012-clear-dormant-pins";
import { expect, test } from "./fixtures";
import { addExpense } from "./helpers";

// The clearing migration staged in scripts/next-release/0012 (issue #208): a record's own rate left dormant by an earlier 結算貨幣 change
// (fx_quote ≠ the group's settlement currency) is cleared, and the group gets one
// `rate_pins_cleared` row with no actor holding the old rate. A pin quoted in the settlement
// currency stays.
test("dormant pins are cleared and logged once, and live pins stay", async ({
  seeded,
  dbPool,
  authedPage,
}) => {
  const expense = (fxRate: number) =>
    addExpense(authedPage.request, seeded.groupId, {
      amount: 100,
      currency: "USD",
      fxRate,
      shareType: "exact",
      payers: [{ payerId: seeded.userId, amount: 100 }],
      splits: [{ debtorId: seeded.partnerId, amount: 100 }],
    });
  const live = await expense(30);
  const dormant = await expense(31);
  // What a 結算貨幣 change used to leave behind.
  await dbPool.query("UPDATE expenses SET fx_quote = 'JPY' WHERE id = $1", [dormant]);
  const { rows: before } = await dbPool.query("SELECT updated_at FROM expenses WHERE id = $1", [
    dormant,
  ]);

  const sql = neon(process.env.E2E_DATABASE_URL!);
  await up(sql);
  await up(sql); // a rerun changes nothing

  const pin = async (id: number) => {
    const { rows } = await dbPool.query(
      "SELECT fx_rate, fx_quote, updated_at FROM expenses WHERE id = $1",
      [id],
    );
    const r = rows[0] as { fx_rate: string | null; fx_quote: string | null; updated_at: Date };
    return {
      rate: r.fx_rate === null ? null : Number(r.fx_rate),
      quote: r.fx_quote,
      at: r.updated_at,
    };
  };
  expect(await pin(live)).toMatchObject({ rate: 30, quote: "TWD" });
  const cleared = await pin(dormant);
  expect(cleared).toMatchObject({ rate: null, quote: null });
  // 最近更新 doesn't move for a change no person made.
  expect(cleared.at).toEqual(before[0].updated_at);

  const { rows } = await dbPool.query(
    `SELECT actor_id, record_id, after FROM record_audit_log
      WHERE group_id = $1 AND action = 'rate_pins_cleared'`,
    [seeded.groupId],
  );
  expect(rows).toHaveLength(1);
  expect(rows[0].actor_id).toBeNull();
  expect(rows[0].record_id).toBeNull();
  expect(rows[0].after).toEqual({
    kind: "ratePinsCleared",
    cause: "dormant_cleared",
    base: null,
    quote: "TWD",
    rate: null,
    cleared: [{ id: dormant, currency: "USD", rate: 31, quote: "JPY" }],
    expenseIds: [dormant],
    settlementIds: [],
  });

  // The group feed renders the row with no person behind it.
  const feed = await authedPage.request.get(`/api/groups/${seeded.groupId}/activity`);
  expect(feed.ok(), await feed.text()).toBe(true);
});
