import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  unique,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";

import type { DeletedRecordData } from "../lib/deleted-record";
import type { SettlementMode } from "../lib/settlement-mode";

/** Internal user. telegramId is nullable so non-Telegram OAuth providers (Phase 4) can create users too. */
export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  // Telegram user IDs are still within 2^53; switch to bigint mode if they ever grow past that.
  // Nullable: future OAuth-only users (GitHub/Google) won't have a Telegram ID.
  telegramId: bigint("telegram_id", { mode: "number" }).unique(),
  username: text("username"),
  firstName: text("first_name").notNull(),
  lastName: text("last_name"),
  languageCode: text("language_code"),
  email: text("email"),
  avatarUrl: text("avatar_url"),
  /** The name the person chose (issue #101). NULL = use first/last name, which follow the login
   *  provider and are overwritten on every Telegram sync; nothing but PATCH /api/me/profile
   *  writes this one. Read through `displayName()` (`src/lib/profile.ts`). */
  displayName: text("display_name"),
  /** Which login's picture to show (`telegram` / `line` / `google` / `github`). NULL = automatic:
   *  Telegram's photo, then the other logins. Resolved by `pickAvatar` (`src/lib/profile.ts`). */
  avatarSource: text("avatar_source"),
  /** Which kinds of change this person is pushed about (個人設定 → 通知 → 通知類型); see
   *  `pushKind` (`src/lib/push-plan.ts`). A kind switched off here is skipped in every group. */
  pushOnShared: boolean("push_on_shared").notNull().default(true),
  pushOnRepayment: boolean("push_on_repayment").notNull().default(true),
  pushOnMineChanged: boolean("push_on_mine_changed").notNull().default(true),
  pushOnSharedChanged: boolean("push_on_shared_changed").notNull().default(true),
  /** Whether a group with a Telegram chat pushes this person by default (預設設定). Read only
   *  through a membership that follows the default (`group_members.push_follows_default`). */
  pushTelegramDefault: boolean("push_telegram_default").notNull().default(false),
  /** Non-NULL = a member with a name but no account, belonging to exactly this group.
   *  Such a row has no telegram_id, auth_identities or sessions, so no login path can
   *  resolve to it; it is deleted together with its group. */
  placeholderGroupId: integer("placeholder_group_id").references((): AnyPgColumn => groups.id, {
    onDelete: "cascade",
  }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** A Telegram chat (group / supergroup) maps to one Joubill group. */
export const groups = pgTable(
  "groups",
  {
    id: serial("id").primaryKey(),
    // The chat this group lives in: ('telegram', '<chat id>'). Both NULL for a group with no chat.
    // Read and query through src/lib/chat.ts — never touch these two columns directly.
    chatType: varchar("chat_type", { length: 16 }),
    chatId: text("chat_id"),
    title: text("title").notNull(),
    /** A web group's own picture: a Telegram `file_id` in the storage channel, uploaded through
     *  `uploadReceiptPhoto` and shown through the signed `/api/tg-photo` proxy. NULL = initials.
     *  A group with a chat shows the chat's photo instead and never writes this. */
    photoFileId: text("photo_file_id"),
    /** 結算貨幣: every balance, settle-up, stat and export is converted into it. */
    settlementCurrency: varchar("settlement_currency", { length: 3 }).notNull().default("TWD"),
    /** IANA zone that decides which calendar day "now" is for this group: the day `/add`
     *  records and the day a market rate is looked up for. It never reinterprets a record's
     *  own date (`expenses.spent_date`). Validate with `isValidTimeZone`. */
    timezone: text("timezone").notNull().default("Asia/Taipei"),
    /** 結算方式 (issue #201): `'merged'` (合併換算) converts each record at its own rate (a
     *  per-record pin, else the group rate, else that day's market rate); `'per_currency'`
     *  (保留各幣別) gives every foreign currency one group rate for all its records, ignores
     *  per-record pins (kept, they come back on switching back) and creates a missing rate on
     *  first use (`ensureGroupRate`). See `src/lib/settlement-mode.ts`. */
    settlementMode: varchar("settlement_mode", { length: 16 })
      .$type<SettlementMode>()
      .notNull()
      .default("merged"),
    /** 記帳通知發送位置: the forum topic (`message_thread_id`) of the chat that messages with no
     *  conversation to answer go to — cards for records made in the App, exports sent from it.
     *  NULL is the chat's General. Belongs to the chat, so `noChatColumns` / `telegramChatColumns`
     *  reset it. Change it only through `changeNoticeThread` (src/lib/group-notice-thread.ts). */
    noticeThreadId: integer("notice_thread_id"),
    /** The topic's name as last seen (`/topic`, or a rename service message); NULL if unknown. */
    noticeThreadName: text("notice_thread_name"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("groups_chat").on(t.chatType, t.chatId),
    check("groups_chat_pair", sql`(${t.chatType} IS NULL) = (${t.chatId} IS NULL)`),
    check("groups_settlement_mode", sql`${t.settlementMode} IN ('merged', 'per_currency')`),
  ],
);

/**
 * 封存的帳 (issue #210): a set of records that netted to zero, moved out of the group's
 * current ledger and frozen at the rates of the day it was archived. Never un-archived; two
 * archives in the same settlement currency can be merged (`mergeArchives`). Its records point
 * here through `expenses.archive_id`. Cascades with the group (`deleteGroup` deletes the
 * records first).
 */
export const ledgerArchives = pgTable(
  "ledger_archives",
  {
    id: serial("id").primaryKey(),
    groupId: integer("group_id")
      .notNull()
      .references((): AnyPgColumn => groups.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** The currency its frozen rates convert into: the group's 結算貨幣 when archived. */
    settlementCurrency: varchar("settlement_currency", { length: 3 }).notNull(),
    /** The group's 結算方式 when archived; informational, the rates are frozen either way. */
    settlementMode: varchar("settlement_mode", { length: 16 }).$type<SettlementMode>().notNull(),
    /** First and last record day (`YYYY-MM-DD`); kept in step on merge. */
    fromDay: date("from_day", { mode: "string" }).notNull(),
    toDay: date("to_day", { mode: "string" }).notNull(),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("ledger_archives_group_idx").on(t.groupId, t.toDay)],
);

/** Group membership. Auto-populated when the bot sees a user speak or get mentioned. */
export const groupMembers = pgTable(
  "group_members",
  {
    groupId: integer("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
    status: varchar("status", { length: 16 }).notNull().default("active"),
    /** The member turned off push for this group (群組設定 → 通知). Only push: the group's
     *  chat message and the audit log are unaffected. See `src/lib/push.ts`. */
    pushMuted: boolean("push_muted").notNull().default(false),
    /** TRUE = `push_muted` is not this member's choice yet: the group is muted or not by
     *  `users.push_telegram_default` and whether it has a chat (`isGroupMuted`,
     *  `src/lib/push-prefs.ts`). Any choice they make sets it FALSE. Rows from before the
     *  column are FALSE (`migrations/0007`), so turning the default on or off changes only
     *  groups joined, or linked to a chat, afterwards. */
    pushFollowsDefault: boolean("push_follows_default").notNull().default(true),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.userId] })],
);

/** A single expense: total amount, currency. Payers live in expense_payers; split details in expense_splits. */
export const expenses = pgTable(
  "expenses",
  {
    id: serial("id").primaryKey(),
    groupId: integer("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    /** 'expense' = a real group cost; 'settlement' = a repayment transfer modelled
     *  as a single-payer (from) / single-debtor (to) expense; 'refund' = money that came
     *  back on an expense (a tax refund), modelled with the people it is shared back to as
     *  payers and the person who received it as the sole debtor. All three share the same
     *  balance/FX machinery; only listing and stats filter on this. */
    type: varchar("type", { length: 16 }).notNull().default("expense"),
    /** For a refund: the expense it came back on (`type='expense'`, same group). NULL for
     *  every other kind. No cascade, deliberately: a parent's refunds are deleted one by one
     *  through `deleteRefundsOf` so each leaves an audit row and a tombstone, and a path that
     *  forgets that fails on this key instead of erasing them silently. */
    refundOfExpenseId: integer("refund_of_expense_id").references((): AnyPgColumn => expenses.id),
    /** For a refund: 'ratio' = shared back in the parent's split proportions, recomputed
     *  whenever the parent's split changes; 'custom' = the amounts were typed per person. */
    refundSplit: varchar("refund_split", { length: 8 }),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    description: text("description"),
    /** Free-text 備註: longer detail than the one-line description (who ordered what, a
     *  transfer's reference number). Optional on both kinds; NULL = none, never "". */
    note: text("note"),
    /** The day the record is on: a calendar date with no time and no zone (`YYYY-MM-DD`).
     *  Query and compare it as that string; nothing derives a day from a timestamp. */
    spentAt: date("spent_date", { mode: "string" }).notNull(),
    /** @deprecated Replaced by `spent_date`; dropped in the release after the one that
     *  introduced it, because the previous release still reads and writes it while a
     *  deploy is in flight. `expenses_sync_spent` (migrations/0004) keeps the two equal, so
     *  nothing writes this from code. Do not read it. */
    spentAtLegacy: timestamp("spent_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    receiptFileId: text("receipt_file_id"),
    /** Optional pinned FX rate: 1 unit of `currency` = fxRate units of `fxQuote`.
     *  Set when the user enters a custom rate for this expense (e.g. the card's
     *  actual rate). Applied only while the group settlement currency === fxQuote;
     *  takes precedence over group custom rates and the market rate cache. */
    fxRate: numeric("fx_rate", { precision: 20, scale: 10 }),
    fxQuote: varchar("fx_quote", { length: 3 }),
    /** message_id of this record's notification message in the group chat.
     *  One message per record for its whole life: created → sent, edited →
     *  that same message is edited, deleted → edited to a struck-through
     *  "已刪除" version (the message is deliberately kept). NULL for records
     *  predating the feature, or when the send failed. See src/lib/notify.ts. */
    noticeMessageId: integer("notice_message_id"),
    /** 封存 (issue #210): the archive this record was moved into; NULL = the group's current
     *  ledger. An archived record is read-only and counts in no current balance, stat or rate
     *  question. Query a group's records through `src/lib/ledger.ts`, never a bare
     *  filter on `expenses.group_id` alone (`ledger-coverage.test.ts`). */
    archiveId: integer("archive_id").references((): AnyPgColumn => ledgerArchives.id),
    /** The rate into the archive's settlement currency, frozen when the record was archived
     *  (1 for a record already in it). Read only while `archive_id` is set (`resolveRate`). */
    archivedRate: numeric("archived_rate", { precision: 20, scale: 10 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("expenses_archive_idx").on(t.archiveId, t.spentAt.desc(), t.id.desc()),
    // Matches the list's (spent_date DESC, id DESC) order and its cursor comparison, so a deep
    // page seeks to the cursor instead of sorting the group's rows.
    index("expenses_group_list_date_idx").on(t.groupId, t.spentAt.desc(), t.id.desc()),
    index("expenses_group_spent_date_idx").on(t.groupId, t.spentAt),
    index("expenses_refund_of_idx").on(t.refundOfExpenseId),
    // @deprecated with spent_at: the previous release still orders by it. Dropped with it.
    index("expenses_group_spent_idx").on(t.groupId, t.spentAtLegacy),
    index("expenses_group_list_idx").on(t.groupId, t.spentAtLegacy.desc(), t.id.desc()),
  ],
);

/** Per-payer contribution for an expense. Supports splitting payment across multiple people. */
export const expensePayers = pgTable(
  "expense_payers",
  {
    id: serial("id").primaryKey(),
    expenseId: integer("expense_id")
      .notNull()
      .references(() => expenses.id, { onDelete: "cascade" }),
    payerId: integer("payer_id")
      .notNull()
      .references(() => users.id),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  },
  (t) => [
    index("expense_payers_expense_idx").on(t.expenseId),
    index("expense_payers_payer_idx").on(t.payerId),
    unique("expense_payers_expense_payer_unique").on(t.expenseId, t.payerId),
  ],
);

/** Per-debtor split of an expense. share_type: equal | exact | percent | shares | adjustment. */
export const expenseSplits = pgTable(
  "expense_splits",
  {
    id: serial("id").primaryKey(),
    expenseId: integer("expense_id")
      .notNull()
      .references(() => expenses.id, { onDelete: "cascade" }),
    debtorId: integer("debtor_id")
      .notNull()
      .references(() => users.id),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    shareType: varchar("share_type", { length: 16 }).notNull().default("equal"),
    /** Raw input value from the form: percentage for percent, share count for shares,
     *  adjustment delta for adjustment. NULL for equal/exact (amount is the raw value). */
    splitValue: numeric("split_value", { precision: 14, scale: 6 }),
  },
  (t) => [
    index("expense_splits_expense_idx").on(t.expenseId),
    index("expense_splits_debtor_idx").on(t.debtorId),
  ],
);

/** Up to 5 receipt photos per expense. Position determines display order. */
export const expenseReceipts = pgTable(
  "expense_receipts",
  {
    id: serial("id").primaryKey(),
    expenseId: integer("expense_id")
      .notNull()
      .references(() => expenses.id, { onDelete: "cascade" }),
    fileId: text("file_id").notNull(),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("expense_receipts_expense_idx").on(t.expenseId)],
);

/**
 * A deleted record kept whole, so any member can bring it back (`src/lib/records/restore.ts`).
 * Written in the transaction that deletes the record (`logDeleted`), removed in the one that
 * restores it; there is no time limit, so a row goes only with its group.
 *
 * A table of its own rather than a `deleted_at` on `expenses`: every query of `expenses` keeps
 * meaning "records that count", and a release rolled back can't put deleted ones in a balance.
 *
 * The people on it are ids inside `data`, with no foreign key, so a member whose only records
 * are deleted can still be removed. Merging two people rewrites them (`repointUserReferences`).
 */
export const deletedRecords = pgTable(
  "deleted_records",
  {
    /** The id it had, and gets back. */
    recordId: integer("record_id").primaryKey(),
    groupId: integer("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    type: varchar("type", { length: 16 }).notNull(),
    /** For a refund: its expense. No foreign key: that expense may be deleted too. */
    refundOfExpenseId: integer("refund_of_expense_id"),
    /** A refund deleted along with its expense, and so restored along with it. */
    withParent: boolean("with_parent").notNull().default(false),
    /** Its group message, now the tombstone. Cleared when the group leaves the chat. */
    noticeMessageId: integer("notice_message_id"),
    data: jsonb("data").$type<DeletedRecordData>().notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("deleted_records_group_idx").on(t.groupId),
    index("deleted_records_refund_of_idx").on(t.refundOfExpenseId),
  ],
);

/**
 * Tracks in-flight "waiting for receipt photo" states in group chats.
 * Created when a user clicks the "Upload Receipt" button after a text /add;
 * deleted once the user replies with a photo (or the row expires after 24 h).
 */
export const receiptAwaiting = pgTable("receipt_awaiting", {
  id: serial("id").primaryKey(),
  chatId: bigint("chat_id", { mode: "number" }).notNull(),
  messageId: integer("message_id").notNull(),
  expenseId: integer("expense_id")
    .notNull()
    .references(() => expenses.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Tracks in-flight ForceReply prompts in group chats: either "waiting for /add
 * details" (bare /add) or "waiting for a new value" for one field of an
 * existing expense (the ± 金額 / 其他… buttons on the expense card).
 * Deleted once the user replies (or the row expires after 24 h).
 */
export const addAwaiting = pgTable("add_awaiting", {
  id: serial("id").primaryKey(),
  chatId: bigint("chat_id", { mode: "number" }).notNull(),
  /** Message id of the ForceReply prompt the user is expected to reply to. */
  messageId: integer("message_id").notNull(),
  /** NULL for a fresh /add; set when the reply edits an existing expense. */
  expenseId: integer("expense_id").references(() => expenses.id, { onDelete: "cascade" }),
  /** Which field the reply fills in: 'amount' | 'currency'. NULL for a fresh /add. */
  field: varchar("field", { length: 16 }),
  /** Message id of the expense card to refresh after the reply. */
  panelMessageId: integer("panel_message_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Group-level custom FX rates: 1 `base` = `rate` × `quote`, agreed by the group.
 * Overrides the market rate cache for ALL of the group's expenses in that
 * currency (past and future) — a deliberate departure from the historical-rate
 * principle, since trips usually settle on one fixed rate. Per-expense pinned
 * rates (expenses.fx_rate) still win over these.
 */
export const groupExchangeRates = pgTable(
  "group_exchange_rates",
  {
    id: serial("id").primaryKey(),
    groupId: integer("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    base: varchar("base", { length: 3 }).notNull(),
    quote: varchar("quote", { length: 3 }).notNull(),
    rate: numeric("rate", { precision: 20, scale: 10 }).notNull(),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("group_exchange_rates_group_pair").on(t.groupId, t.base, t.quote)],
);

/** FX rate cache. One row per (base, quote, as_of_date); fetched once per day. */
export const exchangeRates = pgTable(
  "exchange_rates",
  {
    base: varchar("base", { length: 3 }).notNull(),
    quote: varchar("quote", { length: 3 }).notNull(),
    rate: numeric("rate", { precision: 20, scale: 10 }).notNull(),
    asOfDate: date("as_of_date")
      .notNull()
      .default(sql`CURRENT_DATE`),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.base, t.quote, t.asOfDate] })],
);

/**
 * One row per (provider, providerUid) pair. Maps to Auth.js `accounts` shape for
 * zero-friction integration when we add GitHub/Google in Phase 4.
 * provider: 'telegram' | 'github' | 'google'
 */
export const authIdentities = pgTable(
  "auth_identities",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    providerUid: text("provider_uid").notNull(),
    email: text("email"),
    /** The name and picture this login supplied, refreshed on every sign-in through it (and
     *  on every Telegram sync for the Telegram row), so each method's picture is available to
     *  choose from and a provider's expiring avatar URL gets renewed. */
    name: text("name"),
    pictureUrl: text("picture_url"),
    // OAuth token fields — null for Telegram identities, populated by Auth.js for GitHub/Google
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    expiresAt: integer("expires_at"), // Unix timestamp (seconds), per OAuth convention
    tokenType: text("token_type"),
    scope: text("scope"),
    idToken: text("id_token"),
  },
  (t) => [unique("auth_identities_provider_uid").on(t.provider, t.providerUid)],
);

/** DB-backed sessions for web login (cookie token → row). */
export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

/**
 * Proof that the signed-in `user_id` just completed an OAuth sign-in that belongs to
 * `other_user_id`, so the two accounts may be merged (`src/lib/account-merge-db.ts`).
 * Written by the Auth.js `signIn` callback; its id travels only in the httpOnly
 * `merge_ticket` cookie. Short-lived and single-use: `consumed_at` is set by the merge.
 */
export const accountMergeTickets = pgTable("account_merge_tickets", {
  id: text("id").primaryKey(),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  otherUserId: integer("other_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  /** The login method that proved ownership of `other_user_id`. */
  provider: text("provider").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
});

/**
 * Pending group deletion request. Required when group has >1 member — a second member
 * must approve before the group is deleted. One row per group (enforced by unique on groupId).
 */
export const groupDeleteRequests = pgTable("group_delete_requests", {
  id: serial("id").primaryKey(),
  groupId: integer("group_id")
    .notNull()
    .unique()
    .references(() => groups.id, { onDelete: "cascade" }),
  requestedBy: integer("requested_by")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  telegramMessageId: integer("telegram_message_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Invite codes for joining a group from the web. A group has at most one live code:
 * resetting revokes the current row and inserts a new one. Expired and revoked codes
 * are indistinguishable from unknown ones to callers (see src/lib/invites.ts).
 * The code is the only defence against guessing, so keep it long (see src/lib/invite.ts).
 */
export const groupInvites = pgTable(
  "group_invites",
  {
    id: serial("id").primaryKey(),
    groupId: integer("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    code: varchar("code", { length: 16 }).notNull().unique(),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** NULL = never expires. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    // At most one live code per group, enforced here rather than trusted to the callers.
    uniqueIndex("group_invites_one_live_idx")
      .on(t.groupId)
      .where(sql`${t.revokedAt} IS NULL`),
  ],
);

/**
 * Who changed which record, when, and what it looked like before and after.
 *
 * This is the accounting that replaces the per-record owner lock: any group
 * member may edit any record (see .claude/rules/records.md, "Who may edit or delete a
 * record"), so a change has to be attributable after the fact.
 *
 * **`recordId` deliberately has no foreign key.** `ON DELETE CASCADE` would
 * erase "who deleted this expense" at the exact moment that row becomes the
 * only evidence, and even `SET NULL` would orphan the record's own history. The
 * `before`/`after` snapshots stand alone, so a deleted record keeps a readable
 * past. `groupId` *does* cascade — deleting the group is meant to take its log
 * with it.
 *
 * `recordId` is NULL for group-level events (`rate_locked`), which are logged
 * once rather than once per touched row. Those still have to be findable from a
 * single record's history, so the affected ids live in `after` — see
 * `src/lib/record-audit.ts`.
 */
export const recordAuditLog = pgTable(
  "record_audit_log",
  {
    id: serial("id").primaryKey(),
    groupId: integer("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    /** The `expenses.id` this is about; NULL for group-level events. No FK — see above. */
    recordId: integer("record_id"),
    /** 'expense' | 'settlement' | 'refund' | 'group' */
    recordType: varchar("record_type", { length: 16 }).notNull(),
    /** 'created' | 'updated' | 'deleted' | 'rate_locked' | 'member_joined' | 'invite_reset' | 'chat_linked' | 'chat_unlinked' | 'timezone_changed' | 'notice_thread_changed' | 'group_renamed' | 'group_photo_changed' | 'member_claimed' | 'account_merged' | 'settlement_mode_changed' | 'settlement_currency_changed' | 'group_rate_created' | 'rate_pins_cleared' */
    // Every `AUDIT_ACTIONS` entry must fit (record-audit.test.ts checks): a longer one fails
    // the insert, and `writeLog` swallows the error.
    action: varchar("action", { length: 32 }).notNull(),
    /** NULL only for what no person did: the migration clearing dormant rates (migrations/0012). */
    actorId: integer("actor_id").references(() => users.id),
    /** Which surface the change came from: 'bot' | 'app' | 'mcp'. */
    source: varchar("source", { length: 8 }).notNull(),
    /**
     * The MCP connection behind an 'mcp' change. `ON DELETE SET NULL`: the
     * log outlives the connection (connections are revoked, not deleted, so the
     * name normally stays readable).
     */
    mcpConnectionId: integer("mcp_connection_id").references((): AnyPgColumn => mcpConnections.id, {
      onDelete: "set null",
    }),
    /** RecordSnapshot; NULL on 'created'. */
    before: jsonb("before"),
    /** RecordSnapshot, or the rate-lock payload; NULL on 'deleted'. */
    after: jsonb("after"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("record_audit_group_idx").on(t.groupId, t.createdAt),
    index("record_audit_record_idx").on(t.recordId),
  ],
);

/**
 * Per-(user, group) beancount export settings: the three accounts and where the
 * last export stopped. No row = the defaults and never exported; the export
 * creates one to remember its watermark.
 */
export const userBeancountConfigs = pgTable(
  "user_beancount_configs",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    groupId: integer("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    expensesAccount: text("expenses_account").notNull(),
    cashAccount: text("cash_account").notNull(),
    /**
     * NULL = the default, `Assets:Receivable:<group title>` (`resolveBeancountAccounts`).
     * The first 全部 / 上次匯出後 export pins it, so a later group rename can't move it.
     */
    eventAccount: text("event_account"),
    /**
     * `created_at` of the newest record the last 全部 / 上次匯出後 export covered; the next
     * "since last" export takes records created after it. NULL = never exported.
     */
    lastExportedAt: timestamp("last_exported_at", { withTimezone: true }),
    /**
     * When the last 全部 / 上次匯出後 file was built (issue #124). Edits and deletes logged
     * after it are what the next file corrects; `last_exported_at` can't say that, as it
     * is a record's `created_at`. NULL = exported before this existed: the next file
     * writes no corrections (it can't know which edits the old file already carried).
     */
    correctionsSince: timestamp("corrections_since", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("user_beancount_configs_user_group").on(t.userId, t.groupId)],
);

/**
 * One browser or home-screen app that receives this user's push notifications (issue #67).
 * A person has one row per device; `endpoint` is the push service URL the browser issued and
 * is unique, so a device that signs in as someone else takes the row over. Rows are deleted
 * when the push service answers 404/410 (`src/lib/push.ts`). `mergeAccounts` repoints them
 * before deleting the absorbed user, since the cascade would otherwise silence that device.
 */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  },
  (t) => [index("push_subscriptions_user_idx").on(t.userId)],
);

// Convenient row types
export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Group = typeof groups.$inferSelect;
export type NewGroup = typeof groups.$inferInsert;
export type GroupMember = typeof groupMembers.$inferSelect;
export type GroupInvite = typeof groupInvites.$inferSelect;
export type Expense = typeof expenses.$inferSelect;
export type NewExpense = typeof expenses.$inferInsert;
export type ExpensePayer = typeof expensePayers.$inferSelect;
export type NewExpensePayer = typeof expensePayers.$inferInsert;
export type ExpenseSplit = typeof expenseSplits.$inferSelect;
export type NewExpenseSplit = typeof expenseSplits.$inferInsert;
export type ExchangeRate = typeof exchangeRates.$inferSelect;
export type GroupExchangeRate = typeof groupExchangeRates.$inferSelect;
export type NewGroupExchangeRate = typeof groupExchangeRates.$inferInsert;
export type AuthIdentity = typeof authIdentities.$inferSelect;
export type NewAuthIdentity = typeof authIdentities.$inferInsert;
export type Session = typeof sessions.$inferSelect;
export type NewSession = typeof sessions.$inferInsert;
export type ReceiptAwaiting = typeof receiptAwaiting.$inferSelect;
export type AddAwaiting = typeof addAwaiting.$inferSelect;
export type ExpenseReceipt = typeof expenseReceipts.$inferSelect;
export type GroupDeleteRequest = typeof groupDeleteRequests.$inferSelect;
export type RecordAuditLog = typeof recordAuditLog.$inferSelect;
export type NewRecordAuditLog = typeof recordAuditLog.$inferInsert;
export type UserBeancountConfig = typeof userBeancountConfigs.$inferSelect;
export type NewUserBeancountConfig = typeof userBeancountConfigs.$inferInsert;
export type PushSubscription = typeof pushSubscriptions.$inferSelect;

/**
 * Attempt counters for `src/lib/rate-limit.ts` (issue #121): one row per key per fixed
 * window. `key` is `<rule>:<id>` (a user id, an HMAC of an IP, a Telegram id or chat id)
 * and deliberately has no foreign key: a merged account's counter simply expires. Old rows
 * are swept on use via the `window_start` index.
 */
export const rateLimitHits = pgTable(
  "rate_limit_hits",
  {
    key: text("key").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull().default(1),
  },
  (t) => [
    primaryKey({ columns: [t.key, t.windowStart] }),
    index("rate_limit_hits_window_idx").on(t.windowStart),
  ],
);

/**
 * An MCP client's access to a user's groups (issue #149). `kind` 'token' is a personal
 * `sbk_…` token; 'oauth' arrives with the OAuth phase. Only the sha256 of the token is
 * stored, so a database leak can't be replayed; `token_prefix` is for display.
 * A revoked connection keeps its row so audit entries can still name it.
 */
export const mcpConnections = pgTable(
  "mcp_connections",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** 'token' | 'oauth' */
    kind: varchar("kind", { length: 8 }).notNull(),
    name: text("name").notNull(),
    /** NULL for an OAuth connection: its tokens live in `oauth_tokens`. */
    tokenHash: text("token_hash").unique(),
    /** The client an OAuth connection was granted to; NULL for a personal token. */
    oauthClientId: integer("oauth_client_id").references((): AnyPgColumn => oauthClients.id, {
      onDelete: "set null",
    }),
    tokenPrefix: varchar("token_prefix", { length: 16 }).notNull(),
    /** 'read' | 'write' */
    access: varchar("access", { length: 8 }).notNull(),
    allGroups: boolean("all_groups").notNull().default(false),
    groupIds: integer("group_ids")
      .array()
      .notNull()
      .default(sql`'{}'::integer[]`),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("mcp_connections_user_idx").on(t.userId)],
);

/**
 * A registered OAuth client (dynamic client registration, RFC 7591). Anyone may register one,
 * so it grants nothing by itself: access exists only after a signed-in person approves it on
 * the consent page. `client_secret_hash` is NULL for a public client (PKCE only).
 */
export const oauthClients = pgTable("oauth_clients", {
  id: serial("id").primaryKey(),
  clientId: varchar("client_id", { length: 64 }).notNull().unique(),
  clientSecretHash: text("client_secret_hash"),
  /** Shown on the consent page and in "透過 X 記錄", so it is cleaned on the way in. */
  name: text("name").notNull(),
  redirectUris: text("redirect_uris").array().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * An authorization code: 10 minutes, single use, and it carries what the person approved.
 * The connection is created when the code is exchanged, so an abandoned approval leaves
 * nothing in 連結的應用程式. `used_at` is set atomically; a replayed code revokes the
 * connection it produced.
 */
export const oauthCodes = pgTable(
  "oauth_codes",
  {
    id: serial("id").primaryKey(),
    codeHash: text("code_hash").notNull().unique(),
    clientId: integer("client_id")
      .notNull()
      .references(() => oauthClients.id, { onDelete: "cascade" }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    redirectUri: text("redirect_uri").notNull(),
    pkceChallenge: text("pkce_challenge").notNull(),
    access: varchar("access", { length: 8 }).notNull(),
    allGroups: boolean("all_groups").notNull().default(false),
    groupIds: integer("group_ids")
      .array()
      .notNull()
      .default(sql`'{}'::integer[]`),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    connectionId: integer("connection_id").references(() => mcpConnections.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("oauth_codes_expires_idx").on(t.expiresAt)],
);

/** Access (1 h) and refresh (90 d) tokens of an OAuth connection. Only the hash is stored. */
export const oauthTokens = pgTable(
  "oauth_tokens",
  {
    id: serial("id").primaryKey(),
    connectionId: integer("connection_id")
      .notNull()
      .references(() => mcpConnections.id, { onDelete: "cascade" }),
    /** 'access' | 'refresh' */
    kind: varchar("kind", { length: 8 }).notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** A refresh token is single use; presenting a used one again revokes the connection. */
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("oauth_tokens_connection_idx").on(t.connectionId)],
);

/**
 * Keys of `add_expense` / `add_settlement` calls, so a client that resends gets the
 * original record instead of a second one. `record_id` is NULL while the first call is
 * still running. Rows older than 24 h are ignored and swept on use.
 */
export const mcpIdempotency = pgTable(
  "mcp_idempotency",
  {
    id: serial("id").primaryKey(),
    connectionId: integer("connection_id")
      .notNull()
      .references(() => mcpConnections.id, { onDelete: "cascade" }),
    key: varchar("key", { length: 128 }).notNull(),
    recordId: integer("record_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("mcp_idempotency_key_uniq").on(t.connectionId, t.key),
    index("mcp_idempotency_created_idx").on(t.createdAt),
  ],
);

/**
 * One row per MCP tool call (issue #153): what a linked application did and how it ended, for
 * the connection's 使用紀錄 page. Deliberately no arguments, descriptions or image data: only
 * ids and a fixed outcome vocabulary (`src/lib/mcp-call-log.ts`). Rows older than 30 days are
 * swept as new ones are written. `group_id` has no FK: a refused call may name a group the
 * caller can't see, and the row should say so rather than be dropped.
 */
export const mcpCallLog = pgTable(
  "mcp_call_log",
  {
    id: serial("id").primaryKey(),
    connectionId: integer("connection_id")
      .notNull()
      .references(() => mcpConnections.id, { onDelete: "cascade" }),
    tool: varchar("tool", { length: 32 }).notNull(),
    groupId: integer("group_id"),
    /** `ok` / `preview` / `duplicate` / `possible_duplicate`, or a `ToolErrorCode`. */
    outcome: varchar("outcome", { length: 24 }).notNull(),
    recordId: integer("record_id"),
    durationMs: integer("duration_ms").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("mcp_call_log_conn_idx").on(t.connectionId, t.id.desc())],
);

export type McpConnection = typeof mcpConnections.$inferSelect;
export type OauthClient = typeof oauthClients.$inferSelect;

/**
 * Applied data migrations (scripts/migrate.ts creates it with the same shape).
 * Declared here only so `db:push` doesn't see an unknown table and drop it.
 */
export const schemaMigrations = pgTable("schema_migrations", {
  id: text("id").primaryKey(),
  appliedAt: timestamp("applied_at", { withTimezone: true }).notNull().defaultNow(),
});
