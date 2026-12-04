import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { expenses, groupExchangeRates, groups } from "@/db/schema";
import { marketRate } from "@/lib/fx";
import { logCreated, logGroupRateCreated } from "@/lib/record-mutation";

import { addCommand } from "../commands/add";
import { loadGroupMembers, renderCard } from "../expenseCard";
import { dbGroup, dbUser, expectAllCallsStubbed, testBot } from "./harness";

/**
 * 保留各幣別 (issue #201): an /add in a currency the group has no rate for creates the group
 * rate at today's market rate, through `ensureGroupRate`, which runs for real here against a
 * small stand-in for the three tables it touches. Under 合併換算 it creates nothing.
 */

type Row = Record<string, unknown>;
const fake = vi.hoisted(() => ({
  rows: new Map<unknown, Row[]>(),
  inserts: [] as { table: unknown; values: unknown }[],
}));

vi.mock("@/db", async () => {
  const { expenses: exp } = await import("@/db/schema");
  const select = () => ({
    from: (table: unknown) => {
      const rows = () => Promise.resolve(fake.rows.get(table) ?? []);
      const chain = {
        where: () => Object.assign(rows(), { limit: () => rows() }),
      };
      return chain;
    },
  });
  const insert = (table: unknown) => ({
    values: (values: Row) => {
      fake.inserts.push({ table, values });
      const returned = table === exp ? [{ id: 101, ...values }] : [{ id: 1 }];
      return Object.assign(Promise.resolve([]), {
        returning: async () => returned,
        onConflictDoNothing: () => ({ returning: async () => returned }),
      });
    },
  });
  const db = { select, insert, transaction: async (fn: (tx: unknown) => unknown) => fn(db) };
  return { db };
});
vi.mock("@/lib/fx", async (orig) => ({
  ...(await orig<typeof import("@/lib/fx")>()),
  marketRate: vi.fn(),
}));
vi.mock("@/lib/record-mutation", async (orig) => ({
  ...(await orig<typeof import("@/lib/record-mutation")>()),
  logCreated: vi.fn(),
  logGroupRateCreated: vi.fn(),
}));
vi.mock("../expenseCard", async (orig) => ({
  ...(await orig<typeof import("../expenseCard")>()),
  loadGroupMembers: vi.fn(),
  renderCard: vi.fn(),
}));

const payer = dbUser();

function groupRow(mode: "merged" | "per_currency") {
  fake.rows.set(groups, [{ mode, settlementCurrency: "TWD", timeZone: "Asia/Taipei" }]);
}

beforeEach(() => {
  fake.rows.clear();
  fake.inserts.length = 0;
  vi.mocked(marketRate).mockReset().mockResolvedValue(0.21);
  vi.mocked(loadGroupMembers).mockResolvedValue([payer] as never);
  vi.mocked(renderCard).mockResolvedValue({ text: "card", reply_markup: undefined } as never);
  vi.mocked(logCreated).mockClear();
  vi.mocked(logGroupRateCreated).mockClear();
});
afterEach(() => {
  expectAllCallsStubbed();
});

const rateInserts = () => fake.inserts.filter((i) => i.table === groupExchangeRates);

describe("/add under 保留各幣別", () => {
  it("creates the group rate for a currency new to the group, at today's market rate", async () => {
    groupRow("per_currency");
    const t = testBot(addCommand, {
      user: payer,
      group: dbGroup({ settlementMode: "per_currency" }),
    });
    await t.send("/add 1000 JPY 拉麵");

    expect(fake.inserts.find((i) => i.table === expenses)?.values).toMatchObject({
      currency: "JPY",
    });
    expect(marketRate).toHaveBeenCalledWith("JPY", "TWD", "Asia/Taipei");
    expect(rateInserts().map((i) => i.values)).toEqual([
      { groupId: 7, base: "JPY", quote: "TWD", rate: "0.21", createdBy: payer.id },
    ]);
    expect(logGroupRateCreated).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ userId: payer.id, source: "bot" }),
      { base: "JPY", quote: "TWD", rate: 0.21 },
    );
    // The rate exists before the card is posted, so its ≈ line already uses it.
    expect(vi.mocked(marketRate).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(renderCard).mock.invocationCallOrder[0],
    );
  });

  it("leaves a currency that already has a group rate alone", async () => {
    groupRow("per_currency");
    fake.rows.set(groupExchangeRates, [{ id: 3 }]);
    const t = testBot(addCommand, { user: payer, group: dbGroup() });
    await t.send("/add 1000 JPY 拉麵");

    expect(marketRate).not.toHaveBeenCalled();
    expect(rateInserts()).toEqual([]);
  });

  it("still records the expense when the market rate can't be fetched", async () => {
    groupRow("per_currency");
    vi.mocked(marketRate).mockRejectedValue(new Error("FX down"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const t = testBot(addCommand, { user: payer, group: dbGroup() });
    await t.send("/add 1000 JPY 拉麵");

    expect(fake.inserts.some((i) => i.table === expenses)).toBe(true);
    expect(rateInserts()).toEqual([]);
    expect(logCreated).toHaveBeenCalled();
    expect(t.replies()).toEqual(["card"]);
  });
});

describe("/add under 合併換算", () => {
  it("creates no group rate", async () => {
    groupRow("merged");
    const t = testBot(addCommand, { user: payer, group: dbGroup() });
    await t.send("/add 1000 JPY 拉麵");

    expect(fake.inserts.some((i) => i.table === expenses)).toBe(true);
    expect(marketRate).not.toHaveBeenCalled();
    expect(rateInserts()).toEqual([]);
  });

  it("creates none for the settlement currency under 保留各幣別 either", async () => {
    groupRow("per_currency");
    const t = testBot(addCommand, { user: payer, group: dbGroup() });
    await t.send("/add 300 午餐");

    expect(marketRate).not.toHaveBeenCalled();
    expect(rateInserts()).toEqual([]);
  });
});
