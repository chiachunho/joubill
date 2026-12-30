import { viaText } from "@/lib/app-ui";
import { labelUser } from "@/lib/label";
import { formatMoney } from "@/lib/money";
import type { PushAction } from "@/lib/push-plan";
import { openedFromPush } from "@/lib/pwa";
import { diffRecords, type RecordSnapshot } from "@/lib/record-audit";
import type { NoticeLeg, NoticePerson, NoticeRecord } from "@/lib/record-notice";
import { recordPath } from "@/lib/record-path";

/**
 * The text of one push notification, written for the person receiving it (issue #67): 你分
 * ¥3,000, not "A, B and C split it". Pure and plain text (a notification renders no
 * HTML), so it is unit-tested and needs no escaping.
 *
 * The payload's shape is read by `public/sw.js`: `{ title, body, url, tag }`.
 */

export type PushPayload = {
  /** The group's name: on a lock screen, which trip or flat comes first. */
  title: string;
  body: string;
  /** Where a tap opens, a path inside the Web App. */
  url: string;
  /** One per record, so a later notification about it replaces the earlier one. */
  tag: string;
};

export type PushNoticeInput = {
  action: PushAction;
  groupId: number;
  groupTitle: string;
  recordId: number;
  before: RecordSnapshot | null;
  after: RecordSnapshot | null;
  actor: NoticePerson | null;
  /** The AI assistant the actor worked through, when it was one (issue #150). */
  via?: string | null;
  creatorId: number | null;
  recipientId: number;
};

/** The tag and Web Push topic for a record; the topic header allows at most 32 characters. */
export function recordPushTag(recordId: number): string {
  return `r${recordId}`;
}

/**
 * Where tapping a notification about a record opens. A deleted record has only its history.
 * Marked with `openedFromPush` so the iPhone home-screen app's launch redirect stays on it.
 */
export function recordPushUrl(
  action: PushAction,
  type: NoticeRecord["type"],
  groupId: number,
  recordId: number,
): string {
  if (action === "deleted") {
    return openedFromPush(`/app/groups/${groupId}/activity?record=${recordId}`);
  }
  return openedFromPush(recordPath("/app", type, groupId, recordId));
}

function money(amount: number, currency: string): string {
  return formatMoney(amount, currency);
}

function legOf(legs: NoticeLeg[], userId: number): NoticeLeg | undefined {
  return legs.find((leg) => leg.user.userId === userId);
}

/** 「燒肉晚餐」¥12,000, or 一筆 ¥12,000 when there is no description. */
function what(record: NoticeRecord): string {
  const amount = money(record.amount, record.currency);
  return record.description ? `「${record.description}」${amount}` : `一筆 ${amount}`;
}

/** ，你分 ¥3,000 / ，記你付了 … — the recipient's own part, when they have one. */
function yourPart(record: NoticeRecord, recipientId: number): string {
  if (record.type === "refund") {
    const back = legOf(record.payers, recipientId);
    return back ? `，你分回 ${money(back.amount, record.currency)}` : "";
  }
  const split = legOf(record.splits, recipientId);
  if (split) return `，你分 ${money(split.amount, record.currency)}`;
  const paid = legOf(record.payers, recipientId);
  if (paid) return `，記你付了 ${money(paid.amount, record.currency)}`;
  return "";
}

/** "小明 還你 NT$4,500" / "小明 還 阿花 NT$4,500", with 你 for the recipient. */
function transfer(record: NoticeRecord, recipientId: number): string {
  const from = record.payers[0]?.user ?? null;
  const to = record.splits[0]?.user ?? null;
  const toLabel = labelUser(to, recipientId);
  return `${labelUser(from, recipientId)} 還${toLabel === "你" ? "你" : ` ${toLabel}`} ${money(record.amount, record.currency)}`;
}

/** 你記的, when someone else changed a record the recipient had recorded. */
function yours(input: PushNoticeInput): string {
  return input.creatorId === input.recipientId ? "你記的" : "";
}

function createdBody(input: PushNoticeInput, record: NoticeRecord, actorName: string): string {
  if (record.type === "settlement") {
    const fromId = record.payers[0]?.user.userId;
    const line = transfer(record, input.recipientId);
    // The sender recording their own repayment needs no "who recorded it".
    return fromId === input.actor?.userId ? line : `${actorName} 記了：${line}`;
  }
  return `${actorName} 記了${what(record)}${yourPart(record, input.recipientId)}`;
}

/** Longest before / after value a notification quotes, in code points. */
const PUSH_VALUE_MAX = 40;

/**
 * A changed value as a notification quotes it. A 備註 can run to 1,000 characters; quoted
 * whole on both sides it would pass the push service's ~4 KB payload limit and the
 * notification would be refused. Cut by code point so an emoji isn't split in half.
 */
function clip(value: string): string {
  const chars = Array.from(value.replace(/\s+/g, " "));
  return chars.length > PUSH_VALUE_MAX
    ? `${chars.slice(0, PUSH_VALUE_MAX).join("")}…`
    : chars.join("");
}

function updatedBody(
  input: PushNoticeInput,
  before: RecordSnapshot,
  after: RecordSnapshot,
  actorName: string,
): string {
  const kind = after.type === "settlement" ? "還款" : after.type === "refund" ? "退稅" : "";
  const name = after.description ? `「${after.description}」` : kind || "一筆紀錄";
  const changes = diffRecords(before, after);
  const first = changes[0];
  const summary = first
    ? `：${first.label} ${clip(first.before)} → ${clip(first.after)}${changes.length > 1 ? ` 等 ${changes.length} 項` : ""}`
    : "";
  return `${actorName} 修改了${yours(input)}${name}${summary}`;
}

/** A record gone or brought back: the same sentence under `verb`. */
function wholeRecordBody(
  verb: "刪除了" | "復原了",
  input: PushNoticeInput,
  record: NoticeRecord,
  actorName: string,
): string {
  if (record.type === "settlement") {
    return `${actorName} ${verb}${yours(input)}還款：${transfer(record, input.recipientId)}`;
  }
  const part = yourPart(record, input.recipientId);
  return `${actorName} ${verb}${yours(input)}${what(record)}${part ? `（${part.slice(1)}）` : ""}`;
}

/** Null when the snapshots needed for this action are missing. */
export function formatPushNotice(input: PushNoticeInput): PushPayload | null {
  const record = input.after ?? input.before;
  if (!record) return null;
  // 「小明 透過 Claude 記了…」: the same words as the group card.
  const actorName = `${labelUser(input.actor)}${input.via ? ` ${viaText(input.via)}` : ""}`;

  let body: string;
  if (input.action === "created") {
    if (!input.after) return null;
    body = createdBody(input, input.after, actorName);
  } else if (input.action === "updated") {
    if (!input.before || !input.after) return null;
    body = updatedBody(input, input.before, input.after, actorName);
  } else if (input.action === "restored") {
    if (!input.after) return null;
    body = wholeRecordBody("復原了", input, input.after, actorName);
  } else {
    if (!input.before) return null;
    body = wholeRecordBody("刪除了", input, input.before, actorName);
  }

  return {
    title: input.groupTitle,
    body,
    url: recordPushUrl(input.action, record.type, input.groupId, input.recordId),
    tag: recordPushTag(input.recordId),
  };
}
