import { describe, expect, it } from "vitest";

import { requestedSettlementCurrency, withLegacyCurrency } from "@/lib/legacy-currency";
import { groupCreateSchema } from "@/lib/zod";

describe("withLegacyCurrency", () => {
  it("copies settlementCurrency into the deprecated defaultCurrency", () => {
    expect(withLegacyCurrency({ id: 1, settlementCurrency: "JPY" })).toEqual({
      id: 1,
      settlementCurrency: "JPY",
      defaultCurrency: "JPY",
    });
  });
});

describe("requestedSettlementCurrency", () => {
  it("takes the old name when it is the only one sent", () => {
    expect(requestedSettlementCurrency({ defaultCurrency: "USD" })).toBe("USD");
  });
  it("prefers the new name when both are sent", () => {
    expect(requestedSettlementCurrency({ settlementCurrency: "JPY", defaultCurrency: "USD" })).toBe(
      "JPY",
    );
  });
  it("is undefined when neither is sent", () => {
    expect(requestedSettlementCurrency({})).toBeUndefined();
  });
});

describe("groupCreateSchema with the old field name", () => {
  it("accepts defaultCurrency from a page left open across the deploy", () => {
    const parsed = groupCreateSchema.safeParse({ title: "旅行", defaultCurrency: "JPY" });
    expect(parsed.success && parsed.data.settlementCurrency).toBe("JPY");
  });
  it("prefers settlementCurrency when both are sent", () => {
    const parsed = groupCreateSchema.safeParse({
      title: "旅行",
      settlementCurrency: "USD",
      defaultCurrency: "JPY",
    });
    expect(parsed.success && parsed.data.settlementCurrency).toBe("USD");
  });
  it("refuses a body with neither", () => {
    expect(groupCreateSchema.safeParse({ title: "旅行" }).success).toBe(false);
  });
});
