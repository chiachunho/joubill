import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConflictError } from "@/lib/auth/errors";
import { BTN, RESTORE_CALLBACK, restoreCallback } from "@/lib/buttons";
import { membersLeftText, RESTORE_REFUSED } from "@/lib/deleted-record";
import { restoreKeyboard } from "@/lib/notify";

import { restoreRecordCallback } from "../commands/restoreRecord";
import { CHAT_ID, dbGroup, dbUser, expectAllCallsStubbed, testBot } from "./harness";

const { restorableGroupId, restoreRecord, pickedGroup, privateConfirmation, state } = vi.hoisted(
  () => ({
    restorableGroupId: vi.fn(async (_id: number): Promise<number | null> => 7),
    restoreRecord: vi.fn(async (..._args: unknown[]) => ({})),
    pickedGroup: vi.fn(async (_user: number, _group: number): Promise<unknown> => null),
    privateConfirmation: vi.fn(async () => ({ text: "✓ 已記到「Test」", reply_markup: undefined })),
    state: { noticeMessageId: 40 as number | null },
  }),
);
vi.mock("@/db", () => ({
  db: { select: () => ({ from: () => ({ where: async () => [state] }) }) },
}));
vi.mock("@/lib/records/restore", () => ({ restorableGroupId, restoreRecord }));
vi.mock("../myGroups", () => ({ pickedGroup, memberGroups: vi.fn() }));
vi.mock("../commands/add", () => ({ privateConfirmation }));

beforeEach(() => {
  vi.clearAllMocks();
  state.noticeMessageId = 40;
});
afterEach(() => {
  expectAllCallsStubbed();
});

function bot(rows?: Parameters<typeof testBot>[1]) {
  const t = testBot(restoreRecordCallback, rows);
  for (const m of ["answerCallbackQuery", "editMessageText", "editMessageReplyMarkup"]) {
    t.answer(m, () => true);
  }
  return t;
}
const inPrivate = {
  message_id: 40,
  chat: { id: 1001, type: "private" as const, first_name: "Alice" },
};

describe("↺ 復原", () => {
  it("is on the message a deleted record leaves, and its data reads back", () => {
    const keyboard = JSON.stringify(restoreKeyboard(12));
    expect(keyboard).toContain(BTN.restore);
    expect(keyboard).toContain(restoreCallback(12));
    expect(RESTORE_CALLBACK.exec(restoreCallback(12))?.[1]).toBe("12");
  });

  it("restores as the person who pressed, and leaves the message to the notify layer", async () => {
    const t = bot();
    await t.press(restoreCallback(12), { extra: { message_id: 40 } });

    expect(restoreRecord).toHaveBeenCalledWith(
      7,
      12,
      expect.objectContaining({ actor: { userId: 1, source: "bot" }, api: expect.anything() }),
    );
    expect(t.callsOf("answerCallbackQuery")).toEqual([expect.objectContaining({ text: "已復原" })]);
    expect(t.callsOf("editMessageText")).toEqual([]);
    expect(t.callsOf("editMessageReplyMarkup")).toEqual([]);
  });

  it("drops the button when the record came back as another message", async () => {
    state.noticeMessageId = 99;
    const t = bot();
    await t.press(restoreCallback(12), { extra: { message_id: 40 } });
    expect(t.callsOf("editMessageReplyMarkup")).toEqual([
      expect.objectContaining({ chat_id: CHAT_ID, message_id: 40 }),
    ]);
  });

  it("refuses another group's record, and one that doesn't exist", async () => {
    for (const groupId of [8, null]) {
      restorableGroupId.mockResolvedValueOnce(groupId);
      const t = bot();
      await t.press(restoreCallback(12));
      expect(t.callsOf("answerCallbackQuery")).toEqual([
        expect.objectContaining({ text: RESTORE_REFUSED.gone, show_alert: true }),
      ]);
    }
    expect(restoreRecord).not.toHaveBeenCalled();
  });

  it("says why it can't, within Telegram's 200 characters", async () => {
    // The odd one out puts the cut inside an emoji if it counts UTF-16 units.
    for (const name of ["很".repeat(30), "🍜".repeat(15), `a${"🍜".repeat(15)}`]) {
      const reason = membersLeftText(Array.from({ length: 9 }, () => name));
      restoreRecord.mockRejectedValueOnce(new ConflictError(reason));
      const t = bot();
      await t.press(restoreCallback(12));
      const [answer] = t.callsOf("answerCallbackQuery");
      expect(answer.show_alert).toBe(true);
      const text = String(answer.text);
      expect(text.length).toBeLessThanOrEqual(200);
      expect(text.endsWith(membersLeftText([]))).toBe(true);
      expect(text).not.toMatch(/\p{Surrogate}/u);
      expect(t.callsOf("editMessageReplyMarkup")).toEqual([]);
    }
  });

  it("brings its message up to date when the record was restored from elsewhere", async () => {
    const already = () =>
      restoreRecord.mockRejectedValueOnce(new ConflictError(RESTORE_REFUSED.already));

    already();
    pickedGroup.mockResolvedValueOnce(dbGroup());
    const own = bot({ user: dbUser(), group: undefined });
    await own.press(restoreCallback(12), { extra: inPrivate });
    expect(own.callsOf("answerCallbackQuery")).toEqual([
      expect.objectContaining({ text: RESTORE_REFUSED.already, show_alert: true }),
    ]);
    expect(own.callsOf("editMessageText")).toEqual([
      expect.objectContaining({ message_id: 40, text: "✓ 已記到「Test」" }),
    ]);

    // In the group: only a leftover message loses its button, never the record's own card.
    for (const [noticeMessageId, edits] of [
      [99, 1],
      [40, 0],
    ]) {
      already();
      state.noticeMessageId = noticeMessageId;
      const t = bot();
      await t.press(restoreCallback(12), { extra: { message_id: 40 } });
      expect(t.callsOf("editMessageReplyMarkup")).toHaveLength(edits);
    }
  });

  it("in a private chat, asks for membership and puts the confirmation back", async () => {
    const outsider = bot({ user: dbUser(), group: undefined });
    await outsider.press(restoreCallback(12), { extra: inPrivate });
    expect(restoreRecord).not.toHaveBeenCalled();

    pickedGroup.mockResolvedValueOnce(dbGroup());
    const t = bot({ user: dbUser(), group: undefined });
    await t.press(restoreCallback(12), { extra: inPrivate });
    expect(restoreRecord).toHaveBeenCalledOnce();
    expect(t.callsOf("editMessageText")).toEqual([
      expect.objectContaining({ message_id: 40, text: "✓ 已記到「Test」" }),
    ]);
  });
});
