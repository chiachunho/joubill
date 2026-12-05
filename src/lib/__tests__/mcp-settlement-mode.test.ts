import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import type { McpAuth } from "@/lib/auth/mcp";
import { plannedGroupRate } from "@/lib/group-rate-auto";
import { openGroup } from "@/lib/mcp/context";
import { newRatesNote, withNewRates } from "@/lib/mcp/new-rates";
import { registerGroupTools } from "@/lib/mcp/tools/groups";
import { registerWriteTools } from "@/lib/mcp/tools/write";
import { createExpense, createSettlement } from "@/lib/records";
import { computeGroupBalances } from "@/lib/settlement";

/**
 * The MCP side of 結算方式 (issue #201): get_balance's byCurrency, get_group / list_groups'
 * settlementMode and group rates, and the write tools' newRates in a dry run and after the
 * write. The tools are registered on a stand-in server and called directly; the group, the
 * balances and the records layer are stood in, so these check what the tools return.
 */

type Row = Record<string, unknown>;
const fake = vi.hoisted(() => ({ results: [] as Row[][] }));

vi.mock("@/db", () => {
  // Every select resolves to the next queued result, whatever chain built it.
  const chain = (): unknown =>
    new Proxy(() => {}, {
      get: (_t, prop) =>
        prop === "then"
          ? (resolve: (v: unknown) => void) => resolve(fake.results.shift() ?? [])
          : () => chain(),
    });
  return { db: { select: () => chain() } };
});
vi.mock("@/lib/rate-limit", () => ({ enforceMcpRateLimit: vi.fn() }));
vi.mock("@/lib/mcp/context", () => ({ openGroup: vi.fn() }));
vi.mock("@/lib/settlement", async (orig) => ({
  ...(await orig<typeof import("@/lib/settlement")>()),
  computeGroupBalances: vi.fn(),
}));
vi.mock("@/lib/group-rate-auto", () => ({ plannedGroupRate: vi.fn() }));
vi.mock("@/lib/records", () => ({
  createExpense: vi.fn(),
  createSettlement: vi.fn(),
  createRefund: vi.fn(),
  loadRefundParent: vi.fn(),
}));
vi.mock("@/lib/mcp/receipt-links", () => ({ receiptLinks: vi.fn(async () => ({})) }));

type Handler = (args: Record<string, unknown>) => Promise<CallToolResult>;
const tools = new Map<string, Handler>();
const server = {
  registerTool: (name: string, _def: unknown, handler: Handler) => tools.set(name, handler),
} as unknown as McpServer;
const auth = {
  user: { id: 1 },
  grant: { connectionId: 9, access: "write", allGroups: true, groupIds: [] },
} as unknown as McpAuth;
registerGroupTools(server, auth);
registerWriteTools(server, auth);

async function callTool(name: string, args: Record<string, unknown>) {
  const res = await tools.get(name)!(args);
  expect(res.isError, JSON.stringify(res.structuredContent)).toBeFalsy();
  return {
    summary: (res.content[0] as { text: string }).text,
    data: res.structuredContent as Record<string, unknown>,
  };
}

const members = [
  { id: 1, displayName: null, firstName: "小明", lastName: null, username: null },
  { id: 2, displayName: null, firstName: "阿華", lastName: null, username: null },
].map((m) => ({ ...m, placeholder: false, active: true }));

function openAs(mode: "merged" | "per_currency") {
  vi.mocked(openGroup).mockResolvedValue({
    group: {
      id: 7,
      title: "東京",
      settlementCurrency: "TWD",
      settlementMode: mode,
      timezone: "Asia/Taipei",
    },
    members,
    labels: new Map([
      [1, "小明"],
      [2, "阿華"],
    ]),
  } as never);
}

const JPY_RATE = { base: "JPY", quote: "TWD", rate: 0.21 };

