/**
 * Response shapes of the `/api/**` routes the two frontends read. One definition
 * here instead of one per page: the pages used to declare their own `MeResponse`,
 * `MembersResponse` and `AvatarsResponse`, and the copies had already drifted
 * apart (`status` optional in one, absent in another).
 *
 * Types only, so a client bundle can import it without pulling in the routes.
 */
import type { ArchiveRef, ArchiveSummary, CandidatesResponse } from "@/lib/archives";
import type { SettlementPreview } from "@/lib/group-settlement-settings";
import type { ActivityEntry } from "@/lib/record-history";
import type { Restorable } from "@/lib/records/restore";
import type { CurrencyAmount, SettlementMode } from "@/lib/settlement-mode";
import type { BeancountConfigInput } from "@/lib/zod";

export type ActivityResponse = {
  entries: ActivityEntry[];
  nextCursor: number | null;
  /** One record's history: set while it is deleted and can be restored. */
  restorable?: Restorable | null;
};

export type MeResponse = {
  userId: number;
  groups: Array<{
    id: number;
    title: string;
    settlementCurrency: string;
    /** 結算方式 (issue #201): the record forms hide the rate field under 保留各幣別. */
    settlementMode: SettlementMode;
    /** ISO time anything in the group's ledger last changed, by anyone; the group's creation if never. */
    lastActivityAt: string;
  }>;
  /** Set by a Telegram deep link (startapp); always null on the web. */
  activeGroupId: number | null;
  activeExpenseId: number | null;
  /** Set with `activeExpenseId` by a `…_exp_<id>_rcp` deep link: open at the receipt photos. */
  activeFocus?: "receipts" | null;
  activeSettlementId: number | null;
  activeRefundId: number | null;
  /** 封存的帳 (issue #210): set by a `…_arc_<id>` deep link. */
  activeArchiveId?: number | null;
  /** Set by a `join_<code>` deep link; always null on the web. */
  activeInviteCode: string | null;
};

export type GroupPhotosResponse = { photos: Record<number, string | null> };

/** The caller's net balance per group id (positive = others owe them), in that group's currency. */
export type MyBalancesResponse = {
  balances: Record<number, { amount: number; currency: string }>;
};

export type ProfileResponse = {
  /** The name the person chose; null = the provider's (`firstName` + `lastName`). */
  displayName: string | null;
  firstName: string;
  lastName: string | null;
  username: string | null;
  /** The picture `pickAvatar` resolved: the chosen source, else automatic. */
  photoUrl: string | null;
  /** `users.avatar_source`; null = automatic. */
  avatarSource: string | null;
  /** Linked login methods that have a picture, in the order automatic tries them. */
  avatarOptions: Array<{ source: string; url: string }>;
};

/** PATCH /api/me/profile. An omitted key is left unchanged; null resets it. */
export type ProfileUpdate = {
  displayName?: string | null;
  avatarSource?: string | null;
};

export type IdentitiesResponse = {
  /** Providers linked to this account. */
  linked: string[];
  /** Providers configured on this deployment (Telegram is always among them). */
  enabled: string[];
};

/** One side of `GET /api/me/merge`. */
export type AccountMergeSide = {
  userId: number;
  name: string;
  photoUrl: string | null;
  /** Login methods on this account. */
  providers: string[];
  groupCount: number;
  /** Expenses and settlements this account pays or owes in. */
  recordCount: number;
  /** The account the viewer is signed in as right now. */
  isCurrent: boolean;
};

export type AccountMergePreview = {
  /** The signed-in account first, then the one just proven by OAuth. */
  accounts: [AccountMergeSide, AccountMergeSide];
  /** Which account the page preselects to keep. */
  suggestedKeepId: number;
  /** Why these two can't be merged, or null when they can. */
  blocked: string | null;
  /** Groups both accounts are members of; they become one member there. */
  sharedGroups: { id: number; title: string }[];
  /** Groups the merged account will be in. */
  totalGroups: number;
  /** Settlements between the two accounts, which would read "A → A" afterwards. */
  selfSettlements: number;
};

export type Member = {
  id: number;
  displayName: string | null;
  firstName: string;
  lastName: string | null;
  username: string | null;
  status: string;
  /** Has a name but no account (added from the member list). */
  isPlaceholder: boolean;
};

export type MembersResponse = { members: Member[] };

