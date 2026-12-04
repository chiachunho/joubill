import { describe, expect, it } from "vitest";

import { keepsDormantPin } from "@/lib/records/shared";

const base = {
  inputFxRate: null,
  inputCurrency: "JPY",
  existing: { currency: "JPY", fxQuote: "USD" },
  settlementCurrency: "TWD",
};

describe("keepsDormantPin", () => {
  it("keeps a pin stamped for another default when the rate field is blank", () => {
    expect(keepsDormantPin(base)).toBe(true);
  });

  it("does not keep it when a rate is typed", () => {
    expect(keepsDormantPin({ ...base, inputFxRate: 0.22 })).toBe(false);
  });

  it("does not keep it when the currency changed", () => {
    expect(keepsDormantPin({ ...base, inputCurrency: "USD" })).toBe(false);
  });

  it("does not keep an active pin (quote equals the current default)", () => {
    expect(keepsDormantPin({ ...base, settlementCurrency: "USD" })).toBe(false);
  });

  it("keeps even an applicable pin under 保留各幣別, so switching back revives it", () => {
    expect(
      keepsDormantPin({ ...base, settlementCurrency: "USD", settlementMode: "per_currency" }),
    ).toBe(true);
    // A new currency still drops it: the pin was for the old one.
    expect(
      keepsDormantPin({
        ...base,
        settlementCurrency: "USD",
        settlementMode: "per_currency",
        inputCurrency: "EUR",
      }),
    ).toBe(false);
  });

  it("has nothing to keep without a pin", () => {
    expect(keepsDormantPin({ ...base, existing: { currency: "JPY", fxQuote: null } })).toBe(false);
  });
});
