import { describe, expect, it } from "vitest";

import {
  autoRows,
  type DraftRow,
  impactLabel,
  listedRates,
  locksExisting,
  parseRate,
  pickableCurrencies,
  planRateChanges,
  rowsFromRates,
  settlementCurrencyChangeHint,
  switchRates,
} from "@/lib/rate-draft";

const saved = (base: string, rate: number, input = String(rate)): DraftRow => ({
  key: `saved-${base}`,
  base,
  input,
  saved: { base, rate },
  removed: false,
});

describe("rowsFromRates", () => {
  it("lists only the rates that convert into the given currency", () => {
    const rows = rowsFromRates(
      [
        { id: 1, base: "JPY", quote: "TWD", rate: 0.22, updatedAt: "", recordCount: 0 },
        { id: 2, base: "JPY", quote: "USD", rate: 0.0067, updatedAt: "", recordCount: 0 },
      ],
      "TWD",
    );
    expect(rows.map((r) => [r.base, r.input])).toEqual([["JPY", "0.22"]]);
  });

  it("keeps a precise stored rate as it is, so an untouched row is not a change", () => {
    const rows = rowsFromRates(
      [{ id: 3, base: "KRW", quote: "TWD", rate: 0.0234567891, updatedAt: "", recordCount: 0 }],
      "TWD",
    );
    expect(rows[0].input).toBe("0.0234567891");
    expect(planRateChanges(rows)).toEqual({ changes: [], invalid: false });
  });
});

describe("parseRate", () => {
  it("accepts only a positive number", () => {
    expect(parseRate(" 0.22 ")).toBe(0.22);
    expect(parseRate("")).toBeNull();
    expect(parseRate("0")).toBeNull();
    expect(parseRate("-1")).toBeNull();
    expect(parseRate("abc")).toBeNull();
    // Above what the server accepts: 儲存 stays disabled rather than failing with a 400.
    expect(parseRate("2000000000")).toBeNull();
  });
});

describe("planRateChanges", () => {
  it("sends nothing for rows left as they were, however the number is written", () => {
    expect(planRateChanges([saved("JPY", 0.22, "0.220")])).toEqual({ changes: [], invalid: false });
  });

  it("puts a changed rate and deletes a removed one", () => {
    const { changes } = planRateChanges([
      saved("JPY", 0.22, "0.23"),
      { ...saved("KRW", 0.024), removed: true },
    ]);
    expect(changes).toEqual([
      { kind: "put", base: "JPY", rate: 0.23 },
      { kind: "delete", base: "KRW", savedRate: 0.024 },
    ]);
  });

  it("puts an added row once a currency is picked, and ignores one without", () => {
    const added = (base: string, input: string): DraftRow => ({
      key: `new-${base}`,
      base,
      input,
      saved: null,
      removed: false,
    });
    expect(planRateChanges([added("", ""), added("EUR", "35")]).changes).toEqual([
      { kind: "put", base: "EUR", rate: 35 },
    ]);
  });

  it("marks the plan invalid while a rate field holds no positive number", () => {
    expect(planRateChanges([saved("JPY", 0.22, "")]).invalid).toBe(true);
    expect(planRateChanges([saved("JPY", 0.22, "abc")]).invalid).toBe(true);
  });

  it("saves an empty field as today's market rate, as leaving it would", () => {
    expect(planRateChanges([{ ...saved("JPY", 0.22, ""), fallback: "0.2087" }])).toEqual({
      changes: [{ kind: "put", base: "JPY", rate: 0.2087 }],
      invalid: false,
    });
  });
});

describe("pickableCurrencies", () => {
  it("leaves out the settlement currency and the ones already listed", () => {
    const rows = [saved("JPY", 0.22)];
    expect(pickableCurrencies(["TWD", "JPY", "EUR"], rows, "TWD", "")).toEqual(["EUR"]);
    // A row's own pick stays offered to it.
    expect(pickableCurrencies(["TWD", "JPY", "EUR"], rows, "TWD", "JPY")).toEqual(["JPY", "EUR"]);
  });
});

describe("impactLabel", () => {
  it("says what the old records would do", () => {
    expect(impactLabel({ kind: "put", base: "JPY", rate: 0.22 }, 9)).toBe("JPY 的 9 筆也改用 0.22");
    expect(impactLabel({ kind: "delete", base: "KRW", savedRate: 0.024 }, 2)).toBe(
      "KRW 的 2 筆也改回市場匯率",
    );
  });
});

describe("locksExisting", () => {
  it("locks old records unless the box is ticked", () => {
    expect(locksExisting({ applyToOld: false, affected: 9, currencyChanging: false })).toBe(true);
    expect(locksExisting({ applyToOld: true, affected: 9, currencyChanging: false })).toBe(false);
  });

  it("locks nothing when no record is affected, or the settlement currency is changing", () => {
    expect(locksExisting({ applyToOld: false, affected: 0, currencyChanging: false })).toBe(false);
    expect(locksExisting({ applyToOld: false, affected: 9, currencyChanging: true })).toBe(false);
  });
});

describe("switching to 保留各幣別", () => {
  const saved = rowsFromRates(
    [{ id: 1, base: "KRW", quote: "TWD", rate: 0.024, updatedAt: "", recordCount: 0 }],
    "TWD",
  );
  const newRates = [
    { base: "JPY", quote: "TWD", rate: 0.20871234 },
    { base: "KRW", quote: "TWD", rate: 0.023 },
  ];

  it("adds a row for each currency the preview fills, unless one is listed", () => {
    const added = autoRows(saved, newRates, "TWD");
    expect(added).toEqual([
      expect.objectContaining({ base: "JPY", input: "", auto: true, fallback: "0.20871234" }),
    ]);
  });

  it("leaves an added row that stayed empty to the server, and sends a typed one", () => {
    const rows = [...saved, ...autoRows(saved, newRates, "TWD")];
    const { changes } = planRateChanges(rows);
    expect(switchRates(rows, changes)).toEqual([]);

    const typed = rows.map((r) => (r.base === "JPY" ? { ...r, input: "0.21" } : r));
    expect(switchRates(typed, planRateChanges(typed).changes)).toEqual([
      { base: "JPY", rate: 0.21 },
    ]);
  });

  it("lists the rate each currency will use, typed or not", () => {
    const rows = [...saved, ...autoRows(saved, newRates, "TWD")];
    expect(listedRates(rows)).toEqual([
      { base: "KRW", rate: "0.024" },
      { base: "JPY", rate: "0.20871234" },
    ]);
  });
});

describe("settlementCurrencyChangeHint", () => {
  it("says records fall back to each day's market rate under 合併換算", () => {
    expect(settlementCurrencyChangeHint("TWD", "USD")).toContain("紀錄當天的市場匯率");
  });

  it("says each foreign currency gets today's market rate under 保留各幣別", () => {
    const hint = settlementCurrencyChangeHint("TWD", "USD", "per_currency");
    expect(hint).toContain("今天的市場匯率");
    expect(hint).not.toContain("紀錄當天");
  });
});
