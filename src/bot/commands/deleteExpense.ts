import { eq } from "drizzle-orm";
import { Composer } from "grammy";

import { db } from "@/db";
import { expenses } from "@/db/schema";
import { ArchivedRecordError, ConflictError } from "@/lib/auth/errors";
import { TOAST } from "@/lib/buttons";
import { deleterOf, restoreKeyboard } from "@/lib/notify";
import { logDeleted } from "@/lib/record-mutation";
import { formatDeletedNotice } from "@/lib/record-notice";
import { assertNoRefundsLeft, deleteRefundsOf } from "@/lib/records/refund";

import { actorOf } from "../actor";
import type { BotContext } from "../context";
import { groupForButton } from "../groupPicker";

export const deleteExpenseCallback = new Composer<BotContext>();

// The ⊗ 刪除 button, on an expense card and on a settlement notice alike, and on the
// confirmation a private-chat /add leaves.
deleteExpenseCallback.callbackQuery(/^del_exp:(\d+)$/, async (ctx) => {
  const recordId = Number(ctx.match[1]);
  const user = ctx.dbUser;

  if (!user) {
    await ctx.answerCallbackQuery({ text: TOAST.unknownUser, show_alert: true });
    return;
  }

  // Callback data is attacker-controlled, so the id alone proves nothing: without
  // this the button would delete an expense belonging to any other group. The
  // bot-side equivalent of the REST layer's assertGroupMember.
  const [target] = await db
    .select({ groupId: expenses.groupId, archiveId: expenses.archiveId })
    .from(expenses)
    .where(eq(expenses.id, recordId));
  // In a group's chat it must be that group's record; in a private chat the presser must
  // be a member of the record's group (groupForButton covers both).
  if (!target || !(await groupForButton(ctx, target.groupId))) {
    await ctx.answerCallbackQuery({ text: TOAST.recordGone, show_alert: true });
    return;
  }
  if (target.archiveId != null) {
    await ctx.answerCallbackQuery({ text: TOAST.archived, show_alert: true });
    return;
  }

  // Anyone in the group may delete — see CLAUDE.md. What replaces the lock is
  // attribution: the log records who removed it, and the message left behind
  // says so too, so a wrong deletion is visible in the chat, with ↺ 復原 under it.
  //
  // In the group, `null` api: the message to rewrite is the card this button sits on,
  // edited below. From a private chat the group's card is elsewhere, so the notify
  // layer turns it into the tombstone, as for a delete made in the app. logDeleted
  // hands back the snapshot it took before the row (and its payers/splits,
  // cascade-deleted by FK) disappeared.
  const inGroup = ctx.dbGroup !== undefined;
  // An expense's refunds go first, each with its own audit row and tombstone; the
  // foreign key refuses the expense's delete otherwise.
  let notice;
  try {
    await deleteRefundsOf(recordId, user, { actor: actorOf(ctx), api: ctx.api });
    notice = await logDeleted(
      inGroup ? null : ctx.api,
      recordId,
      actorOf(ctx),
      user,
      async (tx) => {
        // A refund recorded since deleteRefundsOf ran: refuse rather than fail on the key.
        await assertNoRefundsLeft(tx, recordId);
        await tx.delete(expenses).where(eq(expenses.id, recordId));
      },
    );
  } catch (err) {
    if (err instanceof ArchivedRecordError) {
      await ctx.answerCallbackQuery({ text: TOAST.archived, show_alert: true });
      return;
    }
    if (!(err instanceof ConflictError)) throw err;
    await ctx.answerCallbackQuery({ text: "剛剛有人記了退稅，請再按一次刪除", show_alert: true });
    return;
  }

  await ctx.answerCallbackQuery({ text: "已刪除" });
  if (!notice) return;

  // Editing "the" message hits the card this button sits on. Rendered through the same
  // shared formatter the API's DELETE uses, so a record deleted from the Mini
  // App leaves an identical message.
  await ctx
    .editMessageText(
      formatDeletedNotice({
        record: notice.record,
        creator: notice.creator,
        deleter: deleterOf(user),
        creatorVia: notice.createdVia,
      }),
      { parse_mode: "HTML", reply_markup: restoreKeyboard(recordId) },
    )
    .catch(() => undefined);
});
