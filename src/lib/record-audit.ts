import { isDay, snapshotDay } from "@/lib/day";
import { labelUser } from "@/lib/label";
import { formatMoney } from "@/lib/money";
import {
  type NoticeLeg,
  type NoticeRecord,
  RECORD_KIND_LABEL,
  recordKind,
} from "@/lib/record-notice";
import { SETTLEMENT_MODE_LABEL, type SettlementMode } from "@/lib/settlement-mode";

/**
 * What the audit log stores and how a change is described.
 *
 * Pure — no DB, no network — so both front ends and the API render a change the
 * same way and the whole thing is unit-testable. The DB side lives in
 * `src/lib/record-mutation.ts`.
 */

/**
 * Every action the log stores. A runtime list so a test can check each fits
 * `record_audit_log.action`: a longer one fails the insert, which `writeLog` swallows, so the
 * event would silently never be written (`settlement_currency_changed` once did).
 */
export const AUDIT_ACTIONS = [
  "created",
  "updated",
  "deleted",
  "restored",
  "rate_locked",
  "member_joined",
  "invite_reset",
  "chat_linked",
  "chat_unlinked",
  "timezone_changed",
  "notice_thread_changed",
  "group_renamed",
  "group_photo_changed",
  "member_claimed",
  "account_merged",
  "settlement_mode_changed",
  "settlement_currency_changed",
  "group_rate_created",
  "rate_pins_cleared",
  "ledger_archived",
  "archives_merged",
  "archive_renamed",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];
/**
 * Where a change came from. `"app"` is the Mini App / Web App; `"mcp"` is a linked
 * application writing through the MCP server (its `mcp_connection_id` says which one).
 */
export type AuditSource = "bot" | "app" | "mcp";

/**
 * The stored before/after shape.
 *
 * Deliberately `NoticeRecord` plus a few columns rather than a new type: that
 * shape already *is* this app's canonical "what this record is" summary — it is
 * what the group-chat message renders from — so the log can't drift into
 * describing records differently from every other surface. The extra fields are
 * the ones a reader of the log needs and a chat message doesn't.
 *
 * Names are captured as they were at the time. That is the point of a log: it
 * says what the record looked like then, not what it would look like now.
 */
/**
 * Why a record changed when nobody edited it directly: a refund recomputed because its
 * expense's split changed, or deleted or restored along with its expense.
 */
export type RecordCause = "parent_updated" | "parent_deleted" | "parent_restored";

export type RecordSnapshot = NoticeRecord & {
  /** Set on the side of an audit row that a cascade wrote; absent for a direct change. */
  cause?: RecordCause;
  /** `YYYY-MM-DD`. Rows logged before the date column hold an ISO instant instead; read
   *  either with `snapshotDay`. */
  spentAt: string;
  fxRate: number | null;
  fxQuote: string | null;
  /** How many receipt photos were attached. */
  receipts: number;
};

/**
 * A group-level rate lock, logged once instead of once per rewritten row.
 *
 * `expenseIds` / `settlementIds` are what make it visible from a single
 * record's history: without them a record's timeline would show an
 * unexplained jump in its converted amount, with nothing in the log to
 * account for it. See `rateLockTouches`.
 */
export type RateLockPayload = {
  kind: "rateLock";
  base: string;
  quote: string;
  /**
   * On a rate change (`PUT` / `DELETE …/rates`): the new group rate, NULL when it was deleted.
   * On a switch from 保留各幣別 back to 合併換算: the rate the records were pinned at, the one they
   * used under 保留各幣別 (NULL when that was each day's market rate).
   */
  rate: number | null;
  expenseIds: number[];
  settlementIds: number[];
};

/**
 * Per-record rates cleared in one go (issue #208), logged once for the group like a rate lock.
 * `cause` says why: 「改用」 for 自己填過匯率的 on a group rate change (`base` the currency, `rate` the new group
 * rate, null when it was deleted), a new 結算貨幣 (`base` null, every currency), a switch from
 * 保留各幣別 back to 合併換算 that keeps records at the rate they used there (`base` the currency,
 * `rate` that rate, null when it was each day's market rate; the cleared rates were then replaced
 * by it, or cleared to follow it as the group rate), or the migration clearing what earlier 結算貨幣 changes left dormant (no actor). `cleared`
 * keeps each record's rate as it was, so the number can still be looked up; the id lists let a
 * single record's history find the row, the same way as a rate lock.
 */
