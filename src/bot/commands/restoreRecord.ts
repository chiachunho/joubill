import { eq } from "drizzle-orm";
import { Composer } from "grammy";

import { db } from "@/db";
import { expenses, type Group } from "@/db/schema";
import { ConflictError, NotFoundError } from "@/lib/auth/errors";
import { RESTORE_CALLBACK, TOAST } from "@/lib/buttons";
import { RESTORE_REFUSED } from "@/lib/deleted-record";
import { restorableGroupId, restoreRecord } from "@/lib/records/restore";

import { actorOf } from "../actor";
import type { BotContext } from "../context";
import { groupForButton } from "../groupPicker";
import { privateConfirmation } from "./add";

export const restoreRecordCallback = new Composer<BotContext>();

/** The most text Telegram takes in a callback answer; a longer one is an error. */
const ALERT_MAX = 200;

/**
 * Cuts from the middle: a refusal ends with its reason, after a list of names of any length.
 * Whole characters only, since Telegram rejects half an emoji.
 */
function fitAlert(text: string): string {
  if (text.length <= ALERT_MAX) return text;
  const chars = [...text];
  const tail = `…${chars.slice(-20).join("")}`;
  let head = "";
  for (const c of chars) {
    if (head.length + c.length + tail.length > ALERT_MAX) break;
    head += c;
  }
  return head + tail;
}

// The ↺ 復原 button on the message a deleted record leaves, in the group's chat or on the
// confirmation of a private-chat /add. Any member may, as with ⊗ 刪除.
restoreRecordCallback.callbackQuery(RESTORE_CALLBACK, async (ctx) => {
  const recordId = Number(ctx.match[1]);
  const refuse = (text: string) =>
    ctx.answerCallbackQuery({ text: fitAlert(text), show_alert: true });

  if (!ctx.dbUser) {
    await refuse(TOAST.unknownUser);
    return;
  }
  // Callback data proves nothing by itself: the record must be this chat's (deleteExpense.ts).
  const groupId = await restorableGroupId(recordId);
  const group = groupId != null ? await groupForButton(ctx, groupId) : null;
  if (!group) {
    await refuse(RESTORE_REFUSED.gone);
    return;
  }

  try {
    // With an api, unlike a delete: the record's own message, which is normally the one this
    // button is on, turns back into the record through the notify layer, and so do its refunds'.
    await restoreRecord(group.id, recordId, { actor: actorOf(ctx), api: ctx.api });
  } catch (err) {
    if (!(err instanceof ConflictError) && !(err instanceof NotFoundError)) throw err;
    await refuse(err.message);
    // Restored from somewhere else: this message still says it is deleted.
    if (err.message === RESTORE_REFUSED.already) await refreshMessage(ctx, group, recordId);
    return;
  }
  await ctx.answerCallbackQuery({ text: "已復原" });
  await refreshMessage(ctx, group, recordId);
});

/** Brings the message the button is on in line with its record, which is back in the ledger. */
async function refreshMessage(ctx: BotContext, group: Group, recordId: number) {
  if (!ctx.dbGroup) {
    const confirmation = await privateConfirmation(ctx, group, recordId);
    if (!confirmation) return;
    const { text, reply_markup } = confirmation;
    await ctx.editMessageText(text, { parse_mode: "HTML", reply_markup }).catch(() => undefined);
    return;
  }
  // A record that had no message of its own (or one Telegram wouldn't edit) was posted
  // anew, so this one keeps its struck-through line but not a button that no longer works.
  const [row] = await db
    .select({ noticeMessageId: expenses.noticeMessageId })
    .from(expenses)
    .where(eq(expenses.id, recordId));
  if (row?.noticeMessageId !== ctx.callbackQuery?.message?.message_id) {
    await ctx.editMessageReplyMarkup().catch(() => undefined);
  }
}
