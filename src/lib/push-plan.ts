import type { NoticeRecord } from "@/lib/record-notice";

/**
 * Who should get a push notification about a change to one record (issue #67). Pure, so the
 * rule is unit-tested; `src/lib/push.ts` then drops anyone who muted the group or has no
 * device subscribed.
 *
 * Push is a personal nudge, not a feed: the group's chat message (and the activity page) are
 * where everyone sees everything. So only people the change actually touches are notified:
 *
 * - **created**: everyone on the record, as a payer or in the split.
 * - **updated**: everyone on it before *or* after the edit (someone taken off the split
 *   needs to know as much as someone added), plus whoever recorded it.
 * - **deleted** and **restored**: everyone who was on it, plus whoever recorded it.
 *
 * The person who made the change is never notified about it.
 */

export type PushAction = "created" | "updated" | "deleted" | "restored";

export type PushPlanInput = {
  action: PushAction;
  before: NoticeRecord | null;
  after: NoticeRecord | null;
  /** `expenses.created_by`; null when that user is gone. */
  creatorId: number | null;
  actorId: number;
};

function involved(record: NoticeRecord | null): number[] {
  if (!record) return [];
  return [...record.payers, ...record.splits].map((leg) => leg.user.userId);
}

export function pushRecipients(input: PushPlanInput): number[] {
  const ids = new Set<number>([...involved(input.before), ...involved(input.after)]);
  if (input.action !== "created" && input.creatorId != null) ids.add(input.creatorId);
  ids.delete(input.actorId);
  return [...ids].sort((a, b) => a - b);
}

/**
 * Which of the four kinds of change a push is, for the person it is about (個人設定 → 通知 →
 * 通知類型). Each kind is one switch of theirs (`PUSH_KIND_COLUMN`).
 *
 * - `shared`: someone recorded something you are on (expense, refund, or a repayment you paid).
 * - `repayment`: someone recorded that they paid *you* back.
 * - `mineChanged`: someone else edited, deleted or restored a record you recorded.
 * - `sharedChanged`: someone edited, deleted or restored a record you are on but did not record.
 */
export type PushKind = "shared" | "repayment" | "mineChanged" | "sharedChanged";

export function pushKind(input: {
  action: PushAction;
  before: NoticeRecord | null;
  after: NoticeRecord | null;
  creatorId: number | null;
  recipientId: number;
}): PushKind {
  if (input.action !== "created") {
    return input.creatorId === input.recipientId ? "mineChanged" : "sharedChanged";
  }
  const record = input.after ?? input.before;
  const receiver = record?.type === "settlement" ? record.splits[0]?.user.userId : undefined;
  return receiver === input.recipientId ? "repayment" : "shared";
}
