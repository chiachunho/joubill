import { beforeEach, describe, expect, it, vi } from "vitest";

import { parseStartParam } from "@/lib/deep-link";
import { receiptLinks } from "@/lib/mcp/receipt-links";
import { focusesReceipts } from "@/lib/record-path";

const botUsername = vi.hoisted(() => vi.fn());
vi.mock("@/lib/bot-username", () => ({ botUsername }));
vi.mock("@/bot/api", () => ({ getBotApi: () => ({}) }));

const CHAT = -1001234567890;
const telegramGroup = { id: 3, chatType: "telegram" as const, chatId: String(CHAT) };

beforeEach(() => {
  botUsername.mockReset().mockResolvedValue("joubill_bot");
});

describe("receiptLinks", () => {
  it("opens both apps at the expense's receipt photos", async () => {
    const { uploadUrl, telegramUrl } = await receiptLinks(telegramGroup, 41);

    const web = new URL(uploadUrl);
    expect(web.pathname).toBe("/app/groups/3/expenses/41/edit");
    expect(focusesReceipts(web.searchParams)).toBe(true);

    expect(parseStartParam(new URL(telegramUrl!).searchParams.get("startapp"))).toEqual({
      kind: "group",
      telegramChatId: CHAT,
      record: { kind: "expense", id: 41 },
      focus: "receipts",
    });
  });
});
