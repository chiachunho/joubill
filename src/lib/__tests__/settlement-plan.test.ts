import { describe, expect, it } from "vitest";

import { applyRateEdits, planRates, ratesAfter } from "../settlement-plan";

const jpy = { base: "JPY", quote: "TWD", rate: 0.2 };
const usdInUsd = { base: "JPY", quote: "USD", rate: 0.0067 };
const none = new Map<string, number>();

describe("planRates", () => {
  it("switching back to 合併換算 keeps no rate: records return to their own day's market rate", () => {
    expect(
      planRates({
        stored: [jpy],
        fromCurrency: "TWD",
        toCurrency: "TWD",
        fromMode: "per_currency",
        toMode: "merged",
        inUse: ["JPY", "TWD"],
        drafted: new Map(),
      }),
    ).toEqual({ kept: [], needMarket: [] });
  });

  it("keeps the rates under 合併換算 when the mode doesn't change", () => {
    expect(
      planRates({
        stored: [jpy],
        fromCurrency: "TWD",
        toCurrency: "TWD",
        fromMode: "merged",
        toMode: "merged",
        inUse: ["JPY", "TWD"],
        drafted: new Map(),
      }).kept,
    ).toEqual([jpy]);
  });

  it("switching to 保留各幣別 keeps the rates and fills only the currencies without one", () => {
    expect(
      planRates({
        stored: [jpy],
        fromCurrency: "TWD",
        toCurrency: "TWD",
        toMode: "per_currency",
        inUse: ["JPY", "TWD", "USD"],
        drafted: none,
      }),
    ).toEqual({ kept: [jpy], needMarket: ["USD"] });
  });

  it("counts an explicit inverse row as a rate", () => {
    const inverse = { base: "TWD", quote: "USD", rate: 0.031 };
    expect(
      planRates({
        stored: [inverse],
        fromCurrency: "TWD",
        toCurrency: "TWD",
        toMode: "per_currency",
        inUse: ["USD"],
        drafted: none,
      }).needMarket,
    ).toEqual([]);
  });

  it("a typed rate wins over the market rate", () => {
    expect(
      planRates({
        stored: [],
        fromCurrency: "TWD",
        toCurrency: "TWD",
        toMode: "per_currency",
        inUse: ["JPY", "USD"],
        drafted: new Map([["USD", 31]]),
      }).needMarket,
    ).toEqual(["JPY"]);
  });

  it("a new settlement currency under 保留各幣別 resets every foreign currency in use", () => {
    expect(
      planRates({
        stored: [jpy, usdInUsd],
        fromCurrency: "TWD",
        toCurrency: "USD",
        toMode: "per_currency",
        inUse: ["JPY", "TWD"],
        drafted: none,
      }),
    ).toEqual({ kept: [usdInUsd], needMarket: ["JPY", "TWD"] });
  });

  it("under 合併換算 a new settlement currency only drops the rates quoted in another", () => {
    expect(
      planRates({
        stored: [jpy, usdInUsd],
        fromCurrency: "TWD",
        toCurrency: "USD",
        toMode: "merged",
        inUse: ["JPY", "TWD"],
        drafted: none,
      }),
    ).toEqual({ kept: [usdInUsd], needMarket: [] });
  });

  it("switching back to 合併換算 keeps every rate and adds none", () => {
    expect(
      planRates({
        stored: [jpy],
        fromCurrency: "TWD",
        toCurrency: "TWD",
        toMode: "merged",
        inUse: ["JPY", "USD"],
        drafted: none,
      }),
    ).toEqual({ kept: [jpy], needMarket: [] });
  });
});

describe("ratesAfter", () => {
  it("replaces the same pair and its explicit inverse, and adds new ones", () => {
    const inverse = { base: "TWD", quote: "USD", rate: 0.031 };
    expect(
      ratesAfter(
        [jpy, inverse],
        [
          { base: "JPY", rate: 0.21 },
          { base: "USD", rate: 32 },
        ],
        "TWD",
      ),
    ).toEqual([
      { base: "JPY", quote: "TWD", rate: 0.21 },
      { base: "USD", quote: "TWD", rate: 32 },
    ]);
  });
});

describe("applyRateEdits", () => {
  const JPY = { base: "JPY", quote: "TWD", rate: 0.2 };
  const USD = { base: "USD", quote: "TWD", rate: 32 };

  it("drops a deleted rate, in either direction", () => {
    expect(applyRateEdits([JPY, USD], { put: [], remove: ["JPY"] }, "TWD")).toEqual([USD]);
    expect(
      applyRateEdits(
        [{ base: "TWD", quote: "USD", rate: 0.03 }],
        { put: [], remove: ["USD"] },
        "TWD",
      ),
    ).toEqual([]);
  });

  it("replaces a changed rate and adds a new one", () => {
    expect(
      applyRateEdits(
        [JPY],
        {
          put: [
            { base: "JPY", rate: 0.21 },
            { base: "USD", rate: 31 },
          ],
          remove: [],
        },
        "TWD",
      ),
    ).toEqual([
      { ...JPY, rate: 0.21 },
      { ...USD, rate: 31 },
    ]);
  });
});
