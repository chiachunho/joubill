import { viaText } from "@/lib/app-ui";
import { labelUser, type Profile } from "@/lib/label";
import { formatMoney } from "@/lib/money";
import { escapeHtml, mention } from "@/lib/telegram-html";

/**
 * Group-chat message text for records, for the cases the expense card doesn't
 * cover. Pure — no DB, no network — so it is unit-tested directly and can be
 * called from both the bot and the API route handlers.
 *
 * Expenses render through `renderCard` (`src/bot/expenseCard.ts`) instead: it is
 * the richer, interactive version and there must be exactly one renderer for a
 * given message, or an edit would rewrite a card into something else. What lives
 * here is the settlement notice (no card exists for settlements) and the
 * deleted-record line, which is shared by both kinds.
 */

export type NoticePerson = {
  /** Required so a snapshot stored in the audit log can still key an avatar or
   *  a mention later, when the name captured alongside it has gone stale. */
  userId: number;
  /** The person's chosen name as it was then. Absent from snapshots written before
   *  issue #101; `displayName()` reads a missing key as unset. */
  displayName: string | null;
  firstName: string;
  lastName?: string | null;
  username: string | null;
  telegramId: number | null;
};

export type NoticeLeg = { user: NoticePerson; amount: number };

/** The kinds of record a group's ledger holds; all are `expenses` rows. */
export type RecordKind = "expense" | "settlement" | "refund";

/** How each kind is named to a person. */
export const RECORD_KIND_LABEL: Record<RecordKind, string> = {
  expense: "支出",
  settlement: "還款",
  refund: "退稅",
};

/** Reads `expenses.type` (or a stored snapshot's) as a kind; anything unknown is an expense. */
export function recordKind(type: string | null | undefined): RecordKind {
  return type === "settlement" || type === "refund" ? type : "expense";
}

export type NoticeRecord = {
  type: RecordKind;
  amount: number;
  currency: string;
  description?: string | null;
  /** 備註. Optional because audit snapshots written before the field existed lack it. */
  note?: string | null;
  /** A refund: the expense it came back on. Kept in audit snapshots so the expense's own
   *  history can find its refunds' rows, even after a refund is deleted. */
  refundOf?: number | null;
  /** Who paid. A settlement has exactly one: the sender. A refund: the people it is
   *  shared back to. */
  payers: NoticeLeg[];
  /** Who owes. A settlement has exactly one: the receiver. A refund has exactly one: the
   *  person it was paid out to. */
  splits: NoticeLeg[];
};

function nameOf(u: NoticePerson): string {
  return mention(labelUser(u), u.telegramId);
}

function money(record: NoticeRecord): string {
  return formatMoney(record.amount, record.currency);
}

/**
 * "✦ 小明 透過 Claude 記錄": the line under a card or notice that an AI assistant entered.
 * `creator` is the person whose connection it was; a deleted account leaves just "透過 Claude 記錄".
 */
export function formatMcpLine(creator: Profile | null, via: string): string {
  const by = creator ? `${escapeHtml(labelUser(creator))} ` : "";
  return `✦ ${by}${escapeHtml(viaText(via))} 記錄`;
}

/**
 * The mark a record's card or notice carries when it has a 備註: a bare ✎ right after the
 * description (or at the end of the first line when there is none), like the list row's
 * pencil in the App. The note itself is never written into the chat, by decision: it can be
 * 1,000 characters, and a card is meant to stay a few lines. It is read in the App.
 */
export function noteMark(note: string | null | undefined): string {
  return note ? " ✎" : "";
}

/**
 * The line an archived record's card or notice ends with (封存, issue #210): where it went and
 * that it is read-only, since its only button left is 在 App 中查看.
 */
export function formatArchivedLine(archiveName: string): string {
  return `<i>已封存在「${escapeHtml(archiveName)}」，不能再修改</i>`;
}

