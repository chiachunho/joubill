import { describe, expect, it } from "vitest";

import {
  type ArchiveCandidate,
  defaultArchiveName,
  defaultSelection,
  isBalanced,
  selectionNets,
  selectionPeriod,
  selectionProblem,
  unitOf,
} from "../archive-plan";

const A = 1;
const B = 2;

/** A paid `amount` for B, or the other way round with a negative amount. */
function rec(id: number, day: string, amount: number, refundOf: number | null = null) {
  return {
    id,
    type: refundOf ? "refund" : "expense",
    refundOf,
    spentAt: day,
    nets: [
      { userId: A, amount },
      { userId: B, amount: -amount },
    ],
  } satisfies ArchiveCandidate;
}

describe("archive selection", () => {
  const ledger = [rec(1, "2026-03-01", 300), rec(2, "2026-03-05", -300), rec(3, "2026-03-09", 50)];

  it("defaults to the longest settled run, oldest first", () => {
    expect(defaultSelection(ledger)).toEqual([1, 2]);
  });

  it("defaults to everything when the whole ledger is settled", () => {
    expect(defaultSelection([...ledger, rec(4, "2026-03-10", -50)])).toEqual([1, 2, 3, 4]);
  });

  it("defaults to nothing when no run settles", () => {
    expect(defaultSelection([rec(1, "2026-03-01", 300)])).toEqual([]);
  });

  it("treats a cent or two of FX rounding as settled, like settle-up", () => {
    expect(isBalanced(new Map([[A, 0.02]]))).toBe(true);
    expect(isBalanced(new Map([[A, 0.03]]))).toBe(false);
  });

  it("accepts a later balanced pick that skips an unbalanced record", () => {
    const ids = new Set([1, 2]);
    expect(selectionProblem(ledger, ids)).toBeNull();
    expect(selectionNets(ledger, new Set([1, 3])).get(A)).toBe(350);
    expect(selectionProblem(ledger, new Set([1, 3]))).toBe("not_balanced");
    expect(selectionProblem(ledger, new Set())).toBe("empty");
  });

  it("keeps a refund with its expense", () => {
    const withRefund = [
      rec(1, "2026-03-01", 300),
      rec(2, "2026-03-20", -100, 1),
      rec(3, "2026-03-05", -200),
    ];
    expect(unitOf(withRefund, 2).sort()).toEqual([1, 2]);
    expect(selectionProblem(withRefund, new Set([1, 3]))).toBe("splits_refund");
    expect(selectionProblem(withRefund, new Set([1, 2, 3]))).toBeNull();
    // The unit sits at its refund's day, after record 3, so the default takes all three.
    expect(defaultSelection(withRefund).sort()).toEqual([1, 2, 3]);
  });

  it("names an archive after its period", () => {
    const period = selectionPeriod(ledger, new Set([1, 2]))!;
    expect(period).toEqual({ from: "2026-03-01", to: "2026-03-05" });
    expect(defaultArchiveName(period)).toBe("2026/03/01 – 2026/03/05");
    expect(defaultArchiveName({ from: "2026-03-01", to: "2026-03-01" })).toBe("2026/03/01");
  });
});
