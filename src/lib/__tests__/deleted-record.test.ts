import { describe, expect, it } from "vitest";

import { type DeletedRecordData, repointDeletedRecord } from "@/lib/deleted-record";

const data = (over: Partial<DeletedRecordData> = {}): DeletedRecordData => ({
  expense: {
    refundSplit: null,
    amount: "90.00",
    currency: "TWD",
    description: "晚餐",
    note: null,
    spentAt: "2026-12-01",
    createdBy: 5,
    receiptFileId: null,
    fxRate: null,
    fxQuote: null,
    createdAt: "2026-12-01T04:00:00.000Z",
  },
  payers: [{ payerId: 1, amount: "90.00" }],
  splits: [1, 2, 3].map((debtorId) => ({
    debtorId,
    amount: "30.00",
    shareType: "equal",
    splitValue: null,
  })),
  receipts: [{ fileId: "a", position: 0 }],
  ...over,
});

describe("repointDeletedRecord", () => {
  it("renames someone who was on it alone, and leaves the rest as it was", () => {
    const before = data();
    const after = repointDeletedRecord(before, 3, 9);
    expect(after).toEqual({
      ...before,
      splits: [before.splits[0], before.splits[1], { ...before.splits[2], debtorId: 9 }],
    });
  });

  it("sums the shares of two people who became one", () => {
    const after = repointDeletedRecord(
      data({
        payers: [
          { payerId: 3, amount: "60.10" },
          { payerId: 1, amount: "29.90" },
        ],
      }),
      3,
      1,
    );
    expect(after.payers).toEqual([{ payerId: 1, amount: "90.00" }]);
    // Two equal parts out of three is a weight of 2, as for a live record.
    expect(after.splits).toEqual([
      { debtorId: 1, amount: "60.00", shareType: "shares", splitValue: "2" },
      { debtorId: 2, amount: "30.00", shareType: "shares", splitValue: "1" },
    ]);
  });

  it("moves who recorded it, even when they are not on it", () => {
    expect(repointDeletedRecord(data(), 5, 9).expense.createdBy).toBe(9);
    expect(repointDeletedRecord(data(), 3, 9).expense.createdBy).toBe(5);
  });
});
