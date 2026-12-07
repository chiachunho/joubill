import { beforeEach, describe, expect, it, vi } from "vitest";

import { type GroupRateContext, loadGroupRateContext, overrideKey } from "@/lib/fx";

import { cardConverted } from "../expenseCard";

/**
 * The expense card's ≈ line (issue #201) uses the rate the balance uses: the record's own
 * pinned rate under 合併換算, the group rate under 保留各幣別. The real `resolveRate` runs;
 * only the group's rate context is stood in, and a group rate answers without the database.
 */

vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/lib/fx", async (orig) => ({
  ...(await orig<typeof import("@/lib/fx")>()),
  loadGroupRateContext: vi.fn(),
}));

const ctx = (mode: GroupRateContext["mode"]): GroupRateContext => ({
  overrides: new Map([[overrideKey("JPY", "TWD"), 0.2]]),
  timeZone: "Asia/Taipei",
  mode,
});

const expense = {
  groupId: 7,
  amount: 1000,
  currency: "JPY",
  spentAt: "2026-11-30",
  fxRate: "0.25",
  fxQuote: "TWD",
};

beforeEach(() => {
  vi.mocked(loadGroupRateContext).mockReset();
});

describe("the card's ≈ line", () => {
  it("uses the group rate under 保留各幣別, not the record's own pin", async () => {
    vi.mocked(loadGroupRateContext).mockResolvedValue(ctx("per_currency"));
    expect(await cardConverted(expense, "TWD")).toEqual({ amount: 200, currency: "TWD" });
  });

  it("uses the record's own pin under 合併換算", async () => {
    vi.mocked(loadGroupRateContext).mockResolvedValue(ctx("merged"));
    expect(await cardConverted(expense, "TWD")).toEqual({ amount: 250, currency: "TWD" });
  });

  it("falls back to the group rate under 合併換算 when the record has no pin", async () => {
    vi.mocked(loadGroupRateContext).mockResolvedValue(ctx("merged"));
    expect(await cardConverted({ ...expense, fxRate: null, fxQuote: null }, "TWD")).toEqual({
      amount: 200,
      currency: "TWD",
    });
  });

  it("uses the rate frozen when it was archived, whatever the group says now", async () => {
    vi.mocked(loadGroupRateContext).mockResolvedValue(ctx("per_currency"));
    expect(await cardConverted({ ...expense, archivedRate: "0.21" }, "TWD")).toEqual({
      amount: 210,
      currency: "TWD",
    });
  });

  it("has no line for an expense in the settlement currency", async () => {
    expect(await cardConverted({ ...expense, currency: "TWD" }, "TWD")).toBeNull();
    expect(loadGroupRateContext).not.toHaveBeenCalled();
  });

  it("has no line when no rate can be found", async () => {
    vi.mocked(loadGroupRateContext).mockRejectedValue(new Error("db down"));
    expect(await cardConverted(expense, "TWD")).toBeNull();
  });
});
