import type { Api } from "grammy";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ensureGroupRate } from "@/lib/group-rate-auto";
import { updateRecordNotice } from "@/lib/notify";
import { logUpdated } from "@/lib/record-mutation";
import { updateExpense } from "@/lib/records/expense";

/**
 * 保留各幣別 (issue #201): an App or MCP edit that moves an expense to a currency the group
 * has no rate for creates the rate after the write, so the card logUpdated redrew had its ≈
 * line at the record's day's market rate. It is drawn once more when a rate was created.
 */

const fake = vi.hoisted(() => ({ existing: [] as Array<Record<string, unknown>> }));

vi.mock("@/db", () => ({
  db: {
    select: () => ({ from: () => ({ where: () => Promise.resolve(fake.existing) }) }),
  },
}));
vi.mock("@/lib/group-rate-auto", () => ({ ensureGroupRate: vi.fn() }));
vi.mock("@/lib/notify", () => ({ updateRecordNotice: vi.fn() }));
vi.mock("@/lib/record-mutation", () => ({ logCreated: vi.fn(), logUpdated: vi.fn() }));
vi.mock("@/lib/records/shared", () => ({
  assertUnchangedSince: vi.fn(),
  assertUsersInGroup: vi.fn(),
  replacePayersAndSplits: vi.fn(),
  resolveUpdateFx: vi.fn(async () => null),
}));
vi.mock("@/lib/records/refund", () => ({ syncRefundsOf: vi.fn() }));

const api = {} as Api;
const actor = { userId: 1, source: "app" as const };
const input = {
  amount: 100,
  currency: "USD" as const,
  description: "晚餐",
  note: undefined,
  spentAt: "2026-12-01",
  shareType: "equal" as const,
  payers: [{ payerId: 1, amount: 100 }],
  splits: [{ debtorId: 1, amount: 100 }],
};

beforeEach(() => {
  fake.existing = [{ id: 5, currency: "TWD", fxQuote: null }];
  vi.mocked(ensureGroupRate).mockReset();
  vi.mocked(updateRecordNotice).mockReset();
  vi.mocked(logUpdated).mockReset();
});

describe("updateExpense and a group rate it brings", () => {
  it("redraws the card once the new currency's rate exists, editing only", async () => {
    vi.mocked(ensureGroupRate).mockResolvedValue({ base: "USD", quote: "TWD", rate: 32 });
    const result = await updateExpense(7, 5, input, { actor, api });

    expect(result.newRate).toEqual({ base: "USD", quote: "TWD", rate: 32 });
    expect(updateRecordNotice).toHaveBeenCalledWith(api, 5, { repost: false });
    // After the rate, and after logUpdated's own redraw.
    expect(vi.mocked(ensureGroupRate).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(updateRecordNotice).mock.invocationCallOrder[0],
    );
    expect(vi.mocked(logUpdated).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(updateRecordNotice).mock.invocationCallOrder[0],
    );
  });

  it("doesn't redraw when no rate was created, or none could be", async () => {
    vi.mocked(ensureGroupRate).mockResolvedValue(null);
    await updateExpense(7, 5, input, { actor, api });
    vi.mocked(ensureGroupRate).mockResolvedValue({ base: "USD", quote: "TWD", rate: null });
    await updateExpense(7, 5, input, { actor, api });
    expect(updateRecordNotice).not.toHaveBeenCalled();
  });

  it("doesn't redraw when the caller renders the message itself", async () => {
    vi.mocked(ensureGroupRate).mockResolvedValue({ base: "USD", quote: "TWD", rate: 32 });
    await updateExpense(7, 5, input, { actor, api: null });
    expect(updateRecordNotice).not.toHaveBeenCalled();
  });

  it("asks for no rate when the currency stays", async () => {
    await updateExpense(7, 5, { ...input, currency: "TWD" }, { actor, api });
    expect(ensureGroupRate).not.toHaveBeenCalled();
    expect(updateRecordNotice).not.toHaveBeenCalled();
  });
});
