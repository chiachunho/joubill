import { describe, expect, it } from "vitest";

import {
  activeFilterCount,
  dateFilterLabel,
  dateFilterRange,
  EMPTY_FILTER,
  type ExpenseFilter,
  type ExpenseListQuery,
  filterQueryString,
  filterToParams,
  groupPathWithListFilter,
  parseFilterParams,
  parseFilterParamsLenient,
  summaryTotalText,
  toggleValue,
  withListFilter,
} from "@/lib/expense-filter";

const full: ExpenseFilter = {
  date: { kind: "range", from: "2026-12-02", to: "2026-12-04" },
  payers: [12, 3],
  sharers: [7],
  currencies: ["TWD", "JPY"],
  types: ["refund", "expense"],
  note: "yes",
};

function parse(qs: string) {
  return parseFilterParams(new URLSearchParams(qs));
}

describe("expense filter params", () => {
  it("round-trips every dimension and 只看我的", () => {
    const q: ExpenseListQuery = { filter: full, involvesMe: true };
    const r = parse(filterQueryString(q));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.query.involvesMe).toBe(true);
    expect(r.query.filter).toEqual({
      ...full,
      payers: [3, 12],
      currencies: ["JPY", "TWD"],
      types: ["expense", "refund"],
    });
  });

  it("round-trips a preset and open-ended ranges", () => {
    for (const date of [
      { kind: "preset", preset: "last_month" },
      { kind: "range", from: "2026-01-01", to: null },
      { kind: "range", from: null, to: "2026-01-31" },
    ] as const) {
      const r = parse(filterQueryString({ filter: { ...EMPTY_FILTER, date }, involvesMe: false }));
      expect(r.ok && r.query.filter.date).toEqual(date);
    }
  });

  it("writes the same string for the same filter, whatever the order picked", () => {
    const a = filterQueryString({ filter: full, involvesMe: false });
    const b = filterQueryString({
      filter: {
        ...full,
        payers: [3, 12],
        currencies: ["JPY", "TWD"],
        types: ["expense", "refund"],
      },
      involvesMe: false,
    });
    expect(a).toBe(b);
  });

  it("writes nothing for no filter", () => {
    expect(filterQueryString({ filter: EMPTY_FILTER, involvesMe: false })).toBe("");
    expect(parse("")).toEqual({ ok: true, query: { filter: EMPTY_FILTER, involvesMe: false } });
  });

  it.each([
    "date=yesterday",
    "date=this_month&from=2026-01-01",
    "from=2026-02-31",
    "to=2026-1-1",
    "from=2026-03-02&to=2026-03-01",
    "payer=0",
    "payer=1,x",
    "payer=",
    "sharer=99999999999",
    "currency=XYZ",
    "currency=jpy",
    "type=expense,gift",
    "note=maybe",
    "involves=you",
  ])("refuses %s", (qs) => {
    expect(parse(qs).ok).toBe(false);
  });

  it("drops only the bad parameter from the page's own URL", () => {
    const f = parseFilterParamsLenient(
      new URLSearchParams("payer=x&sharer=4&currency=JPY&type=gift&note=no&from=2026-02-31"),
    );
    expect(f).toEqual({ ...EMPTY_FILTER, sharers: [4], currencies: ["JPY"], note: "no" });
  });

  it("keeps the good end of a range whose other end is malformed", () => {
    expect(parseFilterParamsLenient(new URLSearchParams("from=2026-02-01&to=2026-02-31"))).toEqual({
      ...EMPTY_FILTER,
      date: { kind: "range", from: "2026-02-01", to: null },
    });
    expect(parseFilterParamsLenient(new URLSearchParams("from=nope&to=2026-02-10"))).toEqual({
      ...EMPTY_FILTER,
      date: { kind: "range", from: null, to: "2026-02-10" },
    });
  });

  it("does not read 只看我的 from the page's URL", () => {
    expect(filterToParams({ filter: EMPTY_FILTER, involvesMe: true }).get("involves")).toBe("me");
    expect(parseFilterParamsLenient(new URLSearchParams("involves=me"))).toEqual(EMPTY_FILTER);
  });
});

