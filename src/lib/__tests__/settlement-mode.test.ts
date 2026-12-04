import { describe, expect, it } from "vitest";

import {
  byCurrencyLine,
  currenciesNeedingRate,
  exampleForeignCurrency,
  foldBalances,
  isSettlementMode,
  pairBalances,
  usesRecordPins,
} from "../settlement-mode";

describe("settlement mode", () => {
  it("only accepts the two modes", () => {
    expect(isSettlementMode("merged")).toBe(true);
    expect(isSettlementMode("per_currency")).toBe(true);
    expect(isSettlementMode("Merged")).toBe(false);
    expect(isSettlementMode(null)).toBe(false);
  });

  it("lets a record's own rate apply only under 合併換算", () => {
    expect(usesRecordPins("merged")).toBe(true);
    expect(usesRecordPins("per_currency")).toBe(false);
  });
});

describe("currenciesNeedingRate", () => {
  const none = () => false;

  it("needs nothing under 合併換算", () => {
    expect(currenciesNeedingRate("merged", "TWD", ["JPY", "USD"], none)).toEqual([]);
  });

  it("lists each foreign currency without a rate once, skipping the settlement currency", () => {
    expect(
      currenciesNeedingRate(
        "per_currency",
        "TWD",
        ["JPY", "TWD", "jpy", "USD", "KRW"],
        (c) => c === "KRW",
      ),
    ).toEqual(["JPY", "USD"]);
  });
});

describe("foldBalances", () => {
  it("sums converted totals and keeps each currency's own figure", () => {
    const out = foldBalances(
      [
        { userId: 1, currency: "JPY", amount: 5000, rate: 0.2 },
        { userId: 1, currency: "TWD", amount: 300, rate: 1 },
        { userId: 2, currency: "JPY", amount: -5000, rate: 0.2 },
        { userId: 2, currency: "TWD", amount: -300, rate: 1 },
        { userId: 1, currency: "USD", amount: 10, rate: 32 },
        { userId: 2, currency: "USD", amount: -10, rate: 32 },
      ],
      "TWD",
    );
    expect(out).toEqual([
      {
        userId: 1,
        amount: 1620,
        // The settlement currency first, then alphabetical.
        byCurrency: [
          { currency: "TWD", amount: 300 },
          { currency: "JPY", amount: 5000 },
          { currency: "USD", amount: 10 },
        ],
      },
      {
        userId: 2,
        amount: -1620,
        byCurrency: [
          { currency: "TWD", amount: -300 },
          { currency: "JPY", amount: -5000 },
          { currency: "USD", amount: -10 },
        ],
      },
    ]);
  });

  it("drops a currency that came to zero, and a person under a cent overall", () => {
    const out = foldBalances(
      [
        { userId: 1, currency: "JPY", amount: 1000, rate: 0.2 },
        { userId: 1, currency: "JPY", amount: -1000, rate: 0.2 },
        { userId: 1, currency: "TWD", amount: 50, rate: 1 },
        { userId: 2, currency: "TWD", amount: 0.004, rate: 1 },
      ],
      "TWD",
    );
    expect(out).toEqual([{ userId: 1, amount: 50, byCurrency: [{ currency: "TWD", amount: 50 }] }]);
  });

  it("sums the converted total in the order the legs come, like the old running total", () => {
    const legs = [0.1, 0.2, 0.3].map((amount) => ({ userId: 1, currency: "USD", amount, rate: 3 }));
    const running = legs.reduce((s, l) => s + l.amount * l.rate, 0);
    expect(foldBalances(legs, "TWD")[0].amount).toBe(Math.round(running * 100) / 100);
  });
});

describe("pairBalances", () => {
  it("pairs people by id and puts 0 where one side has none", () => {
    expect(
      pairBalances(
        [
          { userId: 2, amount: -100 },
          { userId: 1, amount: 100 },
        ],
        [
          { userId: 1, amount: 120 },
          { userId: 3, amount: -120 },
        ],
      ),
    ).toEqual([
      { userId: 1, before: 100, after: 120 },
      { userId: 2, before: -100, after: 0 },
      { userId: 3, before: 0, after: -120 },
    ]);
  });
});

describe("byCurrencyLine", () => {
  const f = (n: number) => n.toLocaleString("en-US");
  it("joins the parts with +, each with its currency", () => {
    expect(
      byCurrencyLine(
        [
          { currency: "TWD", amount: 1220 },
          { currency: "JPY", amount: 5500 },
        ],
        f,
      ),
    ).toBe("1,220 TWD + 5,500 JPY");
  });

  it("joins a negative part with - and keeps the first part's sign", () => {
    expect(
      byCurrencyLine(
        [
          { currency: "TWD", amount: -1220 },
          { currency: "JPY", amount: -5500 },
        ],
        f,
      ),
    ).toBe("-1,220 TWD - 5,500 JPY");
  });
});

describe("exampleForeignCurrency", () => {
  it("is JPY, or USD when the settlement currency is JPY", () => {
    expect(exampleForeignCurrency("TWD")).toBe("JPY");
    expect(exampleForeignCurrency("JPY")).toBe("USD");
  });
});
