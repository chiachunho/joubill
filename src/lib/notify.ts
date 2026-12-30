import { eq } from "drizzle-orm";
import { type Api, InlineKeyboard } from "grammy";

import { renderCard } from "@/bot/expenseCard";
import { db } from "@/db";
import {
  expensePayers,
  expenseReceipts,
  expenses,
  expenseSplits,
  groups,
  ledgerArchives,
  users,
} from "@/db/schema";
import { botUsername } from "@/lib/bot-username";
import { button, restoreCallback } from "@/lib/buttons";
import { telegramChatId } from "@/lib/chat";
import { refundLink, settlementLink } from "@/lib/deep-link";
import { n } from "@/lib/money";
import { type ChatTarget, sendToGroupChat } from "@/lib/notice-thread";
import { resolveReceiptFileIds } from "@/lib/receipts";
import { type RecordSnapshot } from "@/lib/record-audit";
import {
  formatArchivedLine,
  formatDeletedNotice,
  formatRefundNotice,
  formatSettlementNotice,
  type NoticeLeg,
  type NoticePerson,
  recordKind,
} from "@/lib/record-notice";
import { loadCreatedVia } from "@/lib/record-via";

/**
 * Group-chat messages for records (expenses and settlements).
 *
 * Every record owns exactly one message in the group chat, tracked by
 * `expenses.notice_message_id`:
 *   created → send it and remember the message_id
 *   edited  → edit that same message in place
 *   deleted → edit it into a "🗑 已刪除 …" line with ↺ 復原, never remove it
 *
 * An expense renders as the **expense card** (`src/bot/expenseCard.ts`) — the
 * same text and buttons `/add` posts, so an edit made in the Mini App refreshes
 * the card rather than replacing it with something poorer. `/add` binds its own
 * card via `rememberNoticeMessage`, so a bot-created expense never gets a
 * duplicate. Settlements have no card and render through
 * `formatSettlementNotice`.
 *
 * Notifications are silent: the bot's api middleware (src/bot/index.ts) stamps
 * `disable_notification: true` on every `send*` call, and nothing here overrides
 * it. `editMessageText` never pings by design.
 *
 * Every entry point swallows its errors — a chat the bot was kicked from, or a
 * message someone deleted, must never fail the API request that triggered it.
 */

/**
 * Anything that can run a select: the pooled `db`, or an open transaction.
 * Callers that need a snapshot to line up exactly with a write pass their
 * transaction, so a concurrent edit can't slip in between the two.
 */
export type Executor = Pick<typeof db, "select">;

export type LoadedNotice = {
  recordId: number;
  groupId: number;
  /** NULL for a group made on the web: the record is still loaded (the audit log needs it), but there is no chat to write into. */
  chatId: number | null;
  /** The topic a new message goes to (記帳通知發送位置); null for General. */
  noticeThreadId: number | null;
  noticeMessageId: number | null;
  /** Who recorded it, for the deleted-record line. */
  creator: NoticePerson | null;
  /** The AI assistant it was entered through (issue #150), or null for a person's own entry. */
  createdVia: string | null;
  /** 封存 (issue #210): the archive it is in. Optional, so a snapshot built elsewhere reads as not archived. */
  archive?: { id: number; name: string } | null;
  /**
   * Full snapshot rather than just what the message renders. The audit log
   * (`src/lib/record-mutation.ts`) stores this same object as its before/after,
   * so there is exactly one loader and one shape — a change can't be described
   * one way in the chat and another way in the log.
   */
  record: RecordSnapshot;
};

/**
 * Loads everything needed to render one record's message.
 *
 * Callers handling a deletion must call this *before* deleting the row — the
 * record (and its message id) are gone afterwards.
 */