export type RatePinsClearedPayload = {
  kind: "ratePinsCleared";
  cause:
    "rate_changed" | "settlement_currency_changed" | "settlement_mode_changed" | "dormant_cleared";
  base: string | null;
  quote: string;
  rate: number | null;
  cleared: Array<{ id: number; currency: string; rate: number; quote: string }>;
  expenseIds: number[];
  settlementIds: number[];
};

export function isRatePinsClearedPayload(value: unknown): value is RatePinsClearedPayload {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { kind?: unknown }).kind === "ratePinsCleared"
  );
}

export function isRateLockPayload(value: unknown): value is RateLockPayload {
  return (
    typeof value === "object" && value !== null && (value as { kind?: unknown }).kind === "rateLock"
  );
}

/**
 * Group-level membership events (`recordType: 'group'`, no record id).
 * `memberJoined` names who invited the member, captured as the name was then;
 * `chatLinked` names the Telegram chat a web group was bound to, `chatUnlinked` the chat it was
 * detached from (the title as it was then, since the group no longer has the chat to ask);
 * `timezoneChanged` records the group's time zone before and after; `noticeThreadChanged` the
 * chat topic records made in the App are posted to (a topic's name, or null for General), names
 * as they were then; `groupRenamed` a web group's name before and after, and `groupPhotoChanged`
 * its picture being replaced (no payload: the old picture is not kept); `memberClaimed` records a placeholder being merged into a real account. Its
 * `recordIds` are the records that were rewritten, so a single record's history
 * can explain why a name on it changed (`loadRecordHistory` matches them with `@>`).
 * `settlementModeChanged` records the group's 結算方式 before and after, with the group rates
 * the switch added (`rates`, each `base` → the settlement currency); `settlementCurrencyChanged`
 * the 結算貨幣 before and after, with the rates reset to today's market rate under 保留各幣別
 * (`rates`, empty under 合併換算 or when the same save also switched the mode, whose event lists
 * them instead); `groupRateCreated` a
 * group rate created at today's market rate because 保留各幣別 met a currency with none yet.
 */
export type GroupEventPayload =
  | { kind: "memberJoined"; inviterId: number; inviterName: string }
  | { kind: "inviteReset" }
  | { kind: "chatLinked"; chatTitle: string }
  | { kind: "chatUnlinked"; chatTitle: string }
  | { kind: "timezoneChanged"; from: string; to: string }
  | { kind: "noticeThreadChanged"; from: string | null; to: string | null }
  | { kind: "groupRenamed"; from: string; to: string }
  | { kind: "groupPhotoChanged" }
  | {
      kind: "settlementModeChanged";
      from: SettlementMode;
      to: SettlementMode;
      rates: Array<{ base: string; quote: string; rate: number }>;
    }
  | {
      kind: "settlementCurrencyChanged";
      from: string;
      to: string;
      rates: Array<{ base: string; quote: string; rate: number }>;
    }
  | { kind: "groupRateCreated"; base: string; quote: string; rate: number }
  | {
      kind: "memberClaimed";
      placeholderId: number;
      placeholderName: string;
      claimerId: number;
      claimerName: string;
      recordIds: number[];
    }
  | {
      kind: "accountMerged";
      absorbedId: number;
      absorbedName: string;
      keptId: number;
      keptName: string;
      recordIds: number[];
    }
  /** 封存 (issue #210): records moved out of the current ledger into a new archive. */
  | { kind: "ledgerArchived"; archiveId: number; name: string; recordIds: number[] }
  /** Archive `fromName` folded into `archiveId` (`name`); `recordIds` are the ones that moved. */
  | {
      kind: "archivesMerged";
      archiveId: number;
      name: string;
      fromName: string;
      recordIds: number[];
    }
  | { kind: "archiveRenamed"; archiveId: number; from: string; to: string };

export function isGroupEventPayload(value: unknown): value is GroupEventPayload {
  const kind =
    typeof value === "object" && value !== null ? (value as { kind?: unknown }).kind : undefined;
  return (
    kind === "memberJoined" ||
    kind === "inviteReset" ||
    kind === "chatLinked" ||
    kind === "chatUnlinked" ||
    kind === "timezoneChanged" ||
    kind === "noticeThreadChanged" ||
    kind === "groupRenamed" ||
    kind === "groupPhotoChanged" ||
    kind === "settlementModeChanged" ||
    kind === "settlementCurrencyChanged" ||
    kind === "groupRateCreated" ||
    kind === "memberClaimed" ||
    kind === "accountMerged" ||
    kind === "ledgerArchived" ||
    kind === "archivesMerged" ||
    kind === "archiveRenamed"
  );
}

