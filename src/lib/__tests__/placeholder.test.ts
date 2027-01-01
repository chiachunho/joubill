import { describe, expect, it } from "vitest";

import {
  addMemberNames,
  isDuplicateName,
  MEMBER_NAMES_MAX,
  memberNamesSchema,
  nameKey,
  placeholderNameSchema,
} from "../placeholder";

describe("placeholderNameSchema", () => {
  it("trims and collapses whitespace", () => {
    expect(placeholderNameSchema.parse("  小   明 ")).toBe("小 明");
  });
  it("rejects empty and over-long names", () => {
    expect(placeholderNameSchema.safeParse("   ").success).toBe(false);
    expect(placeholderNameSchema.safeParse("x".repeat(31)).success).toBe(false);
  });
});

describe("isDuplicateName", () => {
  const members = [
    { id: 1, displayName: null, firstName: "Amy", lastName: "Lee" },
    { id: 2, displayName: null, firstName: "小明", lastName: null },
  ];
  it("ignores case and spacing", () => {
    expect(nameKey(" AMY  lee")).toBe("amy lee");
    expect(isDuplicateName("amy lee", members)).toBe(true);
  });
  it("lets a rename keep its own name", () => {
    expect(isDuplicateName("小明", members, 2)).toBe(false);
    expect(isDuplicateName("小明", members, 1)).toBe(true);
  });
  it("compares against the name a member chose, not their provider name", () => {
    const chosen = [{ id: 3, displayName: "阿華", firstName: "Hua Chen", lastName: null }];
    expect(isDuplicateName("阿華", chosen)).toBe(true);
    expect(isDuplicateName("Hua Chen", chosen)).toBe(false);
  });
  it("accepts a new name", () => {
    expect(isDuplicateName("阿華", members)).toBe(false);
  });
});

describe("addMemberNames", () => {
  const error = (names: string[], typed: string) => {
    const result = addMemberNames(names, typed);
    return result.ok ? null : result.error;
  };

  it("splits a typed or pasted list, keeping the spaces inside a name", () => {
    expect(addMemberNames(["小明"], "阿華、 Amy  Lee ,大文，Kelly\r\n阿德、")).toEqual({
      ok: true,
      names: ["小明", "阿華", "Amy Lee", "大文", "Kelly", "阿德"],
    });
  });

  it("changes nothing for blank text", () => {
    expect(addMemberNames(["小明"], "  、 ")).toEqual({ ok: true, names: ["小明"] });
  });

  it("names the one that is already there, whether in the list or in the same text", () => {
    expect(error(["Kelly"], "阿華、kelly")).toBe("「kelly」已經在名單裡");
    expect(error([], "阿華、阿華")).toBe("「阿華」已經在名單裡");
  });

  it("rejects a name that is too long and a list that is too long", () => {
    expect(error([], `阿華、${"x".repeat(31)}`)).toBe("名字太長");
    const full = Array.from({ length: MEMBER_NAMES_MAX }, (_, i) => `n${i}`);
    expect(addMemberNames(full.slice(1), "n0").ok).toBe(true);
    expect(error(full, "阿華")).toBe(`一次最多加 ${MEMBER_NAMES_MAX} 位`);
  });
});

describe("memberNamesSchema", () => {
  it("tidies each name and refuses two that read the same", () => {
    expect(memberNamesSchema.parse([" 小   明 ", "阿華"])).toEqual(["小 明", "阿華"]);
    expect(memberNamesSchema.safeParse(["Amy", "AMY "]).success).toBe(false);
  });
});
