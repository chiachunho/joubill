import { describe, expect, it } from "vitest";

import { formatArchivedNotice, formatArchivesMergedNotice } from "@/lib/archive-notice-text";
import { formatArchivedLine } from "@/lib/record-notice";

describe("archive chat notices", () => {
  it("names who archived what, and the period when the name isn't it", () => {
    const text = formatArchivedNotice({
      actorName: "小明",
      name: "東京之旅",
      count: 48,
      fromDay: "2026-03-01",
      toDay: "2026-05-31",
    });
    expect(text).toContain("<b>小明</b> 封存了 48 筆紀錄：「東京之旅」（2026/03/01 – 2026/05/31）");
    expect(text).toContain("不能再修改");
  });

  it("doesn't repeat the period when the archive is named after it", () => {
    const text = formatArchivedNotice({
      actorName: "小明",
      name: "2026/03/01 – 2026/05/31",
      count: 2,
      fromDay: "2026-03-01",
      toDay: "2026-05-31",
    });
    expect(text).toContain("封存了 2 筆紀錄：「2026/03/01 – 2026/05/31」\n");
  });

  it("escapes names, which people type", () => {
    expect(
      formatArchivesMergedNotice({ actorName: "<a>", fromName: "A&B", intoName: "<i>", count: 3 }),
    ).toBe("<b>&lt;a&gt;</b> 把「A&amp;B」合併進「&lt;i&gt;」，共 3 筆紀錄");
    expect(formatArchivedLine("<x>")).toBe("<i>已封存在「&lt;x&gt;」，不能再修改</i>");
  });
});
