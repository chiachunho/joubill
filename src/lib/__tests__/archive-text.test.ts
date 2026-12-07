import { describe, expect, it } from "vitest";

import { archiveCountsText, archivePeriodText, archiveSubline } from "@/lib/archive-text";

describe("archive-text", () => {
  it("leaves out kinds there are none of", () => {
    expect(archiveCountsText({ expense: 41, settlement: 5, refund: 2 })).toBe(
      "支出 41 · 還款 5 · 退稅 2",
    );
    expect(archiveCountsText({ expense: 3, settlement: 0, refund: 0 })).toBe("支出 3");
  });

  it("writes one day when the period is one day", () => {
    expect(archivePeriodText("2026-03-01", "2026-05-31")).toBe("2026/03/01 – 2026/05/31");
    expect(archivePeriodText("2026-03-01", "2026-03-01")).toBe("2026/03/01");
  });

  it("adds the currency only when it is not the group's", () => {
    const a = {
      recordCount: 48,
      fromDay: "2026-03-01",
      toDay: "2026-05-31",
      settlementCurrency: "TWD",
    };
    expect(archiveSubline(a, "TWD")).toBe("48 筆 · 2026/03/01 – 2026/05/31");
    expect(archiveSubline(a, "JPY")).toBe("48 筆 · 2026/03/01 – 2026/05/31 · TWD");
  });
});