export type SettingsResponse = {
  settlementCurrency: string;
  /** 結算方式 (issue #201). */
  settlementMode: SettlementMode;
  timezone: string;
};

/** POST /api/groups/[id]/settings/preview: what saving a 貨幣與匯率 draft would do. */
export type SettlementPreviewResponse = SettlementPreview;

/** GET /api/groups/[id]: what the 群組設定 card shows besides the picture (from `/avatars`). */
export type GroupInfoResponse = {
  id: number;
  title: string;
  /** A Telegram group's name and photo are the chat's, so the App can't change them. */
  hasTelegramChat: boolean;
};

export type AvatarsResponse = {
  groupPhoto: string | null;
  userPhotos: Record<number, string | null>;
};

export type ExpensePayer = {
  userId: number;
  displayName: string | null;
  firstName: string;
  lastName: string | null;
  username: string | null;
  amount: number;
};

export type ExpenseSplit = {
  debtorId: number;
  displayName: string | null;
  firstName: string;
  lastName: string | null;
  username: string | null;
  amount: number;
};

export type ExpenseListItem = {
  id: number;
  type: "expense" | "settlement" | "refund";
  amount: number;
  currency: string;
  description: string | null;
  /** Whether the record has a 備註; the list marks it, the record's page shows it. */
  hasNote: boolean;
  spentAt: string;
  payers: ExpensePayer[];
  splits: ExpenseSplit[];
};

export type ExpensesResponse = {
  expenses: ExpenseListItem[];
  /** Opaque cursor for the next (older) page; null on the last one. */
  nextCursor: string | null;
  /** Every record in the group, expenses and settlements; sent with the first page only. */
  total?: number | null;
  /**
   * With a filter or 只看我的 on: how many records match and what they add up to. Sent
   * with the first page only, and null without a filter.
   */
  summary?: ExpenseListSummary | null;
};

/** A sum of records, in the settlement currency and in each original currency. */
export type ExpenseSum = {
  converted: number;
  /** Settlement currency first. */
  byCurrency: Array<{ currency: string; amount: number }>;
};

export type ExpenseListSummary = {
  matched: number;
  /** The group's settlement currency, which `converted` is in. */
  currency: string;
  /** Each kind summed apart, as positive amounts; null when none of that kind matched. */
  expenses: ExpenseSum | null;
  refunds: ExpenseSum | null;
  settlements: ExpenseSum | null;
  /**
   * The viewer's net over what matched (paid − owed, what 淨額 shows on each row); null
   * when no rate could be fetched, like the sums above.
   */
  net: ExpenseSum | null;
};

/** `GET …/expenses/facets`: the counts in the filter panel (keys are ids or codes). */
export type ExpenseFacetsResponse = {
  matched: number;
  /** Every currency the group has a record in; 幣別 is offered only for two or more. */
  currenciesUsed: string[];
  date: { all: number; this_month: number; last_month: number };
  payer: Record<string, number>;
  sharer: Record<string, number>;
  currency: Record<string, number>;
  type: Record<string, number>;
  note: { all: number; yes: number; no: number };
};

export type BalanceResponse = {
  currency: string;
  settlementMode: SettlementMode;
  balances: Array<{
    userId: number;
    amount: number;
    /** The balance in each original currency (not converted), settlement currency first. */
    byCurrency: CurrencyAmount[];
    displayName: string | null;
    firstName: string | null;
    lastName: string | null;
    username: string | null;
  }>;
};

export type ExpenseDetail = {
  id: number;
  createdBy: number | null;
  createdAt: string | null;
  /** The AI assistant it was entered through (issue #150), or null. */
  createdVia: string | null;
  lastActivity: { actorId: number | null; at: string; via: string | null } | null;
  amount: number;
  currency: string;
  fxRate: number | null;
  fxQuote: string | null;
  description: string | null;
  /** 備註, or null. */
  note: string | null;
  payers: Array<{ payerId: number; amount: number }>;
  spentAt: string;
  receiptFileIds: string[];
  /** Signed `/api/tg-photo` link for each id in `receiptFileIds`. */
  receiptUrls: Record<string, string>;
  splits: Array<{
    debtorId: number;
    amount: number;
    shareType: string;
    splitValue: number | null;
  }>;
  /** Money that came back on this expense (issue #178), oldest first. */
  refunds?: RefundSummary[];
  /** 封存 (issue #210): the archive it is in; the form is read-only while this is set. */
  archive: ArchiveRef | null;
};

