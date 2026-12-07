import { eq } from "drizzle-orm";
import type { Api } from "grammy";
import { InlineKeyboard } from "grammy";

import { db } from "@/db";
import { groups } from "@/db/schema";
import { botUsername } from "@/lib/bot-username";
import { button } from "@/lib/buttons";
import { refreshClaimedNotices } from "@/lib/claim-notices";
import { archiveLink } from "@/lib/deep-link";
import { chatTargetOf, sendToGroupChat } from "@/lib/notice-thread";

/**
 * Tells the group's chat about an archive (issue #210) and turns the moved records' cards
 * read-only. Best effort, like every chat message: a group without a chat, a kicked bot or a
 * failed send never fails the request, so callers run it in `after()`.
 *
 * Only the newest cards are edited (`refreshClaimedNotices`'s cap, for the chat's rate limit);
 * an older card keeps its buttons, and every one of them answers `TOAST.archived`.
 */
export async function announceArchive(
  api: Api,
  groupId: number,
  archiveId: number,
  text: string,
  recordIds: number[],
  /** The button under the message: 開啟揪帳 into the archive, or none (a merge). */
  link: "openApp" | null,
): Promise<void> {
  try {
    const [group] = await db.select().from(groups).where(eq(groups.id, groupId));
    const target = group ? chatTargetOf(group) : null;
    if (target) {
      const username = await botUsername(api);
      const reply_markup =
        username && link
          ? new InlineKeyboard().url(button(link), archiveLink(username, target.chatId, archiveId))
          : undefined;
      await sendToGroupChat(api, target, (thread) =>
        api.sendMessage(target.chatId, text, { ...thread, parse_mode: "HTML", reply_markup }),
      );
    }
  } catch (err) {
    console.error("[archive-notice] send failed:", err);
  }
  await refreshClaimedNotices(api, recordIds);
}