/** Whether a rate lock rewrote this particular record. */
export function rateLockTouches(payload: RateLockPayload, recordId: number): boolean {
  return payload.expenseIds.includes(recordId) || payload.settlementIds.includes(recordId);
}

/* ── diffing ──────────────────────────────────────────────────────────── */

export type ChangedField = {
  key:
    | "amount"
    | "currency"
    | "description"
    | "note"
    | "spentAt"
    | "payers"
    | "splits"
    | "fx"
    | "receipts";
  /** Traditional-Chinese label, shared by both front ends so they can't drift. */
  label: string;
  before: string;
  after: string;
  /** Extra context when before/after alone is too coarse, e.g. "移除 張大文". */
  detail?: string;
};

const NONE = "（無）";

function legNames(legs: NoticeLeg[]): string[] {
  return legs.map((l) => labelUser(l.user));
}

function legIds(legs: NoticeLeg[]): number[] {
  return legs.map((l) => l.user.userId);
}

/** "移除 A、B" / "新增 C" / both — or undefined when the same people are listed. */
function membershipDetail(before: NoticeLeg[], after: NoticeLeg[]): string | undefined {
  const beforeIds = new Set(legIds(before));
  const afterIds = new Set(legIds(after));

  const removed = before.filter((l) => !afterIds.has(l.user.userId));
  const added = after.filter((l) => !beforeIds.has(l.user.userId));
  if (removed.length === 0 && added.length === 0) return undefined;

  const parts: string[] = [];
  if (removed.length > 0) parts.push(`移除 ${legNames(removed).join("、")}`);
  if (added.length > 0) parts.push(`新增 ${legNames(added).join("、")}`);
  return parts.join(" · ");
}

/** True when the same people appear on both sides, in any order. */
function sameMembership(a: NoticeLeg[], b: NoticeLeg[]): boolean {
  if (a.length !== b.length) return false;
  const ids = new Set(legIds(a));
  return b.every((l) => ids.has(l.user.userId));
}

/** Proportions are compared, not amounts, so 1,000 → 100 doesn't read as three changes. */
const SHARE_EPSILON = 0.005;

/**
 * Whether the legs still divide the record the same way.
 *
 * Changing the total rescales every payer contribution and every share, so a
 * naive amount comparison reports 付款人 and 分帳 as having changed too — three
 * rows, all restating the one edit, and two of them rendering as "X → X"
 * because the names never moved. Comparing each person's *proportion* of the
 * total separates "the total moved" from "the split moved".
 */
function distributionUnchanged(
  before: NoticeLeg[],
  after: NoticeLeg[],
  beforeTotal: number,
  afterTotal: number,
): boolean {
  if (!sameMembership(before, after)) return false;

  const share = (leg: NoticeLeg, total: number) => (total > 0 ? leg.amount / total : leg.amount);
  const afterById = new Map(after.map((l) => [l.user.userId, l] as const));

  return before.every((b) => {
    const a = afterById.get(b.user.userId);
    return (
      a !== undefined && Math.abs(share(b, beforeTotal) - share(a, afterTotal)) <= SHARE_EPSILON
    );
  });
}

/** "Alice NT$600、Bob NT$400" — names alone cannot show a redistribution. */
function legAmounts(legs: NoticeLeg[], currency: string): string {
  return legs.map((l) => `${labelUser(l.user)} ${formatMoney(l.amount, currency)}`).join("、");
}

/**
 * Whether each person's amount is the same number on both sides. A change of currency
 * alone is the 金額 row; without this check the legs, written with symbols, would read as
 * changed too ("Alice NT$1,200 → Alice ¥1,200"). The rows were compared as bare numbers
 * before the symbols, so this keeps what gets a row exactly as it was.
 */
function sameLegAmounts(before: NoticeLeg[], after: NoticeLeg[]): boolean {
  const cents = (legs: NoticeLeg[]) =>
    legs.map((l) => `${labelUser(l.user)}:${Math.round(l.amount * 100)}`).join("、");
  return cents(before) === cents(after);
}

function dateLabel(spentAt: string): string {
  const day = snapshotDay(spentAt);
  if (!isDay(day)) return spentAt;
  const [y, m, d] = day.split("-").map(Number);
  return `${y}/${m}/${d}`;
}