export async function loadNoticeRecord(
  recordId: number,
  exec: Executor = db,
): Promise<LoadedNotice | null> {
  const creatorUser = users;

  const [row] = await exec
    .select({
      id: expenses.id,
      groupId: expenses.groupId,
      type: expenses.type,
      amount: expenses.amount,
      currency: expenses.currency,
      description: expenses.description,
      note: expenses.note,
      refundOf: expenses.refundOfExpenseId,
      spentAt: expenses.spentAt,
      fxRate: expenses.fxRate,
      fxQuote: expenses.fxQuote,
      receiptFileId: expenses.receiptFileId,
      noticeMessageId: expenses.noticeMessageId,
      archiveId: ledgerArchives.id,
      archiveName: ledgerArchives.name,
      chatType: groups.chatType,
      chatId: groups.chatId,
      noticeThreadId: groups.noticeThreadId,
      creatorId: creatorUser.id,
      creatorDisplayName: creatorUser.displayName,
      creatorFirstName: creatorUser.firstName,
      creatorLastName: creatorUser.lastName,
      creatorUsername: creatorUser.username,
      creatorTelegramId: creatorUser.telegramId,
    })
    .from(expenses)
    .innerJoin(groups, eq(groups.id, expenses.groupId))
    .leftJoin(creatorUser, eq(creatorUser.id, expenses.createdBy))
    .leftJoin(ledgerArchives, eq(ledgerArchives.id, expenses.archiveId))
    .where(eq(expenses.id, recordId));

  if (!row) return null;
  // A group outside Telegram has no chat: callers that write messages skip on a null `chatId`,
  // but the snapshot itself must still load or the audit row for the record is never written.
  const chatId = telegramChatId(row);

  const [payerRows, splitRows, receiptRows, viaByRecord] = await Promise.all([
    exec
      .select({
        amount: expensePayers.amount,
        userId: users.id,
        displayName: users.displayName,
        firstName: users.firstName,
        lastName: users.lastName,
        username: users.username,
        telegramId: users.telegramId,
      })
      .from(expensePayers)
      .innerJoin(users, eq(users.id, expensePayers.payerId))
      .where(eq(expensePayers.expenseId, recordId))
      .orderBy(expensePayers.id),
    exec
      .select({
        amount: expenseSplits.amount,
        userId: users.id,
        displayName: users.displayName,
        firstName: users.firstName,
        lastName: users.lastName,
        username: users.username,
        telegramId: users.telegramId,
      })
      .from(expenseSplits)
      .innerJoin(users, eq(users.id, expenseSplits.debtorId))
      .where(eq(expenseSplits.expenseId, recordId))
      .orderBy(expenseSplits.id),
    exec
      .select({ fileId: expenseReceipts.fileId })
      .from(expenseReceipts)
      .where(eq(expenseReceipts.expenseId, recordId)),
    loadCreatedVia([recordId], exec),
  ]);

  const toLeg = (r: (typeof payerRows)[number]): NoticeLeg => ({
    amount: n(r.amount),
    user: {
      userId: r.userId,
      displayName: r.displayName,
      firstName: r.firstName,
      lastName: r.lastName,
      username: r.username,
      telegramId: r.telegramId,
    },
  });

  return {
    recordId: row.id,
    groupId: row.groupId,
    chatId,
    noticeThreadId: row.noticeThreadId,
    noticeMessageId: row.noticeMessageId,
    creator:
      row.creatorId != null
        ? {
            userId: row.creatorId,
            displayName: row.creatorDisplayName,
            firstName: row.creatorFirstName!,
            lastName: row.creatorLastName,
            username: row.creatorUsername,
            telegramId: row.creatorTelegramId,
          }
        : null,
    createdVia: viaByRecord.get(recordId) ?? null,
    archive:
      row.archiveId != null && row.archiveName != null
        ? { id: row.archiveId, name: row.archiveName }
        : null,
    record: {
      type: recordKind(row.type),
      amount: n(row.amount),
      currency: row.currency,
      description: row.description,
      note: row.note,
      ...(row.refundOf != null && { refundOf: row.refundOf }),
      spentAt: row.spentAt,
      fxRate: row.fxRate != null ? n(row.fxRate) : null,
      fxQuote: row.fxQuote,
      receipts: resolveReceiptFileIds(
        receiptRows.map((r) => r.fileId),
        row.receiptFileId,
      ).length,
      payers: payerRows.map(toLeg),
      splits: splitRows.map(toLeg),
    },
  };
}

/** Shapes a `users` row as the person performing a deletion. */
export function deleterOf(u: {
  id: number;
  displayName: string | null;
  firstName: string;
  lastName: string | null;
  username: string | null;
  telegramId: number | null;
}): NoticePerson {
  return {
    userId: u.id,
    displayName: u.displayName,
    firstName: u.firstName,
    lastName: u.lastName,
    username: u.username,
    telegramId: u.telegramId,
  };
}

/** Binds a group message to a record so later edits update that same message. */
export async function rememberNoticeMessage(recordId: number, messageId: number): Promise<void> {
  await db
    .update(expenses)
    .set({ noticeMessageId: messageId })
    .where(eq(expenses.id, recordId))
    .catch(() => undefined);
}

/** The 編輯 / 刪除 buttons on a settlement or refund notice (expenses get the card's own). */
function settlementKeyboard(
  username: string,
  loaded: LoadedNotice & { chatId: number },
): InlineKeyboard {
  const url =
    loaded.record.type === "refund"
      ? refundLink(username, loaded.chatId, loaded.recordId)
      : settlementLink(username, loaded.chatId, loaded.recordId);
  // 封存 (issue #210): an archived record can't be edited or deleted, so only the link stays.
  if (loaded.archive) return new InlineKeyboard().url(button("appView"), url);
  return new InlineKeyboard()
    .url(button("appEdit"), url)
    .text(button("delete"), `del_exp:${loaded.recordId}`);
}

/** ↺ 復原, the one button on a deleted record's message. */
export function restoreKeyboard(recordId: number): InlineKeyboard {
  return new InlineKeyboard().text(button("restore"), restoreCallback(recordId));
}

type Rendered = { text: string; reply_markup: InlineKeyboard | undefined };

/**
 * Expenses render as the card `/add` posts, settlements as their own notice.
 * Returns null when the bot's username can't be resolved (both kinds need it
 * for the Mini App deep link).
 */
