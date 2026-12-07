import { describe, expect, it } from "vitest";

import { CURRENCY_SYMBOLS, currencySymbol, fmtGrouped, formatMoney, n, splitEqual } from "../money";
import { parseAddMessage } from "../parseAdd";
import { SUPPORTED_CURRENCIES } from "../zod";

describe("splitEqual", () => {
  it("divides evenly when it can", () => {
    expect(splitEqual(30, 3)).toEqual([10, 10, 10]);
    expect(splitEqual(100, 4)).toEqual([25, 25, 25, 25]);
  });

  it("spreads the remainder over the first shares (cent-precise)", () => {
    expect(splitEqual(10, 3)).toEqual([3.34, 3.33, 3.33]);
    expect(splitEqual(100, 3)).toEqual([33.34, 33.33, 33.33]);
  });

  it("always sums back to the original amount", () => {
    for (const [amount, count] of [
      [10, 3],
      [100, 7],
      [0.1, 3],
      [999.99, 11],
      [1, 6],
    ] as const) {
      const shares = splitEqual(amount, count);
      const sum = shares.reduce((s, x) => s + x, 0);
      expect(Math.round(sum * 100)).toBe(Math.round(amount * 100));
    }
  });

  it("handles a single participant", () => {
    expect(splitEqual(42.5, 1)).toEqual([42.5]);
  });

  it("throws on non-positive count", () => {
    expect(() => splitEqual(10, 0)).toThrow();
    expect(() => splitEqual(10, -1)).toThrow();
  });
});

describe("fmtGrouped", () => {
  it("omits decimals for whole numbers and groups thousands", () => {
    expect(fmtGrouped(300)).toBe("300");
    expect(fmtGrouped(0)).toBe("0");
    expect(fmtGrouped(5200)).toBe("5,200");
  });

  it("shows 2 dp otherwise", () => {
    expect(fmtGrouped(33.33)).toBe("33.33");
    expect(fmtGrouped(1800.5)).toBe("1,800.50");
  });

  it("rounds to cents before deciding, so float noise doesn't add .00", () => {
    expect(fmtGrouped(0.1 + 0.2 + 1102.7)).toBe("1,103");
    expect(fmtGrouped(-0.004)).toBe("0");
  });
});

describe("formatMoney", () => {
  it("puts the symbol before the amount", () => {
    expect(formatMoney(1234.5, "TWD")).toBe("NT$1,234.50");
    expect(formatMoney(3000, "JPY")).toBe("¥3,000");
    expect(formatMoney(88, "CNY")).toBe("CN¥88");
  });

  it("keeps the decimals of every currency the same way", () => {
    // Shares are split in cents whatever the currency; ¥333 would not add up.
    expect(formatMoney(333.34, "JPY")).toBe("¥333.34");
  });

  it("writes a minus before the symbol", () => {
    expect(formatMoney(-33.5, "USD")).toBe("-US$33.50");
  });

  it("adds a + only when signed, and never signs zero", () => {
    expect(formatMoney(1200, "TWD")).toBe("NT$1,200");
    expect(formatMoney(1200, "TWD", { signed: true })).toBe("+NT$1,200");
    expect(formatMoney(0, "JPY", { signed: true })).toBe("¥0");
    expect(formatMoney(-0.001, "TWD")).toBe("NT$0");
  });

  it("writes an unknown code out in full", () => {
    expect(currencySymbol("XYZ")).toBe("XYZ ");
    expect(formatMoney(5, "XYZ")).toBe("XYZ 5");
  });

  it("has a distinct symbol for every supported currency", () => {
    const symbols = SUPPORTED_CURRENCIES.map((c) => CURRENCY_SYMBOLS[c]);
    expect(new Set(symbols).size).toBe(SUPPORTED_CURRENCIES.length);
  });

  it("prints amounts that /add reads back as the same currency and amount", () => {
    for (const currency of SUPPORTED_CURRENCIES) {
      for (const amount of [5, 1234.5, 12000]) {
        const parsed = parseAddMessage(`/add ${formatMoney(amount, currency)} 晚餐`);
        expect(parsed, `${currency} ${amount}`).toMatchObject({ amount, currency });
      }
    }
  });
});

describe("n", () => {
  it("parses Drizzle numeric strings", () => {
    expect(n("123.45")).toBe(123.45);
  });

  it("passes numbers through", () => {
    expect(n(67.8)).toBe(67.8);
  });
});