function fxLabel(rate: number | null, quote: string | null): string {
  return rate != null && quote != null ? `${rate} ${quote}` : "自動";
}

/**
 * What changed between two snapshots, in display order.
 *
 * Amount and currency are one row, written as each side's money ("NT$1,200 →
 * ¥1,600"): when either changes, both sides show in full, so a currency change
 * can't read as a bare number moving. The label names what actually changed
 * (金額, 幣別, or 金額、幣別), so the heading says it too.
 *
 * An empty result means nothing a reader would care about moved, and the caller
 * should not write a log row at all: a PATCH that rewrites identical payers and
 * splits is not an edit anyone needs to see.
 */
export function diffRecords(before: RecordSnapshot, after: RecordSnapshot): ChangedField[] {
  const out: ChangedField[] = [];

  const amountChanged = before.amount !== after.amount;
  const currencyChanged = before.currency !== after.currency;
  if (amountChanged || currencyChanged) {
    out.push({
      key: amountChanged ? "amount" : "currency",
      label: amountChanged && currencyChanged ? "金額、幣別" : amountChanged ? "金額" : "幣別",
      before: formatMoney(before.amount, before.currency),
      after: formatMoney(after.amount, after.currency),
    });
  }

  if ((before.description ?? "") !== (after.description ?? "")) {
    out.push({
      key: "description",
      label: "說明",
      before: before.description || NONE,
      after: after.description || NONE,
    });
  }

  if ((before.note ?? "") !== (after.note ?? "")) {
    out.push({
      key: "note",
      label: "備註",
      before: before.note || NONE,
      after: after.note || NONE,
    });
  }

  if (dateLabel(before.spentAt) !== dateLabel(after.spentAt)) {
    out.push({
      key: "spentAt",
      label: "日期",
      before: dateLabel(before.spentAt),
      after: dateLabel(after.spentAt),
    });
  }

  if (
    !distributionUnchanged(before.payers, after.payers, before.amount, after.amount) &&
    !sameLegAmounts(before.payers, after.payers)
  ) {
    // Who paid, when the people changed; how much each paid, when they didn't.
    const detail = membershipDetail(before.payers, after.payers);
    out.push({
      key: "payers",
      // A refund's payers are the people it is shared back to.
      label: after.type === "refund" ? "分回" : "付款人",
      before: detail
        ? legNames(before.payers).join("、")
        : legAmounts(before.payers, before.currency),
      after: detail ? legNames(after.payers).join("、") : legAmounts(after.payers, after.currency),
      ...(detail ? { detail } : {}),
    });
  }

  if (
    !distributionUnchanged(before.splits, after.splits, before.amount, after.amount) &&
    !sameLegAmounts(before.splits, after.splits)
  ) {
    const detail = membershipDetail(before.splits, after.splits);
    out.push({
      key: "splits",
      // A refund's sole split is the person it was paid out to.
      label: after.type === "refund" ? "收款人" : "分帳",
      before: detail ? `${before.splits.length} 人` : legAmounts(before.splits, before.currency),
      after: detail ? `${after.splits.length} 人` : legAmounts(after.splits, after.currency),
      ...(detail ? { detail } : {}),
    });
  }

  if (before.fxRate !== after.fxRate || before.fxQuote !== after.fxQuote) {
    out.push({
      key: "fx",
      label: "匯率",
      before: fxLabel(before.fxRate, before.fxQuote),
      after: fxLabel(after.fxRate, after.fxQuote),
    });
  }

  if (before.receipts !== after.receipts) {
    out.push({
      key: "receipts",
      label: "收據",
      before: `${before.receipts} 張`,
      after: `${after.receipts} 張`,
    });
  }

  // Last line of defence: a row whose two sides read the same tells the reader
  // nothing, however it was arrived at. Better to drop the row — and if that
  // empties the diff, to write no log entry at all.
  return out.filter((c) => c.before !== c.after || c.detail !== undefined);
}

/* ── row wording ──────────────────────────────────────────────────────── */

