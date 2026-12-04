import { describe, expect, it } from "vitest";

import { keepsDormantPin, updateFxColumns } from "@/lib/records/shared";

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

  it("keeps the pin under 保留各幣別 even when a rate is sent", () => {
    expect(keepsDormantPin({ ...base, inputFxRate: 0.22, settlementMode: "per_currency" })).toBe(
      true,
    );
  });

  it("has nothing to keep without a pin", () => {
    expect(keepsDormantPin({ ...base, existing: { currency: "JPY", fxQuote: null } })).toBe(false);
  });
});

describe("updateFxColumns", () => {
  const args = {
    inputFxRate: 0.21 as number | null,
    inputCurrency: "JPY",
    existing: { currency: "JPY", fxQuote: null as string | null },
    settlementCurrency: "TWD",
    settlementMode: "merged" as const,
  };

  it("stores a typed rate under 合併換算", () => {
    expect(updateFxColumns(args)).toEqual({ fxRate: "0.21", fxQuote: "TWD" });
  });

  it("does not store a typed rate under 保留各幣別", () => {
    expect(updateFxColumns({ ...args, settlementMode: "per_currency" })).toEqual({
      fxRate: null,
      fxQuote: null,
    });
  });

  it("keeps the dormant pin under 保留各幣別 even when a new rate is sent", () => {
    expect(
      updateFxColumns({
        ...args,
        settlementMode: "per_currency",
        existing: { currency: "JPY", fxQuote: "TWD" },
      }),
    ).toBeNull();
  });

  it("drops the pin under 保留各幣別 when the currency changed", () => {
    expect(
      updateFxColumns({
        ...args,
        settlementMode: "per_currency",
        inputCurrency: "USD",
        existing: { currency: "JPY", fxQuote: "TWD" },
      }),
    ).toEqual({ fxRate: null, fxQuote: null });
  });
});
