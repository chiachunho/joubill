import { describe, expect, it } from "vitest";

import {
  archiveCountsText,
  archivePeriodText,
  archivePickerSubline,
  archiveSubline,
  defaultArchiveName,
} from "@/lib/archive-text";
import { ARCHIVE_NAME_MAX } from "@/lib/zod";

describe("archive-text", () => {
  it("leaves out kinds there are none of", () => {
    expect(archiveCountsText({ expense: 41, settlement: 5, refund: 2 })).toBe(
      "支出 41 · 還款 5 · 退稅 2",
    );
    expect(archiveCountsText({ expense: 3, settlement: 0, refund: 0 })).toBe("支出 3");
  });

  it("drops the end's year within one year, and writes one day as one day", () => {
    expect(archivePeriodText("2026-03-01", "2026-05-31")).toBe("2026/03/01 – 05/31");
    expect(archivePeriodText("2025-12-28", "2026-01-03")).toBe("2025/12/28 – 2026/01/03");
    expect(archivePeriodText("2026-03-01", "2026-03-01")).toBe("2026/03/01");
  });

  it("names an archive after the group and its period", () => {
    const name = (from: string, to: string) => defaultArchiveName("東京 2026", { from, to });
    expect(name("2026-03-01", "2026-03-12")).toBe("東京 2026（03/01–03/12）");
    expect(name("2026-03-13", "2026-03-13")).toBe("東京 2026（03/13）");
    expect(name("2025-12-28", "2026-01-03")).toBe("東京 2026（2025/12/28–2026/01/03）");
  });

  it("shortens a long group name so the default still fits an archive name", () => {
    const long = "很長的群組名稱".repeat(10);
    const named = defaultArchiveName(long, { from: "2026-03-01", to: "2026-03-12" });
    expect(named.length).toBeLessThanOrEqual(ARCHIVE_NAME_MAX);
    const emoji = defaultArchiveName("🍣".repeat(30), { from: "2026-03-01", to: "2026-03-12" });
    expect(emoji.length).toBeLessThanOrEqual(ARCHIVE_NAME_MAX);
    expect(emoji).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(named.endsWith("…（03/01–03/12）")).toBe(true);
  });

  it("lists an archive with its currency, and picks it with the currency only when it differs", () => {
    const a = {
      recordCount: 48,
      fromDay: "2026-03-01",
      toDay: "2026-05-31",
      settlementCurrency: "TWD",
    };
    expect(archiveSubline(a)).toBe("48 筆 · 2026/03/01 – 05/31 · TWD");
    expect(archivePickerSubline(a, "TWD")).toBe("2026/03/01 – 05/31 · 48 筆");
    expect(archivePickerSubline(a, "JPY")).toBe("2026/03/01 – 05/31 · 48 筆 · TWD");
  });
});
