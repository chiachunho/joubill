import { describe, expect, it } from "vitest";

import { formatArchivedNotice, formatArchivesMergedNotice } from "@/lib/archive-notice-text";
import { formatArchivedLine } from "@/lib/record-notice";

describe("archive chat notices", () => {
  it("says in one line who archived how many, and the archive's name", () => {
    const text = formatArchivedNotice({
      actor: { name: "小明", telegramId: 42 },
      name: "東京 2026（03/01–03/12）",
      count: 48,
    });
    expect(text).toBe(
      '<a href="tg://user?id=42">小明</a> 封存了 <b>48 筆</b>：東京 2026（03/01–03/12）',
    );
    expect(
      formatArchivedNotice({ actor: { name: "<a>", telegramId: null }, name: "A&B", count: 1 }),
    ).toBe("&lt;a&gt; 封存了 <b>1 筆</b>：A&amp;B");
  });

  it("says what was merged into what, and the size and period after", () => {
    const text = formatArchivesMergedNotice({
      actor: { name: "小美", telegramId: null },
      fromName: "東京 2026（03/13 補記）",
      intoName: "東京 2026（03/01–03/12）",
      count: 51,
      fromDay: "2026-03-01",
      toDay: "2026-03-13",
    });
    expect(text).toBe(
      "小美 把「東京 2026（03/13 補記）」併進「東京 2026（03/01–03/12）」\n現在共 51 筆 · 2026/03/01 – 03/13",
    );
  });

  it("escapes names, which people type", () => {
    expect(
      formatArchivesMergedNotice({
        actor: { name: "<a>", telegramId: null },
        fromName: "A&B",
        intoName: "<i>",
        count: 3,
        fromDay: "2026-03-01",
        toDay: "2026-03-01",
      }),
    ).toBe("&lt;a&gt; 把「A&amp;B」併進「&lt;i&gt;」\n現在共 3 筆 · 2026/03/01");
    expect(formatArchivedLine("<x>")).toBe("<i>已封存在「&lt;x&gt;」，不能再修改</i>");
  });
});