/** What `changeHeading` and `rateLockImpact` need — `ActivityEntry` satisfies it. */
export type HeadingInput = {
  action: AuditAction;
  recordType: string;
  recordLabel?: string | null;
  changes?: ChangedField[];
  rateLock?: { base: string; rate: number | null } | null;
  pinsCleared?: { cause: RatePinsClearedPayload["cause"]; base: string | null } | null;
  groupEvent?: {
    inviterName?: string;
    chatTitle?: string;
    claimedName?: string;
    claimedCount?: number;
    /** Set when someone other than the claimer did the merge. */
    claimerName?: string;
    timezoneFrom?: string;
    timezoneTo?: string;
    /** 'notice_thread_changed': the topic's name after the change; null for General. */
    noticeThreadTo?: string | null;
    /** 'group_renamed': the group's name before and after. */
    titleFrom?: string;
    titleTo?: string;
    /** 'settlement_mode_changed': the mode after the change. */
    settlementModeTo?: SettlementMode;
    /** 'settlement_currency_changed': the 結算貨幣 before and after. */
    currencyFrom?: string;
    currencyTo?: string;
    /** 'group_rate_created': the rate that was created. */
    rateBase?: string;
    rateQuote?: string;
    rate?: number;
    /** 'ledger_archived' / 'archives_merged' / 'archive_renamed' (封存): the archive, its
     *  name now, the name folded in or replaced, and how many records it took. */
    archiveId?: number;
    archiveName?: string;
    archiveFrom?: string;
    archivedCount?: number;
  } | null;
};

/**
 * The bold first line of a row.
 *
 * Lives here rather than in the component so it can be tested: this is the
 * line that read "改了金額、付款人、分帳" for what was a single amount edit,
 * and nothing would have caught it.
 *
 * `withRecordName` is true on the group feed, where a row has to say which
 * record it is about. On a record's own page that is already the page title,
 * so the heading spends itself naming the fields that moved instead.
 */
export function changeHeading(entry: HeadingInput, withRecordName: boolean): string {
  const kind = RECORD_KIND_LABEL[recordKind(entry.recordType)];
  const named = entry.recordLabel?.trim() || kind;

  switch (entry.action) {
    case "created":
      return withRecordName ? `新增了 ${named}` : `新增了${kind}`;
    case "deleted":
      return withRecordName ? `刪除了 ${named}` : `刪除了${kind}`;
    case "restored":
      return withRecordName ? `復原了 ${named}` : `復原了${kind}`;
    case "member_joined":
      return entry.groupEvent?.inviterName
        ? `加入了群組（由 ${entry.groupEvent.inviterName} 邀請）`
        : "加入了群組";
    case "invite_reset":
      return "重設了邀請碼";
    case "chat_linked":
      return entry.groupEvent?.chatTitle
        ? `綁定了 Telegram 群組（${entry.groupEvent.chatTitle}）`
        : "綁定了 Telegram 群組";
    case "chat_unlinked":
      return entry.groupEvent?.chatTitle
        ? `解除了與 Telegram 群組「${entry.groupEvent.chatTitle}」的綁定`
        : "解除了與 Telegram 群組的綁定";
    case "timezone_changed":
      return entry.groupEvent?.timezoneFrom && entry.groupEvent.timezoneTo
        ? `把群組時區從 ${entry.groupEvent.timezoneFrom} 改成 ${entry.groupEvent.timezoneTo}`
        : "改了群組時區";
    case "notice_thread_changed": {
      const to = entry.groupEvent?.noticeThreadTo;
      if (to === null) return "把記帳通知發送位置改回 General";
      return to ? `把記帳通知發送位置改成「${to}」主題` : "改了記帳通知發送位置";
    }
    case "group_renamed":
      return entry.groupEvent?.titleFrom && entry.groupEvent.titleTo
        ? `把群組名稱從「${entry.groupEvent.titleFrom}」改成「${entry.groupEvent.titleTo}」`
        : "改了群組名稱";
    case "group_photo_changed":
      return "換了群組頭貼";
    case "settlement_mode_changed": {
      const to = entry.groupEvent?.settlementModeTo;
      return to ? `把結算方式改成「${SETTLEMENT_MODE_LABEL[to]}」` : "改了結算方式";
    }
    case "settlement_currency_changed": {
      const e = entry.groupEvent;
      return e?.currencyFrom && e.currencyTo
        ? `把結算貨幣從 ${e.currencyFrom} 改成 ${e.currencyTo}`
        : "改了結算貨幣";
    }
    case "group_rate_created": {
      const e = entry.groupEvent;
      return e?.rateBase && e.rateQuote && e.rate != null
        ? `自動建立了 ${e.rateBase} 匯率（1 ${e.rateBase} = ${Number(e.rate.toPrecision(6))} ${e.rateQuote}）`
        : "自動建立了群組匯率";
    }
    case "member_claimed":
      if (!entry.groupEvent?.claimedName) return "認領了無帳號成員";
      return entry.groupEvent.claimerName
        ? `把 ${entry.groupEvent.claimedName} 合併到 ${entry.groupEvent.claimerName}`
        : `認領了 ${entry.groupEvent.claimedName}`;
    case "account_merged":
      return entry.groupEvent?.claimedName
        ? `把帳號 ${entry.groupEvent.claimedName} 併入自己的帳號`
        : "合併了兩個帳號";
    case "ledger_archived": {
      const e = entry.groupEvent;
      return e?.archiveName
        ? `把 ${e.archivedCount ?? 0} 筆紀錄封存成「${e.archiveName}」`
        : "封存了紀錄";
    }
    case "archives_merged": {
      const e = entry.groupEvent;
      return e?.archiveName && e.archiveFrom
        ? `把「${e.archiveFrom}」合併進「${e.archiveName}」`
        : "合併了兩本封存的帳";
    }
    case "archive_renamed": {
      const e = entry.groupEvent;
      return e?.archiveName && e.archiveFrom
        ? `把封存的帳「${e.archiveFrom}」改名為「${e.archiveName}」`
        : "改了封存的帳的名稱";
    }
    case "rate_pins_cleared": {
      if (entry.pinsCleared?.cause === "settlement_currency_changed") {
        return "改結算貨幣，清掉了單筆匯率";
      }
      if (entry.pinsCleared?.cause === "dormant_cleared") return "清掉了暫停中的單筆匯率";
      if (entry.pinsCleared?.cause === "settlement_mode_changed") {
        return entry.pinsCleared.base
          ? `改回合併換算，換掉了 ${entry.pinsCleared.base} 的單筆匯率`
          : "改回合併換算，換掉了單筆匯率";
      }
      return entry.pinsCleared?.base
        ? `清掉了 ${entry.pinsCleared.base} 的單筆匯率`
        : "清掉了單筆匯率";
    }
    case "rate_locked": {
      if (!entry.rateLock) return "鎖定了匯率";
      const rate = entry.rateLock.rate != null ? ` ${entry.rateLock.rate}` : "";
      return `鎖定了 ${entry.rateLock.base} 匯率${rate}`;
    }
    default: {
      if (withRecordName) return `改了 ${named}`;
      const fields = entry.changes?.map((c) => c.label).join("、");
      return `改了${fields || "內容"}`;
    }
  }
}

