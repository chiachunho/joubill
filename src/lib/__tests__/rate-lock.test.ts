import { describe, expect, it } from "vitest";

import { affectedCurrencyFor, planFitsGroup, prunePlan, type RateLockPlan } from "../rate-lock";

describe("affectedCurrencyFor", () => {
  it("returns the base when the quote is the settlement currency", () => {
    expect(affectedCurrencyFor({ base: "JPY", quote: "TWD" }, "TWD")).toBe("JPY");
  });

  it("returns the quote when the base is the settlement currency (inverse pair)", () => {
    expect(affectedCurrencyFor({ base: "TWD", quote: "JPY" }, "TWD")).toBe("JPY");
  });

  it("returns null for a dormant pair that doesn't touch the settlement currency", () => {
    expect(affectedCurrencyFor({ base: "JPY", quote: "TWD" }, "USD")).toBeNull();
  });
});

describe("planFitsGroup", () => {
  const plan = { quote: "TWD" };

  it("fits while the group is still on 合併換算 in the plan's quote", () => {
    expect(planFitsGroup(plan, { settlementCurrency: "TWD", settlementMode: "merged" })).toBe(true);
  });

  it("does not fit once the settlement currency changed", () => {
    expect(planFitsGroup(plan, { settlementCurrency: "USD", settlementMode: "merged" })).toBe(
      false,
    );
  });

  it("does not fit once the group moved to 保留各幣別", () => {
    expect(planFitsGroup(plan, { settlementCurrency: "TWD", settlementMode: "per_currency" })).toBe(
      false,
    );
  });
});

describe("prunePlan", () => {
  const plan: RateLockPlan = {
    base: "JPY",
    quote: "TWD",
    expenseUpdates: [
      { rate: "0.21", ids: [1, 2] },
      { rate: "0.2", ids: [3] },
    ],
    settlementUpdates: [{ rate: "0.21", ids: [4] }],
    lockedExpenses: 3,
    lockedSettlements: 1,
  };
  const auto = (id: number) => ({ id, currency: "JPY", fxRate: null, fxQuote: null });

  it("keeps every record that is still in the currency without a pin", () => {
    expect(prunePlan(plan, [1, 2, 3, 4].map(auto))).toEqual(plan);
  });

  it("drops a record whose currency changed after planning", () => {
    const out = prunePlan(plan, [auto(1), { ...auto(2), currency: "USD" }, auto(3), auto(4)]);
    expect(out.expenseUpdates).toEqual([
      { rate: "0.21", ids: [1] },
      { rate: "0.2", ids: [3] },
    ]);
    expect(out.lockedExpenses).toBe(2);
  });

  it("drops a record that got its own rate meanwhile", () => {
    const out = prunePlan(plan, [
      ...[1, 2].map(auto),
      { ...auto(3), fxRate: "0.19", fxQuote: "TWD" },
      auto(4),
    ]);
    expect(out.expenseUpdates).toEqual([{ rate: "0.21", ids: [1, 2] }]);
    expect(out.lockedExpenses).toBe(2);
  });

  it("still locks a record whose pin is for another quote", () => {
    const out = prunePlan(plan, [
      ...[1, 2, 4].map(auto),
      { ...auto(3), fxRate: "0.0068", fxQuote: "USD" },
    ]);
    expect(out.lockedExpenses).toBe(3);
  });

  it("drops a deleted record and an emptied group of ids", () => {
    const out = prunePlan(plan, [1, 2, 3].map(auto));
    expect(out.settlementUpdates).toEqual([]);
    expect(out.lockedSettlements).toBe(0);
  });
});
