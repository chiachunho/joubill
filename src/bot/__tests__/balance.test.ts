import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { computeGroupBalances } from "@/lib/settlement";

import { balanceCommand } from "../commands/balance";
import { byCurrencyText } from "../groupViews";
import { loadMentionMap } from "../profiles";
import { dbGroup, dbUser, expectAllCallsStubbed, testBot } from "./harness";

/**
 * Issue #201: a group's /balance under 保留各幣別 lists, under each person, what their balance
 * is made of in each currency. Under 合併換算 the reply is exactly what it always was.
 */

vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/lib/settlement", async (orig) => ({
  ...(await orig<typeof import("@/lib/settlement")>()),
  computeGroupBalances: vi.fn(),
}));
vi.mock("../profiles", async (orig) => ({
  ...(await orig<typeof import("../profiles")>()),
  loadMentionMap: vi.fn(),
}));

const NAMES: Record<number, string> = { 1: "小明", 2: "阿華", 3: "Jenny" };

beforeEach(() => {
  vi.mocked(loadMentionMap).mockResolvedValue((id) => NAMES[id] ?? `user#${id}`);
  vi.mocked(computeGroupBalances).mockResolvedValue([
    {
      userId: 1,
      amount: 2368,
      byCurrency: [
        { currency: "TWD", amount: 1220 },
        { currency: "JPY", amount: 5500 },
      ],
    },
    {
      userId: 2,
      amount: -2000,
      byCurrency: [
        { currency: "TWD", amount: -852 },
        { currency: "JPY", amount: -5500 },
      ],
    },
    // Only in the settlement currency: no make-up line, it would repeat the amount.
    { userId: 3, amount: -368, byCurrency: [{ currency: "TWD", amount: -368 }] },
  ]);
});
afterEach(() => {
  expectAllCallsStubbed();
});

async function balanceReply(mode: "merged" | "per_currency") {
  const t = testBot(balanceCommand, {
    user: dbUser(),
    group: dbGroup({ title: "東京", settlementMode: mode }),
  });
  await t.send("/balance");
  const [text] = t.replies();
  return text;
}

describe("/balance in a group", () => {
  it("is unchanged under 合併換算", async () => {
    expect(await balanceReply("merged")).toBe(
      [
        "💰 <b>東京　餘額</b>",
        "・小明 應收 <b>NT$2,368</b>",
        "・Jenny 應付 <b>NT$368</b>",
        "・阿華 應付 <b>NT$2,000</b>",
      ].join("\n"),
    );
  });

  it("lists each person's currencies on a line of its own under 保留各幣別", async () => {
    expect(await balanceReply("per_currency")).toBe(
      [
        "💰 <b>東京　餘額</b>",
        "・小明 應收 <b>NT$2,368</b>",
        "　NT$1,220 + ¥5,500",
        "・Jenny 應付 <b>NT$368</b>",
        "・阿華 應付 <b>NT$2,000</b>",
        "　NT$852 + ¥5,500",
      ].join("\n"),
    );
  });
});

describe("byCurrencyText", () => {
  const b = (amount: number, parts: [string, number][]) => ({
    userId: 1,
    amount,
    byCurrency: parts.map(([currency, a]) => ({ currency, amount: a })),
  });

  it("reads in the direction 應收 / 應付 already gives", () => {
    expect(
      byCurrencyText(
        b(-2000, [
          ["TWD", -852],
          ["JPY", -5500],
        ]),
        "TWD",
      ),
    ).toBe("　NT$852 + ¥5,500");
  });

  it("marks only a part that pulls the other way", () => {
    expect(
      byCurrencyText(
        b(100, [
          ["TWD", -1000],
          ["JPY", 5000],
        ]),
        "TWD",
      ),
    ).toBe("　-NT$1,000 + ¥5,000");
    expect(
      byCurrencyText(
        b(-100, [
          ["TWD", 1000],
          ["JPY", -5000],
        ]),
        "TWD",
      ),
    ).toBe("　-NT$1,000 + ¥5,000");
  });

  it("is null for a balance only in the settlement currency", () => {
    expect(byCurrencyText(b(300, [["TWD", 300]]), "TWD")).toBeNull();
  });

  it("is shown for a balance only in a foreign currency", () => {
    expect(byCurrencyText(b(-1100, [["JPY", -5000]]), "TWD")).toBe("　¥5,000");
  });
});