/** "影響 12 筆支出 · 3 筆還款" — a kind with nothing in it is left out entirely. */
export function rateLockImpact(counts: { expenses: number; settlements: number }): string {
  const parts = [
    counts.expenses > 0 ? `${counts.expenses} 筆支出` : null,
    counts.settlements > 0 ? `${counts.settlements} 筆還款` : null,
  ].filter(Boolean);
  return parts.length > 0 ? `影響 ${parts.join(" · ")}` : "沒有影響既有紀錄";
}

/**
 * The line under a 「清掉了單筆匯率」 row. On one record's history (`ownRate`): the rate it had,
 * 「原本 1 JPY = 0.2 TWD」; on the feed, how many records, like a rate lock.
 */
export function pinsClearedLine(p: {
  expenses: number;
  settlements: number;
  ownRate?: { currency: string; rate: number; quote: string };
}): string {
  if (p.ownRate) return `原本 1 ${p.ownRate.currency} = ${p.ownRate.rate} ${p.ownRate.quote}`;
  return rateLockImpact(p);
}

/**
 * One-line summary of a record, for the rows that have no before/after to show:
 * "created" lists what was entered, "deleted" what went, "restored" what came back.
 */
export function summariseRecord(snapshot: RecordSnapshot): string {
  const money = formatMoney(snapshot.amount, snapshot.currency);
  if (snapshot.type === "settlement") {
    const from = snapshot.payers[0];
    const to = snapshot.splits[0];
    if (!from || !to) return money;
    return `${money} · ${labelUser(from.user)} → ${labelUser(to.user)}`;
  }
  if (snapshot.type === "refund") {
    const to = snapshot.splits[0];
    const cause =
      snapshot.cause === "parent_deleted"
        ? " · 隨支出一起刪除"
        : snapshot.cause === "parent_restored"
          ? " · 隨支出一起復原"
          : "";
    return to ? `${money} · ${labelUser(to.user)} 收到${cause}` : `${money}${cause}`;
  }
  return `${money} · ${snapshot.splits.length} 人分帳`;
}