export type RefundSummary = {
  id: number;
  amount: number;
  currency: string;
  refundedAt: string;
  receivedBy: number | null;
};

/** The expense a refund belongs to, as the refund form needs it. */
export type RefundParent = {
  id: number;
  description: string | null;
  currency: string;
  spentAt: string;
  /** Its split, which a 'ratio' refund is shared back by. */
  splits: Array<{ userId: number; amount: number }>;
  /** Who paid it, largest share first: a new refund lands with the first by default. */
  payers: Array<{ userId: number; amount: number }>;
};

export type RefundDetail = {
  id: number;
  expenseId: number;
  expense: RefundParent;
  createdBy: number | null;
  createdAt: string | null;
  createdVia: string | null;
  lastActivity: { actorId: number | null; at: string; via: string | null } | null;
  amount: number;
  currency: string;
  fxRate: number | null;
  fxQuote: string | null;
  refundedAt: string;
  description: string | null;
  note: string | null;
  receivedBy: number | null;
  split: "ratio" | "custom";
  shares: Array<{ userId: number; amount: number }>;
  receiptFileIds: string[];
  receiptUrls: Record<string, string>;
  /** 封存 (issue #210): the archive it is in; the form is read-only while this is set. */
  archive: ArchiveRef | null;
};

export type SettlementDetail = {
  id: number;
  createdBy: number | null;
  createdAt: string | null;
  /** The AI assistant it was entered through (issue #150), or null. */
  createdVia: string | null;
  lastActivity: { actorId: number | null; at: string; via: string | null } | null;
  amount: number;
  currency: string;
  fxRate: number | null;
  fxQuote: string | null;
  settledAt: string;
  /** 備註, or null. */
  note: string | null;
  from: { userId: number };
  to: { userId: number };
  /** 封存 (issue #210): the archive it is in; the form is read-only while this is set. */
  archive: ArchiveRef | null;
};

/** 封存的帳 (issue #210). */
export type ArchivesResponse = {
  archives: ArchiveSummary[];
  /** Records in the current ledger, for 「目前的帳 · N 筆」. */
  currentRecordCount: number;
};
export type { ArchiveRef, ArchiveSummary, CandidatesResponse };

export type StatsResponse = {
  currency: string;
  selectedUserId: number;
  range: { key: string; from: string; to: string };
  monthly: Array<{ month: string; groupTotal: number; memberShare: number }>;
  netTrend: Array<{ date: string; net: number }>;
  byPayer: Array<{
    userId: number;
    displayName: string | null;
    firstName: string;
    lastName: string | null;
    username: string | null;
    total: number;
  }>;
};

export type RateRow = {
  id: number;
  base: string;
  quote: string;
  rate: number;
  updatedAt: string;
  /** Records in the currency this rate converts (0 for a pair that converts nothing). Under
   *  保留各幣別 a rate with records can't be deleted. */
  recordCount: number;
};
export type RatesResponse = {
  settlementCurrency: string;
  settlementMode: SettlementMode;
  /** Records per currency, for every currency the group has records in. */
  recordCounts: Record<string, number>;
  rates: RateRow[];
};

export type EffectiveRateResponse = {
  rate: number | null;
  source: string | null;
  marketRate: number | null;
  /** Present only when the request asked for `counts`. */
  affectedExpenses?: number;
  affectedSettlements?: number;
  /** Records in `base` with a rate of their own for `quote` (issue #208). */
  pinnedRecords?: number;
};

/** Always filled in: an unsaved account comes back as its default. */
export type BeancountConfigResponse = { config: BeancountConfigInput };

export type BeancountExportSummary = {
  /** Records the file would hold. */
  included: number;
  /** Records an earlier export covered that the file would correct (issue #124). */
  corrected: number;
  /** Records in the range that don't touch the caller's ledger. */
  skipped: number;
  /** ISO; null = never exported, so 上次匯出後 means everything. */
  lastExportedAt: string | null;
  /** Whether 傳到我的私訊 can reach the caller at all. */
  telegramLinked: boolean;
};

export type DeleteRequestResponse = {
  request: {
    id: number;
    requestedBy: number;
    requestedByName: string;
    createdAt: string;
    expiresAt: string;
  } | null;
};

