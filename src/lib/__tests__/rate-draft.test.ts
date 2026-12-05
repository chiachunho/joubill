import { describe, expect, it } from "vitest";

import {
  askedGroups,
  autoRows,
  choicesFromExisting,
  type DraftRow,
  groupTitle,
  keptRates,
  listedRates,
  type OldRateQuestion,
  oldRecordOptionText,
  oldRecordsToSend,
  parseRate,
  pickableCurrencies,
  planRateChanges,
  questionLegend,
  questionsForChanges,
  questionsForSwitchBack,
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

describe("old-record questions (issue #208)", () => {
  const change: OldRateQuestion = { base: "JPY", from: 0.21, to: 0.22, switchBack: false };
  const added: OldRateQuestion = { base: "JPY", from: null, to: 0.22, switchBack: false };
  const deleted: OldRateQuestion = { base: "KRW", from: 0.024, to: null, switchBack: false };
  const kept: OldRateQuestion = { base: "JPY", from: 0.21, to: 0.21, switchBack: true };
  const dropped: OldRateQuestion = { base: "KRW", from: 0.024, to: null, switchBack: true };

  it("reads each question from the list", () => {
    const rows = [saved("JPY", 0.21, "0.22"), saved("KRW", 0.024), saved("USD", 31)];
    const struck = rows.map((r) => (r.base === "KRW" ? { ...r, removed: true } : r));
    const added = [
      ...struck,
      { key: "new-1", base: "EUR", input: "35", saved: null, removed: false },
    ];
    expect(questionsForChanges(planRateChanges(added).changes, added)).toEqual([
      { base: "JPY", from: 0.21, to: 0.22, switchBack: false },
      { base: "KRW", from: 0.024, to: null, switchBack: false },
      { base: "EUR", from: null, to: 35, switchBack: false },
    ]);
  });

  it("asks one question per foreign currency with records on a switch back", () => {
    const rows = [saved("JPY", 0.21), { ...saved("KRW", 0.024), removed: true }];
    expect(
      questionsForSwitchBack({
        rows,
        recordCounts: { TWD: 4, KRW: 2, JPY: 3, USD: 0 },
        settlementCurrency: "TWD",
      }),
    ).toEqual([
      { base: "JPY", from: 0.21, to: 0.21, switchBack: true },
      { base: "KRW", from: 0.024, to: null, switchBack: true },
    ]);
  });

  it("asks only about a group that has records and something to change", () => {
    expect(askedGroups(change, { auto: 2, pinned: 1 })).toEqual({ followers: true, pinned: true });
    expect(askedGroups(change, { auto: 0, pinned: 1 })).toEqual({ followers: false, pinned: true });
    // A rate kept as it is on a switch back: the followers go on using it.
    expect(askedGroups(kept, { auto: 6, pinned: 2 })).toEqual({ followers: false, pinned: true });
  });

  it("sends what each group does, and the save's own rule for a group not asked", () => {
    const keep = { followers: "keep", pinned: "keep" } as const;
    expect(oldRecordsToSend(change, { auto: 2, pinned: 1 }, keep)).toEqual(keep);
    expect(oldRecordsToSend(change, { auto: 0, pinned: 0 }, keep)).toEqual({
      followers: "change",
      pinned: "keep",
    });
    expect(oldRecordsToSend(kept, { auto: 6, pinned: 0 }, keep)).toEqual({
      followers: "change",
      pinned: "change",
    });
    expect(
      oldRecordsToSend(change, { auto: 2, pinned: 1 }, { followers: "keep", pinned: "change" }),
    ).toEqual({ followers: "keep", pinned: "change" });
  });

  it("maps the older single choice onto the two groups", () => {
    expect(choicesFromExisting("keep")).toEqual({ followers: "keep", pinned: "keep" });
    expect(choicesFromExisting("auto")).toEqual({ followers: "change", pinned: "keep" });
    expect(choicesFromExisting("all")).toEqual({ followers: "change", pinned: "change" });
  });

  it("heads each currency with the rate before and after", () => {
    expect(questionLegend(change)).toBe("JPY 0.21 → 0.22");
    expect(questionLegend(added)).toBe("JPY 當天市場匯率 → 0.22");
    expect(questionLegend(deleted)).toBe("KRW 刪除自訂匯率 0.024");
    expect(questionLegend(kept)).toBe("JPY 0.21 留著");
  });

  it("names the groups by what they use now", () => {
    expect(groupTitle(change, "followers")).toBe("跟著群組匯率的");
    expect(groupTitle(added, "followers")).toBe("用市場匯率的");
    expect(groupTitle(change, "pinned")).toBe("自己填過匯率的");
    expect(groupTitle(kept, "pinned")).toBe("自己填過匯率的（保留各幣別時暫停）");
  });

  it("writes the old rate into 「不變」 and the new one into 「改用」", () => {
    const c = { auto: 2, pinned: 1 };
    expect(oldRecordOptionText(change, c, "followers", "keep")).toEqual({
      label: "不變，固定在 0.21",
      hint: "之後再改 JPY 匯率，這 2 筆也不會跟著變。",
    });
    expect(oldRecordOptionText(change, c, "followers", "change")).toEqual({
      label: "改用 0.22",
      hint: "之後再改 JPY 匯率，會繼續跟著變。",
    });
    expect(oldRecordOptionText(added, c, "followers", "keep").label).toBe(
      "不變，固定在各自那天的市場匯率",
    );
    expect(oldRecordOptionText(deleted, c, "followers", "change")).toEqual({
      label: "改用當天市場匯率",
      hint: "每筆照它那天的市場匯率換算。",
    });
    expect(oldRecordOptionText(change, c, "pinned", "keep")).toEqual({
      label: "不變，照紀錄上的匯率",
    });
    expect(oldRecordOptionText(change, c, "pinned", "change")).toEqual({
      label: "改用 0.22",
      hint: "紀錄上的匯率會清掉，動態紀錄查得到原本的數字。",
    });
  });

  it("offers the paused own rates back on a switch back", () => {
    const c = { auto: 3, pinned: 1 };
    expect(oldRecordOptionText(kept, c, "pinned", "keep")).toEqual({
      label: "不變，繼續用 0.21",
      hint: "紀錄上原本填的匯率會清掉，動態紀錄查得到原本的數字。",
    });
    expect(oldRecordOptionText(dropped, c, "pinned", "keep")).toEqual({
      label: "不變，固定在 0.024",
      hint: "紀錄上原本填的匯率會換成 0.024，動態紀錄查得到原本的數字。",
    });
    expect(oldRecordOptionText(dropped, c, "pinned", "change").label).toBe("恢復紀錄上的匯率");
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

  it("keeps only the rows not struck, as the field shows them", () => {
    const struck = rows.map((r) => ({ ...r, removed: true }));
    expect(keptRates(struck)).toEqual([]);
    const restored = struck.map((r) => (r.base === "JPY" ? { ...r, removed: false } : r));
    expect(keptRates(restored)).toEqual([{ base: "JPY", rate: 0.22 }]);
    const emptied = restored.map((r) =>
      r.base === "JPY" ? { ...r, input: "", fallback: "0.21" } : r,
    );
    expect(keptRates(emptied)).toEqual([{ base: "JPY", rate: 0.21 }]);
  });
});
