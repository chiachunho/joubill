import { describe, expect, it } from "vitest";

import { recordSections } from "@/lib/record-sections";

const rec = (spentAt: string, id: number) => ({ id, spentAt });

describe("recordSections", () => {
  it("keeps a month whose days are all at or under the threshold as one section", () => {
    const s = recordSections(
      [rec("2026-11-26", 1), rec("2026-11-26", 2), rec("2026-11-19", 3), rec("2026-10-01", 4)],
      2,
    );
    expect(s.map((x) => [x.key, x.label, x.byDay, x.records.map((r) => r.id)])).toEqual([
      ["2026-11", "2026/11", false, [1, 2, 3]],
      ["2026-10", "2026/10", false, [4]],
    ]);
  });

  it("splits the whole month into days when one day is over the threshold", () => {
    const s = recordSections(
      [
        rec("2026-11-26", 1),
        rec("2026-11-26", 2),
        rec("2026-11-26", 3),
        rec("2026-11-19", 4),
        rec("2026-10-01", 5),
        rec("2026-10-01", 6),
      ],
      2,
    );
    expect(s.map((x) => [x.key, x.label, x.byDay, x.records.map((r) => r.id)])).toEqual([
      ["2026-11-26", "2026/11/26", true, [1, 2, 3]],
      ["2026-11-19", "2026/11/19", true, [4]],
      ["2026-10", "2026/10", false, [5, 6]],
    ]);
  });

  it("keeps the same month apart across years", () => {
    const s = recordSections([rec("2026-11-01", 1), rec("2025-11-01", 2)], 5);
    expect(s.map((x) => x.key)).toEqual(["2026-11", "2025-11"]);
  });
});