beforeEach(() => {
  fake.results.length = 0;
  vi.mocked(plannedGroupRate).mockReset().mockResolvedValue(null);
  // So "not called" in one case can't depend on which cases ran before it.
  vi.mocked(createExpense).mockReset();
  vi.mocked(createSettlement).mockReset();
  vi.mocked(computeGroupBalances).mockResolvedValue([
    {
      userId: 1,
      amount: 2270,
      byCurrency: [
        { currency: "TWD", amount: 1220 },
        { currency: "JPY", amount: 5000 },
      ],
    },
    {
      userId: 2,
      amount: -2270,
      byCurrency: [
        { currency: "TWD", amount: -1220 },
        { currency: "JPY", amount: -5000 },
      ],
    },
  ]);
});

describe("get_balance", () => {
  it("adds each person's byCurrency under 保留各幣別; the transfers stay in TWD", async () => {
    openAs("per_currency");
    const { data } = await callTool("get_balance", { groupId: 7 });
    expect(data.settlementMode).toBe("per_currency");
    expect(data.balances).toEqual([
      {
        memberId: 1,
        label: "小明",
        amount: 2270,
        byCurrency: [
          { currency: "TWD", amount: 1220 },
          { currency: "JPY", amount: 5000 },
        ],
      },
      {
        memberId: 2,
        label: "阿華",
        amount: -2270,
        byCurrency: [
          { currency: "TWD", amount: -1220 },
          { currency: "JPY", amount: -5000 },
        ],
      },
    ]);
    expect(data.suggestedTransfers).toEqual([
      { fromMemberId: 2, fromLabel: "阿華", toMemberId: 1, toLabel: "小明", amount: 2270 },
    ]);
  });

  it("has no byCurrency under 合併換算", async () => {
    openAs("merged");
    const { data } = await callTool("get_balance", { groupId: 7 });
    expect(data.balances).toEqual([
      { memberId: 1, label: "小明", amount: 2270 },
      { memberId: 2, label: "阿華", amount: -2270 },
    ]);
  });
});

describe("get_group", () => {
  it("returns settlementMode and, under 保留各幣別, each foreign currency's group rate", async () => {
    openAs("per_currency");
    fake.results.push([{ base: "JPY", quote: "TWD", rate: "0.210000" }]);
    const { data } = await callTool("get_group", { groupId: 7 });
    expect(data).toMatchObject({
      settlementCurrency: "TWD",
      defaultCurrency: "TWD",
      settlementMode: "per_currency",
      groupRates: [JPY_RATE],
    });
  });

  it("lists a rate stored the other way round as its inverse, the way the balance reads it", async () => {
    openAs("per_currency");
    fake.results.push([
      { base: "TWD", quote: "USD", rate: "0.032" },
      { base: "JPY", quote: "TWD", rate: "0.21" },
      // Neither side is the settlement currency: no rate into TWD, not listed.
      { base: "EUR", quote: "USD", rate: "1.1" },
    ]);
    const { data } = await callTool("get_group", { groupId: 7 });
    expect(data.groupRates).toEqual([JPY_RATE, { base: "USD", quote: "TWD", rate: 1 / 0.032 }]);
  });

  it("lists no group rates under 合併換算", async () => {
    openAs("merged");
    const { data } = await callTool("get_group", { groupId: 7 });
    expect(data.settlementMode).toBe("merged");
    expect(data).not.toHaveProperty("groupRates");
  });
});

describe("list_groups", () => {
  it("returns each group's settlementMode next to both currency names", async () => {
    fake.results.push(
      [
        { id: 7, title: "東京", settlementCurrency: "TWD", settlementMode: "per_currency" },
        { id: 8, title: "室友", settlementCurrency: "TWD", settlementMode: "merged" },
      ],
      [
        { groupId: 7, n: 2 },
        { groupId: 8, n: 3 },
      ],
    );
    const { data } = await callTool("list_groups", {});
    expect(data.groups).toEqual([
      expect.objectContaining({
        groupId: 7,
        settlementMode: "per_currency",
        settlementCurrency: "TWD",
        defaultCurrency: "TWD",
        myNet: 2270,
      }),
      expect.objectContaining({ groupId: 8, settlementMode: "merged", memberCount: 3 }),
    ]);
  });
});

