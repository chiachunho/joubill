import { describe, expect, it } from "vitest";

import {
  archiveLink,
  expenseLink,
  expenseReceiptsLink,
  groupLink,
  joinLink,
  parseStartParam,
  refundLink,
  settlementLink,
} from "@/lib/deep-link";
import { generateInviteCode } from "@/lib/invite";

const BOT = "joubill_bot";
/** Group chat ids are negative — the most common way a naive pattern breaks. */
const CHAT = -1001234567890;

/** The half of the URL that matters: what Telegram hands back as start_param. */
function startParamOf(url: string): string {
  return new URL(url).searchParams.get("startapp")!;
}

describe("builders", () => {
  it("point at the configured bot and app", () => {
    // TELEGRAM_MINI_APP_NAME is injected as "joubill_test" by the vitest config.
    expect(groupLink(BOT, CHAT)).toBe(`https://t.me/${BOT}/joubill_test?startapp=group_${CHAT}`);
  });

  it("tag a record with its kind", () => {
    expect(startParamOf(expenseLink(BOT, CHAT, 42))).toBe(`group_${CHAT}_exp_42`);
    expect(startParamOf(settlementLink(BOT, CHAT, 42))).toBe(`group_${CHAT}_stl_42`);
  });
});

describe("round trip", () => {
  it("parses back what groupLink builds", () => {
    expect(parseStartParam(startParamOf(groupLink(BOT, CHAT)))).toEqual({
      kind: "group",
      telegramChatId: CHAT,
    });
  });

  it("parses back what expenseLink builds", () => {
    expect(parseStartParam(startParamOf(expenseLink(BOT, CHAT, 7)))).toEqual({
      kind: "group",
      telegramChatId: CHAT,
      record: { kind: "expense", id: 7 },
    });
  });

  it("parses back what expenseReceiptsLink builds", () => {
    expect(startParamOf(expenseReceiptsLink(BOT, CHAT, 7))).toBe(`group_${CHAT}_exp_7_rcp`);
    expect(parseStartParam(startParamOf(expenseReceiptsLink(BOT, CHAT, 7)))).toEqual({
      kind: "group",
      telegramChatId: CHAT,
      record: { kind: "expense", id: 7 },
      focus: "receipts",
    });
  });

  it("parses back what settlementLink builds", () => {
    expect(parseStartParam(startParamOf(settlementLink(BOT, CHAT, 7)))).toEqual({
      kind: "group",
      telegramChatId: CHAT,
      record: { kind: "settlement", id: 7 },
    });
  });

  it("parses back what refundLink builds", () => {
    expect(startParamOf(refundLink(BOT, CHAT, 9))).toBe(`group_${CHAT}_rfd_9`);
    expect(parseStartParam(startParamOf(refundLink(BOT, CHAT, 9)))).toEqual({
      kind: "group",
      telegramChatId: CHAT,
      record: { kind: "refund", id: 9 },
    });
  });

  it("parses back what archiveLink builds", () => {
    expect(startParamOf(archiveLink(BOT, CHAT, 4))).toBe(`group_${CHAT}_arc_4`);
    expect(parseStartParam(startParamOf(archiveLink(BOT, CHAT, 4)))).toEqual({
      kind: "group",
      telegramChatId: CHAT,
      archiveId: 4,
    });
  });

  it("parses back what joinLink builds", () => {
    const code = generateInviteCode();
    expect(startParamOf(joinLink(BOT, code))).toBe(`join_${code}`);
    expect(parseStartParam(startParamOf(joinLink(BOT, code)))).toEqual({ kind: "join", code });
  });

  it("survives a positive chat id too", () => {
    expect(parseStartParam(startParamOf(groupLink(BOT, 555)))).toEqual({
      kind: "group",
      telegramChatId: 555,
    });
  });
});

describe("parseStartParam rejects what it should", () => {
  it.each([
    ["", "empty"],
    [null, "null"],
    [undefined, "undefined"],
    ["group_", "no chat id"],
    ["group_abc", "non-numeric chat id"],
    ["group_123_exp_", "no record id"],
    ["group_123_xyz_4", "unknown record kind"],
    ["group_123_exp_4_extra", "trailing junk"],
    ["group_123_exp__rcp", "receipts without a record id"],
    ["group_123_exp_4_rcp_5", "trailing junk after the receipts"],
    ["group_123_stl_4_rcp", "receipts of a settlement, which has none"],
    ["nonsense", "unrelated payload"],
    ["123", "bare number"],
    ["join_", "no code"],
    ["join_K7M2Q", "code too short"],
    ["join_K7M2QX9PABC", "code too long"],
    ["join_K7M2Q-X9PA", "dash inside the code"],
    ["join_K7M2QX9PAB_x", "trailing junk after the code"],
  ])("returns null for %j (%s)", (raw: string | null | undefined, _why: string) => {
    expect(parseStartParam(raw)).toBeNull();
  });

  it("does not treat a group-only link as a record link", () => {
    expect(parseStartParam(`group_${CHAT}`)).toEqual({ kind: "group", telegramChatId: CHAT });
  });
});