/** `DELETE /api/groups/[id]` either deletes at once or opens a request for the others to approve. */
export type DeleteGroupResponse = { ok?: boolean; pending?: boolean };

/** GET/POST /api/groups/[id]/invite */
/** `code` is null for a group that has not had one issued yet. */
export type InviteResponse = {
  code: string | null;
  /** The t.me link that opens the Mini App on this invite; null without a code or bot username. */
  miniLink: string | null;
};

/** POST /api/groups */
export type CreateGroupResponse = { id: number };

/** GET /api/invites/[code] */
export type InvitePreviewResponse = {
  groupId: number;
  title: string;
  memberCount: number;
  alreadyMember: boolean;
  /** Name-only members the visitor can claim; empty once they have joined. */
  placeholders: { id: number; name: string }[];
};

/** GET /api/groups/[id]/members/[userId]/merge */
export type MergePreviewResponse = {
  expenses: number;
  settlements: number;
  /** Of `settlements`, how many run between the two people and would read "A → A". */
  selfSettlements: number;
  /** The placeholder's net position per record currency (paid − owed). */
  net: Record<string, number>;
};

/** POST /api/invites/[code]/accept */
export type AcceptInviteResponse = { groupId: number };

/** GET /api/me/push-subscriptions */
export type PushSubscriptionsResponse = {
  /** False when the server has no VAPID keys: the 通知 section is hidden. */
  configured: boolean;
  /** How many of the caller's devices receive push. */
  count: number;
};

/** GET /api/groups/[id]/chat */
export type GroupChatResponse = {
  /** The group is bound to a Telegram chat. */
  linked: boolean;
  /** The chat's name when it was bound; null when the group has no chat. */
  title: string | null;
  /**
   * The chat has forum topics (Telegram's `is_forum`), asked live; null when there is no chat or
   * Telegram couldn't be asked. Decides whether 記帳通知發送位置 is shown.
   */
  isForum: boolean | null;
  /** 記帳通知發送位置: the chosen topic, or null for the chat's General. */
  noticeThread: { id: number; name: string | null } | null;
};

/** GET /api/groups/[id]/notifications */
export type GroupNotificationsResponse = {
  muted: boolean;
  /** The group has a Telegram chat, whose messages already tell its members what changed. */
  telegramLinked: boolean;
};

/** GET and PATCH /api/me/notification-settings */
export type { NotificationSettings } from "@/lib/push-prefs";

/** GET and PATCH /api/me/groups/notifications */
export type MyGroupNotificationsResponse = {
  /** Most recently active first. */
  groups: { id: number; title: string; telegramLinked: boolean; muted: boolean }[];
};

/** One row of `GET /api/me/mcp-connections` (never the token hash). Dates are ISO strings. */
export type McpConnectionItem = {
  id: number;
  kind: "token" | "oauth";
  name: string;
  /** The first characters of the token, for telling two apart. */
  tokenPrefix: string;
  access: "read" | "write";
  allGroups: boolean;
  groupIds: number[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
};

/** What the OAuth consent page shows (`GET /api/oauth/consent`). */
export type OauthConsentInfo = {
  client: { name: string; redirectLabel: string };
  requestedAccess: "read" | "write";
  groups: { id: number; title: string; settlementCurrency: string }[];
};

/** A person's answer on the consent page (`POST /api/oauth/consent`). */
export type OauthConsentDecision = {
  /** The authorize request as it arrived in the page's query string. */
  params: Record<string, string>;
  approve: boolean;
  access: "read" | "write";
  allGroups: boolean;
  groupIds: number[];
};

/** One row of `GET /api/me/mcp-connections/[id]/calls` (issue #153). */
export type McpCallItem = {
  id: number;
  tool: string;
  groupId: number | null;
  /** `ok` / `preview` / … or a tool error code; see `outcomeInfo`. */
  outcome: string;
  recordId: number | null;
  durationMs: number;
  createdAt: string;
};
export type McpCallsResponse = { calls: McpCallItem[]; nextCursor: number | null };

export type McpConnectionsResponse = { connections: McpConnectionItem[] };

/** `POST /api/me/mcp-connections`: the only time the plaintext token is ever returned. */
export type CreateMcpConnectionResponse = { connection: McpConnectionItem; token: string };