/** The group notice for a settlement: "💸 <b>還款　NT$1,200</b>" over "A → B", plus who it was entered through when an assistant did. */
export function formatSettlementNotice(
  record: NoticeRecord,
  mcp?: { creator: Profile | null; via: string } | null,
): string {
  const from = record.payers[0]?.user;
  const to = record.splits[0]?.user;
  const lines = [`💸 <b>還款　${money(record)}</b>${noteMark(record.note)}`];
  if (from && to) lines.push(`${nameOf(from)} → ${nameOf(to)}`);
  if (mcp) lines.push(formatMcpLine(mcp.creator, mcp.via));
  return lines.join("\n");
}

/**
 * The group notice for a refund:
 *
 *   <b>藥妝 退稅</b>　小明 收到 <b>¥1,000</b>
 *   ・小明 ¥333.33
 *   ・小華 ¥333.34
 *
 * The lines are what each person gets back. Never an emoji, by decision (issue #178).
 */
export function formatRefundNotice(
  record: NoticeRecord,
  mcp?: { creator: Profile | null; via: string } | null,
): string {
  const to = record.splits[0]?.user;
  const mark = noteMark(record.note);
  const desc = record.description ? `<b>${escapeHtml(record.description)}</b>${mark}　` : "";
  const who = to ? `${nameOf(to)} 收到 ` : "";
  const lines = [`${desc}${who}<b>${money(record)}</b>${record.description ? "" : mark}`];
  for (const p of record.payers)
    lines.push(`・${nameOf(p.user)} ${formatMoney(p.amount, record.currency)}`);
  if (mcp) lines.push(formatMcpLine(mcp.creator, mcp.via));
  return lines.join("\n");
}

/** What was deleted, struck through: `晚餐　NT$600` or `還款 A → B　NT$300`. */
function whatWasDeleted(record: NoticeRecord): string {
  if (record.type === "settlement") {
    const from = record.payers[0]?.user;
    const to = record.splits[0]?.user;
    const who = from && to ? ` ${escapeHtml(labelUser(from))} → ${escapeHtml(labelUser(to))}` : "";
    return `還款${who}　${money(record)}`;
  }
  if (record.type === "refund") {
    const what = record.description ? escapeHtml(record.description) : "退稅";
    return `${what}　${money(record)}`;
  }
  return record.description ? `${escapeHtml(record.description)}　${money(record)}` : money(record);
}

/**
 * Replaces a deleted record's message. The message itself is kept, so the chat
 * stays a readable history: it says what went, who had recorded it, and who
 * removed it. That attribution is what stands in for a per-record owner lock
 * (see CLAUDE.md), so don't quietly drop the names.
 *
 *   🗑 <s>晚餐　NT$600</s>
 *   小明 記錄 · 阿華 刪除
 */
export function formatDeletedNotice(params: {
  record: NoticeRecord;
  /** Who recorded it. Left out of the text when they are also the deleter. */
  creator: (Profile & { userId: number }) | null;
  deleter: NoticePerson & { userId: number };
  /** The assistant the record was entered through, when it was. */
  creatorVia?: string | null;
  /** The assistant that did the deleting, when it was one. */
  deleterVia?: string | null;
}): string {
  const { record, creator, deleter, creatorVia, deleterVia } = params;

  const by = creator && creator.userId !== deleter.userId ? escapeHtml(labelUser(creator)) : null;
  const via = creatorVia ? escapeHtml(viaText(creatorVia)) : null;
  // Same person deleting what their own assistant entered still says so: "透過 Claude 記錄".
  const origin = by ? `${by}${via ? ` ${via}` : ""} 記錄` : via ? `${via} 記錄` : null;
  const deletedBy = `${nameOf(deleter)}${deleterVia ? ` ${escapeHtml(viaText(deleterVia))}` : ""} 刪除`;

  return `🗑 <s>${whatWasDeleted(record)}</s>\n${origin ? `${origin} · ` : ""}${deletedBy}`;
}