async function render(
  api: Api,
  loaded: LoadedNotice & { chatId: number },
): Promise<Rendered | null> {
  const username = await botUsername(api);
  if (!username) return null;

  if (loaded.record.type === "refund" || loaded.record.type === "settlement") {
    const via = loaded.createdVia ? { creator: loaded.creator, via: loaded.createdVia } : null;
    const text =
      loaded.record.type === "refund"
        ? formatRefundNotice(loaded.record, via)
        : formatSettlementNotice(loaded.record, via);
    return {
      text: loaded.archive ? `${text}\n\n${formatArchivedLine(loaded.archive.name)}` : text,
      reply_markup: settlementKeyboard(username, loaded),
    };
  }

  const card = await renderCard(
    { botUsername: username, chatId: loaded.chatId },
    loaded.recordId,
    "default",
  );
  return card ? { text: card.text, reply_markup: card.reply_markup } : null;
}

function targetOf(loaded: LoadedNotice, chatId: number): ChatTarget {
  return { groupId: loaded.groupId, chatId, threadId: loaded.noticeThreadId };
}

/** Telegram's "nothing changed" rejection — an edit no-op, not a failure. */
function isNotModified(err: unknown): boolean {
  return err instanceof Error && err.message.includes("message is not modified");
}

/** Posts the message for a freshly created record and remembers its message id. */
export async function sendRecordNotice(api: Api, recordId: number): Promise<void> {
  try {
    const loaded = await loadNoticeRecord(recordId);
    if (!loaded || loaded.chatId === null) return;
    const chatId = loaded.chatId;
    const rendered = await render(api, { ...loaded, chatId });
    if (!rendered) return;

    const sent = await sendToGroupChat(api, targetOf(loaded, chatId), (thread) =>
      api.sendMessage(chatId, rendered.text, {
        ...thread,
        parse_mode: "HTML",
        reply_markup: rendered.reply_markup,
      }),
    );
    await rememberNoticeMessage(recordId, sent.message_id);
  } catch (err) {
    console.error("[notify] sendRecordNotice failed:", err);
  }
}

/**
 * Rewrites the record's existing message in place. Falls back to posting a
 * fresh one when there is nothing to edit — records predating this feature, a
 * message someone deleted, or one Telegram refuses to edit.
 *
 * An expense card is re-rendered in `default` mode, so a card someone had left
 * open on the ☰ panel collapses back to the summary view. That is intended:
 * the panel's state is a UI mode, not part of the record.
 *
 * `repost: false` only ever edits: with no message, or one Telegram won't edit, it does
 * nothing. A bulk refresh (a member merge) must not post a first message for every old
 * record it happens to touch.
 */
export async function updateRecordNotice(
  api: Api,
  recordId: number,
  { repost = true }: { repost?: boolean } = {},
): Promise<void> {
  try {
    const loaded = await loadNoticeRecord(recordId);
    if (!loaded || loaded.chatId === null) return;
    const chatId = loaded.chatId;
    const rendered = await render(api, { ...loaded, chatId });
    if (!rendered) return;

    if (loaded.noticeMessageId != null) {
      try {
        // editMessageText drops the keyboard unless it is passed again.
        await api.editMessageText(chatId, loaded.noticeMessageId, rendered.text, {
          parse_mode: "HTML",
          reply_markup: rendered.reply_markup,
        });
        return;
      } catch (err) {
        // An edit that changes nothing is a success, not a reason to re-post.
        if (isNotModified(err)) return;
      }
    }
    if (!repost) return;

    // A re-post is a new message, so it goes where new messages go now, not where the old one was.
    const sent = await sendToGroupChat(api, targetOf(loaded, chatId), (thread) =>
      api.sendMessage(chatId, rendered.text, {
        ...thread,
        parse_mode: "HTML",
        reply_markup: rendered.reply_markup,
      }),
    );
    await rememberNoticeMessage(recordId, sent.message_id);
  } catch (err) {
    console.error("[notify] updateRecordNotice failed:", err);
  }
}

/**
 * Replaces a deleted record's message with the tombstone line, keeping the
 * message itself. Takes a snapshot loaded *before* the row was removed.
 */
export async function markNoticeDeleted(
  api: Api,
  snapshot: LoadedNotice | null,
  deleter: NoticePerson,
  deleterVia: string | null = null,
): Promise<void> {
  if (!snapshot?.noticeMessageId || snapshot.chatId === null) return;
  try {
    await api.editMessageText(
      snapshot.chatId,
      snapshot.noticeMessageId,
      formatDeletedNotice({
        record: snapshot.record,
        creator: snapshot.creator,
        deleter,
        creatorVia: snapshot.createdVia,
        deleterVia,
      }),
      { parse_mode: "HTML", reply_markup: restoreKeyboard(snapshot.recordId) },
    );
  } catch (err) {
    if (!isNotModified(err)) console.error("[notify] markNoticeDeleted failed:", err);
  }
}