describe("newRates on writes", () => {
  it("add_expense's dry run lists the rate a new currency would create", async () => {
    openAs("per_currency");
    vi.mocked(plannedGroupRate).mockResolvedValue(JPY_RATE);
    const { summary, data } = await callTool("add_expense", {
      groupId: 7,
      amount: 1000,
      currency: "JPY",
      dryRun: true,
    });
    expect(plannedGroupRate).toHaveBeenCalledWith(7, "JPY");
    expect(data).toMatchObject({ status: "dry_run", newRates: [JPY_RATE] });
    expect(summary).toContain("would create the group rate 1 JPY = 0.21 TWD");
    expect(createExpense).not.toHaveBeenCalled();
  });

  it("a dry run says when today's market rate could not be fetched", async () => {
    openAs("per_currency");
    vi.mocked(plannedGroupRate).mockResolvedValue({ ...JPY_RATE, rate: null });
    const { summary, data } = await callTool("add_settlement", {
      groupId: 7,
      to: 2,
      amount: 1000,
      currency: "JPY",
      dryRun: true,
    });
    expect(data.newRates).toEqual([{ ...JPY_RATE, rate: null }]);
    expect(summary).toContain("market rate could not be fetched");
  });

  it("a dry run whose rate check fails is a tool error, not a preview without newRates", async () => {
    openAs("per_currency");
    vi.mocked(plannedGroupRate).mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await tools.get("add_expense")!({
      groupId: 7,
      amount: 1000,
      currency: "JPY",
      dryRun: true,
    });
    expect(res.isError).toBe(true);
    expect(res.structuredContent).toMatchObject({ error: { code: "internal" } });
  });

  it("a dry run with nothing to create has no newRates", async () => {
    openAs("merged");
    const { summary, data } = await callTool("add_expense", {
      groupId: 7,
      amount: 1000,
      currency: "JPY",
      dryRun: true,
    });
    expect(data).not.toHaveProperty("newRates");
    expect(summary).toBe("dry run: nothing written");
  });

  it("the write reports the rate it actually created", async () => {
    openAs("per_currency");
    vi.mocked(createSettlement).mockResolvedValue({ id: 55, newRate: JPY_RATE });
    const { summary, data } = await callTool("add_settlement", {
      groupId: 7,
      to: 2,
      amount: 1000,
      currency: "JPY",
    });
    expect(data).toMatchObject({ status: "created", recordId: 55, newRates: [JPY_RATE] });
    expect(summary).toContain("created the group rate 1 JPY = 0.21 TWD");
    // The write itself decides; the dry-run check isn't repeated.
    expect(plannedGroupRate).not.toHaveBeenCalled();
  });

  it("a write whose rate could not be created doesn't blame the fetch alone", async () => {
    openAs("per_currency");
    vi.mocked(createSettlement).mockResolvedValue({
      id: 57,
      newRate: { ...JPY_RATE, rate: null },
    });
    const { summary, data } = await callTool("add_settlement", {
      groupId: 7,
      to: 2,
      amount: 1000,
      currency: "JPY",
    });
    expect(data.newRates).toEqual([{ ...JPY_RATE, rate: null }]);
    expect(summary).toContain("could not be created");
  });

  it("the write has no newRates when it created none", async () => {
    openAs("per_currency");
    vi.mocked(createExpense).mockResolvedValue({ id: 56, newRate: null });
    const { data } = await callTool("add_expense", { groupId: 7, amount: 300 });
    expect(data).toMatchObject({ status: "created", recordId: 56 });
    expect(data).not.toHaveProperty("newRates");
  });
});

describe("newRatesNote / withNewRates", () => {
  it("say nothing when there is no rate", () => {
    expect(newRatesNote([null], true)).toBe("");
    expect(withNewRates([null])).toEqual({});
  });
});