describe("date filter range", () => {
  it("covers the whole of this month, past today", () => {
    expect(dateFilterRange({ kind: "preset", preset: "this_month" }, "2026-02-10")).toEqual({
      from: "2026-02-01",
      to: "2026-02-28",
    });
  });

  it("covers last month across a year end", () => {
    expect(dateFilterRange({ kind: "preset", preset: "last_month" }, "2026-01-31")).toEqual({
      from: "2025-12-01",
      to: "2025-12-31",
    });
  });

  it("passes a typed range through", () => {
    expect(dateFilterRange({ kind: "range", from: null, to: "2026-01-02" }, "2026-05-05")).toEqual({
      from: null,
      to: "2026-01-02",
    });
  });
});

describe("labels and counts", () => {
  it("labels a date filter", () => {
    expect(dateFilterLabel({ kind: "preset", preset: "this_month" })).toBe("本月");
    expect(dateFilterLabel({ kind: "range", from: "2026-12-03", to: "2026-12-05" })).toBe(
      "12/3–12/5",
    );
    expect(dateFilterLabel({ kind: "range", from: "2026-12-03", to: "2026-12-03" })).toBe("12/3");
    expect(dateFilterLabel({ kind: "range", from: "2026-12-03", to: null })).toBe("12/3 起");
    expect(dateFilterLabel({ kind: "range", from: null, to: "2026-12-05" })).toBe("到 12/5");
  });

  it("counts each picked value, and a date or note once", () => {
    expect(activeFilterCount(EMPTY_FILTER)).toBe(0);
    expect(activeFilterCount(full)).toBe(1 + 2 + 1 + 2 + 2 + 1);
  });

  it("toggles a value in and out", () => {
    expect(toggleValue([1, 2], 2)).toEqual([1]);
    expect(toggleValue([1], 2)).toEqual([1, 2]);
  });
});

describe("summary total", () => {
  const base = { matched: 2, currency: "TWD", settlements: null };

  it("reads one foreign currency in that currency, converted after it", () => {
    expect(
      summaryTotalText({
        ...base,
        spend: { converted: 213.4, byCurrency: [{ currency: "JPY", amount: 1000 }] },
      }),
    ).toEqual({ label: "合計", amount: "1,000.00 JPY（≈ 213.40 TWD）" });
  });

  it("reads the settlement currency alone without a conversion", () => {
    expect(
      summaryTotalText({
        ...base,
        spend: { converted: 500, byCurrency: [{ currency: "TWD", amount: 500 }] },
      }),
    ).toEqual({ label: "合計", amount: "500.00 TWD" });
  });

  it("reads mixed currencies converted", () => {
    expect(
      summaryTotalText({
        ...base,
        spend: {
          converted: 713.4,
          byCurrency: [
            { currency: "TWD", amount: 500 },
            { currency: "JPY", amount: 1000 },
          ],
        },
      }),
    ).toEqual({ label: "合計", amount: "≈ 713.40 TWD" });
  });

  it("sums repayments only when nothing else matched", () => {
    const settlements = { converted: 300, byCurrency: [{ currency: "TWD", amount: 300 }] };
    expect(summaryTotalText({ ...base, spend: null, settlements })).toEqual({
      label: "還款合計",
      amount: "300.00 TWD",
    });
    expect(summaryTotalText({ ...base, spend: null, settlements: null })).toBeNull();
  });
});

describe("the list's filter on record pages", () => {
  const f: ExpenseFilter = { ...EMPTY_FILTER, payers: [2], currencies: ["JPY"] };

  it("goes back to the list as it was", () => {
    const href = withListFilter("/app/groups/7/expenses/3/edit", f);
    const sp = new URL(href, "https://x.test").searchParams;
    expect(groupPathWithListFilter("/app/groups/7", sp)).toBe("/app/groups/7?payer=2&currency=JPY");
  });

  it("adds to a link that already has a query", () => {
    expect(withListFilter("/a?focus=receipts", f)).toMatch(/^\/a\?focus=receipts&list=/);
  });

  it("leaves a link alone without a filter", () => {
    expect(withListFilter("/a", EMPTY_FILTER)).toBe("/a");
    expect(groupPathWithListFilter("/g", new URLSearchParams())).toBe("/g");
  });

  it("passes on only filter parameters", () => {
    const sp = new URLSearchParams({ list: "payer=2&next=https://evil.test&currency=XYZ" });
    expect(groupPathWithListFilter("/g", sp)).toBe("/g?payer=2");
    expect(groupPathWithListFilter("/g", new URLSearchParams({ list: "a=b" }))).toBe("/g");
  });
});
