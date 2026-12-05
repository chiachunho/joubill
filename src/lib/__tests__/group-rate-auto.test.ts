import { beforeEach, describe, expect, it, vi } from "vitest";

import { groupExchangeRates, groups } from "@/db/schema";
import { marketRate } from "@/lib/fx";
import { ensureGroupRate, plannedGroupRate } from "@/lib/group-rate-auto";
import { logGroupRateCreated } from "@/lib/record-mutation";

/**
 * What `ensureGroupRate` reports back (issue #201), and its dry twin `plannedGroupRate`, which
 * the MCP write tools' dry runs list as `newRates`. Both decide through the same check; the
 * database is a small stand-in for the two tables it reads and the one it writes.
 */

type Row = Record<string, unknown>;
const fake = vi.hoisted(() => ({
  rows: new Map<unknown, Row[]>(),
  inserted: [] as Row[],
  conflict: false,
  dbDown: false,
}));

vi.mock("@/db", () => {
  const rows = (table: unknown) =>
    fake.dbDown
      ? Promise.reject(new Error("db down"))
      : Promise.resolve(fake.rows.get(table) ?? []);
  const db = {
    select: () => ({
      from: (table: unknown) => ({
        where: () => Object.assign(rows(table), { limit: () => rows(table) }),
      }),
    }),
    insert: () => ({
      values: (values: Row) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            if (fake.conflict) return [];
            fake.inserted.push(values);
            return [{ id: 1 }];
          },
        }),
      }),
    }),
  };
  return { db };
});
vi.mock("@/lib/fx", async (orig) => ({
  ...(await orig<typeof import("@/lib/fx")>()),
  marketRate: vi.fn(),
}));
vi.mock("@/lib/record-mutation", () => ({ logGroupRateCreated: vi.fn() }));

const actor = { userId: 1, source: "mcp" as const, mcpConnectionId: 9 };

function group(mode: "merged" | "per_currency", hasRate = false) {
  fake.rows.set(groups, [{ mode, settlementCurrency: "TWD", timeZone: "Asia/Taipei" }]);
  fake.rows.set(groupExchangeRates, hasRate ? [{ id: 3 }] : []);
}

beforeEach(() => {
  fake.rows.clear();
  fake.inserted.length = 0;
  fake.conflict = false;
  fake.dbDown = false;
  vi.mocked(marketRate).mockReset().mockResolvedValue(0.21);
  vi.mocked(logGroupRateCreated).mockClear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("plannedGroupRate", () => {
  it("names the rate a new foreign currency would get under 保留各幣別, writing nothing", async () => {
    group("per_currency");
    expect(await plannedGroupRate(7, "jpy")).toEqual({ base: "JPY", quote: "TWD", rate: 0.21 });
    expect(marketRate).toHaveBeenCalledWith("JPY", "TWD", "Asia/Taipei");
    expect(fake.inserted).toEqual([]);
  });

  it("gives rate null when the market rate can't be fetched", async () => {
    group("per_currency");
    vi.mocked(marketRate).mockRejectedValue(new Error("FX down"));
    expect(await plannedGroupRate(7, "JPY")).toEqual({ base: "JPY", quote: "TWD", rate: null });
  });

  it("is null under 合併換算, for the settlement currency and for a currency with a rate", async () => {
    group("merged");
    expect(await plannedGroupRate(7, "JPY")).toBeNull();
    group("per_currency");
    expect(await plannedGroupRate(7, "TWD")).toBeNull();
    group("per_currency", true);
    expect(await plannedGroupRate(7, "JPY")).toBeNull();
    expect(marketRate).not.toHaveBeenCalled();
  });
});

describe("plannedGroupRate on a database error", () => {
  it("throws, so the dry run fails instead of listing nothing", async () => {
    fake.dbDown = true;
    await expect(plannedGroupRate(7, "JPY")).rejects.toThrow();
  });
});

describe("ensureGroupRate", () => {
  it("returns the rate it created", async () => {
    group("per_currency");
    expect(await ensureGroupRate(7, "JPY", actor)).toEqual({
      base: "JPY",
      quote: "TWD",
      rate: 0.21,
    });
    expect(fake.inserted).toHaveLength(1);
    expect(logGroupRateCreated).toHaveBeenCalledTimes(1);
  });

  it("returns rate null when one was needed but the market rate couldn't be fetched", async () => {
    group("per_currency");
    vi.mocked(marketRate).mockRejectedValue(new Error("FX down"));
    expect(await ensureGroupRate(7, "JPY", actor)).toEqual({
      base: "JPY",
      quote: "TWD",
      rate: null,
    });
    expect(fake.inserted).toEqual([]);
  });

  it("returns null when another write created it first", async () => {
    group("per_currency");
    fake.conflict = true;
    expect(await ensureGroupRate(7, "JPY", actor)).toBeNull();
    expect(logGroupRateCreated).not.toHaveBeenCalled();
  });

  it("returns null when nothing was needed", async () => {
    group("merged");
    expect(await ensureGroupRate(7, "JPY", actor)).toBeNull();
  });
});
