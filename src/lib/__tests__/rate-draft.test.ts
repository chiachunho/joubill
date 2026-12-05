import { describe, expect, it } from "vitest";

import {
  autoRows,
  type DraftRow,
  existingLegend,
  existingOptions,
  existingOptionText,
  existingToSend,
  keptRates,
  rowsForModeSwitch,
  shownChoice,
  listedRates,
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

describe("existingOptions", () => {
  it("offers all three only when there are both kinds of old record", () => {
    expect(existingOptions({ auto: 9, pinned: 3 })).toEqual(["keep", "auto", "all"]);
  });

  it("merges 「沒填匯率的改用」 into 「全部改用」 when only one kind exists", () => {
    expect(existingOptions({ auto: 9, pinned: 0 })).toEqual(["keep", "all"]);
    // Every record has its own rate: today's box never showed, so nothing could be changed in bulk.
    expect(existingOptions({ auto: 0, pinned: 3 })).toEqual(["keep", "all"]);
  });

  it("asks nothing when the currency has no old records", () => {
    expect(existingOptions({ auto: 0, pinned: 0 })).toEqual([]);
  });
});

describe("shownChoice", () => {
  it("shows 「全部改用」 for a pick of 「沒填匯率的改用」 that is no longer offered", () => {
    expect(shownChoice("auto", { auto: 9, pinned: 0 })).toBe("all");
    expect(shownChoice("auto", { auto: 9, pinned: 3 })).toBe("auto");
  });
});

describe("existingToSend", () => {
  const both = { auto: 9, pinned: 3 };

  it("sends the pick", () => {
    expect(existingToSend({ choice: "keep", counts: both, rewritesAll: false })).toBe("keep");
    expect(existingToSend({ choice: "auto", counts: both, rewritesAll: false })).toBe("auto");
    expect(existingToSend({ choice: "all", counts: both, rewritesAll: false })).toBe("all");
  });

  it("sends auto when every record is re-converted anyway, or the counts aren't known", () => {
    expect(existingToSend({ choice: "keep", counts: both, rewritesAll: true })).toBe("auto");
    expect(existingToSend({ choice: "all", counts: undefined, rewritesAll: false })).toBe("auto");
  });

  it("does not lock or clear when there is nothing to lock or clear", () => {
    expect(
      existingToSend({ choice: "keep", counts: { auto: 0, pinned: 3 }, rewritesAll: false }),
    ).toBe("auto");
    expect(
      existingToSend({ choice: "all", counts: { auto: 9, pinned: 0 }, rewritesAll: false }),
    ).toBe("auto");
  });

  it("sends what the box shows when the counts changed after the pick", () => {
    // 「沒填匯率的改用」 picked, then every old record turned out to have its own rate: the box
    // now reads 「全部改用」, so the rates are cleared.
    expect(
      existingToSend({ choice: "auto", counts: { auto: 0, pinned: 3 }, rewritesAll: false }),
    ).toBe("all");
  });
});

describe("existingOptionText", () => {
  const put = { kind: "put", base: "JPY", rate: 0.22 } as const;
  const del = { kind: "delete", base: "KRW", savedRate: 0.024 } as const;

  it("names each option by its result", () => {
    const c = { auto: 9, pinned: 3 };
    expect(existingOptionText(put, c, "keep")).toEqual({
      label: "維持現在的匯率",
      hint: "沒填匯率的 9 筆固定在現在的匯率，之後再改 JPY 匯率也不會跟著變。",
    });
    expect(existingOptionText(put, c, "auto")).toEqual({
      label: "沒填匯率的 9 筆改用 0.22",
      hint: "自己填過匯率的 3 筆照舊。",
    });
    expect(existingOptionText(put, c, "all")).toEqual({
      label: "全部 12 筆改用 0.22",
      hint: "3 筆自己填的匯率會清掉，動態紀錄查得到原本的數字。",
    });
  });

  it("says 當天市場匯率 for a deleted rate", () => {
    expect(existingOptionText(del, { auto: 2, pinned: 0 }, "all")).toEqual({
      label: "全部 2 筆改用當天市場匯率",
      hint: "每筆照它那天的市場匯率換算。",
    });
  });

  it("says the records keep their own rate when every one has one", () => {
    expect(existingOptionText(put, { auto: 0, pinned: 3 }, "keep").hint).toBe(
      "3 筆都是自己填的匯率，照舊。",
    );
  });

  it("heads each currency with the change", () => {
    expect(existingLegend(put)).toBe("JPY 改成 0.22");
    expect(existingLegend(del)).toBe("KRW 刪除自訂匯率");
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

  it("says how many records' own rates are cleared, and nothing about them when none", () => {
    expect(settlementCurrencyChangeHint("TWD", "USD", "merged", 3)).toContain(
      "3 筆紀錄自己填的匯率會清除",
    );
    expect(settlementCurrencyChangeHint("TWD", "USD")).not.toContain("自己填");
    // Nothing comes back on a later change back any more.
    expect(settlementCurrencyChangeHint("TWD", "USD")).not.toContain("恢復");
  });
});

describe("switching back to 合併換算", () => {
  const rows = rowsFromRates(
    [
      { id: 1, base: "JPY", quote: "TWD", rate: 0.22, updatedAt: "", recordCount: 3 },
      { id: 2, base: "KRW", quote: "TWD", rate: 0.024, updatedAt: "", recordCount: 0 },
    ],
    "TWD",
  );

  it("strikes every saved rate, and brings them back on the way back", () => {
    const struck = rowsForModeSwitch(rows, true);
    expect(struck.map((r) => r.removed)).toEqual([true, true]);
    expect(rowsForModeSwitch(struck, false).map((r) => r.removed)).toEqual([false, false]);
  });

  it("keeps only the rows not struck, as the field shows them", () => {
    const struck = rowsForModeSwitch(rows, true);
    expect(keptRates(struck)).toEqual([]);
    const restored = struck.map((r) => (r.base === "JPY" ? { ...r, removed: false } : r));
    expect(keptRates(restored)).toEqual([{ base: "JPY", rate: 0.22 }]);
    const emptied = restored.map((r) =>
      r.base === "JPY" ? { ...r, input: "", fallback: "0.21" } : r,
    );
    expect(keptRates(emptied)).toEqual([{ base: "JPY", rate: 0.21 }]);
  });
});
