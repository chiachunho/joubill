import { createApi } from "@reduxjs/toolkit/query/react";

import type { ActivitySource } from "@/lib/activity-source";
import { apiErrorStatus } from "@/lib/api-error";
import type {
  AcceptInviteResponse,
  AccountMergePreview,
  ActivityResponse,
  ArchivesResponse,
  ArchiveSummary,
  AvatarsResponse,
  BalanceResponse,
  BeancountConfigResponse,
  BeancountExportSummary,
  CandidatesResponse,
  CreateGroupResponse,
  CreateMcpConnectionResponse,
  DeleteGroupResponse,
  DeleteRequestResponse,
  EffectiveRateResponse,
  ExpenseDetail,
  ExpenseFacetsResponse,
  ExpensesResponse,
  GroupChatResponse,
  GroupInfoResponse,
  GroupNotificationsResponse,
  GroupPhotosResponse,
  IdentitiesResponse,
  InvitePreviewResponse,
  InviteResponse,
  McpCallsResponse,
  McpConnectionItem,
  McpConnectionsResponse,
  MembersResponse,
  MeResponse,
  MergePreviewResponse,
  MyBalancesResponse,
  MyGroupNotificationsResponse,
  NotificationSettings,
  OauthConsentDecision,
  OauthConsentInfo,
  ProfileResponse,
  ProfileUpdate,
  PushSubscriptionsResponse,
  RatesResponse,
  RefundDetail,
  RefundParent,
  SettingsResponse,
  SettlementDetail,
  SettlementPreviewResponse,
  StatsResponse,
} from "@/lib/api-types";
import type { CallFilter } from "@/lib/mcp-call-log";
import type { CreateConnectionInput, UpdateConnectionInput } from "@/lib/mcp-connection-input";
import type { OldRecordChoices } from "@/lib/rate-draft";
import type { RestoredRecord } from "@/lib/records/restore";
import type { SettlementMode } from "@/lib/settlement-mode";
import type { BeancountConfigInput } from "@/lib/zod";

import { apiBaseQuery } from "./base-query";
import { withSlowRefetch } from "./slow-refetch";

/** A group id as it appears in a URL or a page param; the cache tags normalise it to a string. */
export type GroupId = string | number;

/** 「舊紀錄要用哪個匯率」 per currency (issue #208), as the settings PATCH and preview take it. */
type OldRecordsArg = Array<{ base: string } & OldRecordChoices>;

const g = (groupId: GroupId) => String(groupId);

/**
 * Tag types, and what each one means. Every record mutation names the tags it
 * touches here instead of every form carrying its own list of keys to refresh:
 * that list used to be copied into three components, and a key left out of one
 * copy meant a page quietly showing numbers from before the edit.
 *
 * Group-scoped tags carry the group id. `Expense` / `Settlement` carry
 * `<groupId>` for "every record of that group" (a rate change touches all of
 * their converted amounts) and `<groupId>:<recordId>` for one record's detail.
 */
const tagTypes = [
  "Me",
  "Profile",
  "Identities",
  "McpConnections",
  "McpCalls",
  "GroupPhotos",
  "Group",
  "Members",
  "Settings",
  "Avatars",
  "Expenses",
  "Expense",
  "Settlement",
  "Refund",
  "Balance",
  "Stats",
  "Activity",
  "Rates",
  "EffectiveRate",
  "Beancount",
  "BeancountExport",
  "DeleteRequest",
  "Invite",
  "PushSubscriptions",
  "GroupNotifications",
  "NotificationSettings",
  "MyGroupNotifications",
  "GroupChat",
  "Archives",
] as const;

type Tag = { type: (typeof tagTypes)[number]; id: string };

const tag = (type: Tag["type"], id: string): Tag => ({ type, id });

/**
 * Every cached read that shows a person's name or picture, in every group (a bare type
 * invalidates all of its ids). A profile change reaches all of a person's groups at once, and
 * the viewer can't know which groups' caches hold them, so this is deliberately wide.
 */
const peopleTags = [
  "Members",
  "Avatars",
  "Expenses",
  "Balance",
  "Stats",
  "Activity",
  "DeleteRequest",
] as const satisfies readonly Tag["type"][];

/**
 * What any create / edit / delete of an expense or settlement changes. `Me` is in it because the
 * group list sorts by, and shows, when each group last changed. `Rates` / `EffectiveRate`
 * because under 保留各幣別 a record in a currency new to the group creates its group rate
 * (`ensureGroupRate`), and the rates list counts records per currency.
 */
function ledgerTags(groupId: GroupId): Tag[] {
  return [
    tag("Me", "LIST"),
    tag("Expenses", g(groupId)),
    tag("Balance", g(groupId)),
    tag("Stats", g(groupId)),
    tag("Activity", g(groupId)),
    tag("BeancountExport", g(groupId)),
    tag("Rates", g(groupId)),
    tag("EffectiveRate", g(groupId)),
    // 目前的帳 · N 筆 in the 統計 / 匯出 pickers (`currentRecordCount`).
    tag("Archives", g(groupId)),
  ];
}

/**
 * Balances, stats and every record's converted amount are derived from the
 * group's rates and settlement currency, so a change to either refreshes all of it.
 */
function derivedFromRatesTags(groupId: GroupId): Tag[] {
  return [
    ...ledgerTags(groupId),
    tag("Expense", g(groupId)),
    tag("Settlement", g(groupId)),
    tag("Refund", g(groupId)),
    tag("Rates", g(groupId)),
    tag("EffectiveRate", g(groupId)),
  ];
}

/**
 * What archiving, renaming or merging archives changes (issue #210): the current ledger and
 * everything derived from it, the archive list, and every record's detail, whose read-only note
 * names its archive.
 */
function archiveChangeTags(groupId: GroupId): Tag[] {
  return [
    ...ledgerTags(groupId),
    tag("Archives", g(groupId)),
    tag("Expense", g(groupId)),
    tag("Settlement", g(groupId)),
    tag("Refund", g(groupId)),
  ];
}

const baseApi = createApi({
  reducerPath: "api",
  baseQuery: apiBaseQuery,
  tagTypes,
  // Show what is cached and refetch behind it when the data is older than 5 s: the
  // stale-while-revalidate behaviour the app had before RTK Query (5 s dedupe window).
  refetchOnMountOrArgChange: 5,
  // The old cache never expired within a session, so coming back to a page was instant.
  keepUnusedDataFor: 300,
  endpoints: (build) => ({
    // ---- reads ----------------------------------------------------------------
    getMe: build.query<MeResponse, void>({
      query: () => ({ url: "/api/me/groups" }),
      providesTags: [tag("Me", "LIST")],
    }),
    /**
     * The viewer's balance in each group, for the group list. Tagged with every group's
     * `Balance`, so whatever refreshes one group's balance refreshes this too, and with `Me`, so
     * joining or leaving a group does.
     */
    getMyBalances: build.query<MyBalancesResponse, void>({
      query: () => ({ url: "/api/me/groups/balances" }),
      providesTags: (r) => [
        tag("Me", "LIST"),
        ...Object.keys(r?.balances ?? {}).map((id) => tag("Balance", id)),
      ],
    }),
    getGroupPhotos: build.query<GroupPhotosResponse, void>({
      query: () => ({ url: "/api/me/groups/photos" }),
      providesTags: [tag("GroupPhotos", "LIST")],
    }),
    getInvite: build.query<InviteResponse, GroupId>({
      query: (groupId) => ({ url: `/api/groups/${groupId}/invite` }),
      providesTags: (_r, _e, groupId) => [tag("Invite", g(groupId))],
    }),
    getInvitePreview: build.query<InvitePreviewResponse, string>({
      query: (code) => ({ url: `/api/invites/${encodeURIComponent(code)}` }),
    }),
    getProfile: build.query<ProfileResponse, void>({
      query: () => ({ url: "/api/me/profile" }),
      providesTags: [tag("Profile", "ME")],
    }),
    getIdentities: build.query<IdentitiesResponse, void>({
      query: () => ({ url: "/api/me/identities" }),
      providesTags: [tag("Identities", "ME")],
    }),
    getMcpConnections: build.query<McpConnectionsResponse, void>({
      query: () => ({ url: "/api/me/mcp-connections" }),
      providesTags: [tag("McpConnections", "ME")],
    }),
    /** A connection's tool calls (issue #153), newest first; the cursor is the last row's id. */
    getMcpCalls: build.infiniteQuery<
      McpCallsResponse,
      { connectionId: number; filter?: CallFilter },
      number
    >({
      infiniteQueryOptions: {
        initialPageParam: 0,
        getNextPageParam: (lastPage) => lastPage.nextCursor,
      },
      query: ({ queryArg: { connectionId, filter }, pageParam }) => {
        const params: string[] = [];
        if (filter && filter !== "all") params.push(`filter=${filter}`);
        if (pageParam) params.push(`cursor=${pageParam}`);
        return {
          url: `/api/me/mcp-connections/${connectionId}/calls${params.length ? `?${params.join("&")}` : ""}`,
        };
      },
      providesTags: (_r, _e, { connectionId }) => [tag("McpCalls", String(connectionId))],
    }),
    // `search` is the page's query string, "?client_id=…": the authorize request being approved.
    // Read once per visit; a stale copy of someone's pending request has no use.
    getOauthConsent: build.query<OauthConsentInfo, string>({
      query: (search) => ({ url: `/api/oauth/consent${search}` }),
      keepUnusedDataFor: 0,
    }),
    // The ticket rides in an httpOnly cookie; this is read once, on the confirm page.
    getAccountMergePreview: build.query<AccountMergePreview, void>({
      query: () => ({ url: "/api/me/merge" }),
      keepUnusedDataFor: 0,
    }),
    getMembers: build.query<MembersResponse, GroupId>({
      query: (groupId) => ({ url: `/api/groups/${groupId}/members` }),
      providesTags: (_r, _e, groupId) => [tag("Members", g(groupId))],
    }),
    getGroupInfo: build.query<GroupInfoResponse, GroupId>({
      query: (groupId) => ({ url: `/api/groups/${groupId}` }),
      providesTags: (_r, _e, groupId) => [tag("Group", g(groupId))],
    }),
    getSettings: build.query<SettingsResponse, GroupId>({
      query: (groupId) => ({ url: `/api/groups/${groupId}/settings` }),
      providesTags: (_r, _e, groupId) => [tag("Settings", g(groupId))],
    }),
    getAvatars: build.query<AvatarsResponse, GroupId>({
      query: (groupId) => ({ url: `/api/groups/${groupId}/avatars` }),
      providesTags: (_r, _e, groupId) => [tag("Avatars", g(groupId))],
    }),
    /**
     * The group's records, newest first, a page at a time behind a `(spent_at, id)`
     * cursor. Invalidating `Expenses` refetches every loaded page, so an edit to a
     * row on page 2 shows up without the list resetting to page 1.
     */
    getExpenses: build.infiniteQuery<
      ExpensesResponse,
      /**
       * `filter`: `filterQueryString` from `expense-filter.ts` ("" or absent for none).
       * `archive`: one archive's records (封存, issue #210) instead of the current ledger.
       */
      { groupId: GroupId; filter?: string; archive?: number },
      /** The `nextCursor` of the page before; "" for the first page. */
      string
    >({
      infiniteQueryOptions: {
        initialPageParam: "",
        getNextPageParam: (lastPage) => lastPage.nextCursor,
      },
      query: ({ queryArg: { groupId, filter, archive }, pageParam }) => {
        const params = [
          ...(filter ? [filter] : []),
          ...(archive ? [`archive=${archive}`] : []),
          ...(pageParam ? [`cursor=${encodeURIComponent(pageParam)}`] : []),
        ];
        return {
          url: `/api/groups/${groupId}/expenses${params.length ? `?${params.join("&")}` : ""}`,
        };
      },
      providesTags: (_r, _e, { groupId }) => [tag("Expenses", g(groupId))],
    }),
    /** The counts in the record list's filter panel, for the filter being edited there. */
    getExpenseFacets: build.query<
      ExpenseFacetsResponse,
      { groupId: GroupId; filter: string; archive?: number }
    >({
      query: ({ groupId, filter, archive }) => {
        const qs = [filter, archive ? `archive=${archive}` : ""].filter(Boolean).join("&");
        return { url: `/api/groups/${groupId}/expenses/facets${qs ? `?${qs}` : ""}` };
      },
      providesTags: (_r, _e, { groupId }) => [tag("Expenses", g(groupId))],
    }),
    getBalance: build.query<BalanceResponse, GroupId>({
      query: (groupId) => ({ url: `/api/groups/${groupId}/balance` }),
      providesTags: (_r, _e, groupId) => [tag("Balance", g(groupId))],
    }),
    getExpense: build.query<ExpenseDetail, { groupId: GroupId; expenseId: number }>({
      query: ({ groupId, expenseId }) => ({ url: `/api/groups/${groupId}/expenses/${expenseId}` }),
      providesTags: (_r, _e, { groupId, expenseId }) => [
        tag("Expense", g(groupId)),
        tag("Expense", `${groupId}:${expenseId}`),
      ],
    }),
    getSettlement: build.query<SettlementDetail, { groupId: GroupId; settlementId: number }>({
      query: ({ groupId, settlementId }) => ({
        url: `/api/groups/${groupId}/settlements/${settlementId}`,
      }),
      providesTags: (_r, _e, { groupId, settlementId }) => [
        tag("Settlement", g(groupId)),
        tag("Settlement", `${groupId}:${settlementId}`),
      ],
    }),
    getRefund: build.query<RefundDetail, { groupId: GroupId; refundId: number }>({
      query: ({ groupId, refundId }) => ({ url: `/api/groups/${groupId}/refunds/${refundId}` }),
      providesTags: (_r, _e, { groupId, refundId }) => [
        tag("Refund", g(groupId)),
        tag("Refund", `${groupId}:${refundId}`),
      ],
    }),
    /** The expense a new refund is recorded on (its split, for a 'ratio' refund). */
    getRefundParent: build.query<RefundParent, { groupId: GroupId; expenseId: number }>({
      query: ({ groupId, expenseId }) => ({
        url: `/api/groups/${groupId}/expenses/${expenseId}/refunds`,
      }),
      providesTags: (_r, _e, { groupId, expenseId }) => [
        tag("Expense", g(groupId)),
        tag("Expense", `${groupId}:${expenseId}`),
      ],
    }),
    getStats: build.query<
      StatsResponse,
      {
        groupId: GroupId;
        /** The member being viewed; the caller when omitted. */
        userId?: number;
        range: string;
        /** Full ISO instants, required for `range: "custom"`. */
        from?: string;
        to?: string;
        /** One archive's records (封存, issue #210) instead of the current ledger. */
        archive?: number;
      }
    >({
      query: ({ groupId, userId, range, from, to, archive }) => {
        const qs = new URLSearchParams();
        if (archive) qs.set("archive", String(archive));
        if (userId !== undefined) qs.set("userId", String(userId));
        qs.set("range", range);
        if (from) qs.set("from", from);
        if (to) qs.set("to", to);
        return { url: `/api/groups/${groupId}/stats?${qs.toString()}` };
      },
      providesTags: (_r, _e, { groupId }) => [tag("Stats", g(groupId))],
    }),
    // ---- 封存的帳 (issue #210) ------------------------------------------------------
    getArchives: build.query<ArchivesResponse, GroupId>({
      query: (groupId) => ({ url: `/api/groups/${groupId}/archives` }),
      providesTags: (_r, _e, groupId) => [tag("Archives", g(groupId))],
    }),
    getArchive: build.query<ArchiveSummary, { groupId: GroupId; archiveId: number }>({
      query: ({ groupId, archiveId }) => ({
        url: `/api/groups/${groupId}/archives/${archiveId}`,
      }),
      providesTags: (_r, _e, { groupId }) => [tag("Archives", g(groupId))],
    }),
    /** The current ledger's records with each person's net, for the 封存紀錄 selection page. */
    getArchiveCandidates: build.query<CandidatesResponse, GroupId>({
      query: (groupId) => ({ url: `/api/groups/${groupId}/archives/candidates` }),
      // What the current ledger holds, and every rate a net was converted at.
      providesTags: (_r, _e, groupId) => [
        tag("Archives", g(groupId)),
        tag("Expenses", g(groupId)),
        tag("Rates", g(groupId)),
      ],
    }),
    /**
     * 儲存後，餘額會這樣變 (issue #201): what saving a draft 結算貨幣 / 結算方式 / rates would do to
     * each member's balance, plus the rates it would add at today's market rate. A POST that
     * writes nothing; it refreshes with whatever the balances or rates depend on.
     */
    getSettlementPreview: build.query<
      SettlementPreviewResponse,
      {
        groupId: GroupId;
        settlementCurrency?: string;
        settlementMode?: SettlementMode;
        /** Rates into the (draft) settlement currency; only with 保留各幣別. */
        rates?: Array<{ base: string; rate: number }>;
        /** The rate list's own puts and deletions, which the save sends after the PATCH. */
        rateEdits?: {
          put: Array<{ base: string; rate: number }>;
          remove: string[];
          /** Currencies whose old records' own rates the save clears (older clients; the page sends `oldRecords`). */
          clearPins?: string[];
        };
        /** 「舊紀錄要用哪個匯率」 per currency (issue #208). */
        oldRecords?: OldRecordsArg;
      }
    >({
      query: ({ groupId, ...body }) => ({
        url: `/api/groups/${groupId}/settings/preview`,
        method: "POST",
        body,
      }),
      providesTags: (_r, _e, { groupId }) => [
        tag("Balance", g(groupId)),
        tag("Rates", g(groupId)),
        tag("Settings", g(groupId)),
      ],
    }),
    getRates: build.query<RatesResponse, GroupId>({
      query: (groupId) => ({ url: `/api/groups/${groupId}/rates` }),
      providesTags: (_r, _e, groupId) => [tag("Rates", g(groupId))],
    }),
    getEffectiveRate: build.query<
      EffectiveRateResponse,
      {
        groupId: GroupId;
        base: string;
        /** The currency to convert into; the group's default when omitted. */
        quote?: string;
        /** YYYY-MM-DD; today when omitted. */
        date?: string;
        /** Also count the existing records the rate would re-convert. */
        counts?: boolean;
      }
    >({
      query: ({ groupId, base, quote, date, counts }) => {
        const qs = new URLSearchParams({ base });
        if (quote) qs.set("quote", quote);
        if (date) qs.set("date", date);
        if (counts) qs.set("counts", "1");
        return { url: `/api/groups/${groupId}/rates/effective?${qs.toString()}` };
      },
      providesTags: (_r, _e, { groupId }) => [tag("EffectiveRate", g(groupId))],
    }),
    getBeancountConfig: build.query<BeancountConfigResponse, GroupId>({
      query: (groupId) => ({ url: `/api/groups/${groupId}/beancount` }),
      providesTags: (_r, _e, groupId) => [tag("Beancount", g(groupId))],
    }),
    /**
     * What the beancount export would hold for a range (`beancountRangeParams`), plus the
     * watermark. Any record change touches it (it is in `ledgerTags`), and so does an export.
     */
    getBeancountExportSummary: build.query<
      BeancountExportSummary,
      { groupId: GroupId; params: Record<string, string> }
    >({
      query: ({ groupId, params }) => ({
        url: `/api/groups/${groupId}/beancount/export/summary?${new URLSearchParams(params).toString()}`,
      }),
      providesTags: (_r, _e, { groupId }) => [tag("BeancountExport", g(groupId))],
    }),
    getDeleteRequest: build.query<DeleteRequestResponse, GroupId>({
      query: (groupId) => ({ url: `/api/groups/${groupId}/delete-request` }),
      providesTags: (_r, _e, groupId) => [tag("DeleteRequest", g(groupId))],
    }),
    /**
     * The change log, a page at a time: the feed is capped per page, so without
     * paging everything older than the first page is unreachable. `recordId` narrows
     * it to one record's history, which is short and always comes back whole.
     */
    getActivity: build.infiniteQuery<
      ActivityResponse,
      { groupId: GroupId; recordId?: string | null; source?: ActivitySource },
      /** The `nextCursor` of the page before; 0 for the first page. */
      number
    >({
      infiniteQueryOptions: {
        initialPageParam: 0,
        getNextPageParam: (lastPage) => lastPage.nextCursor,
      },
      query: ({ queryArg: { groupId, recordId, source }, pageParam }) => {
        const params: string[] = [];
        if (source && source !== "all") params.push(`source=${source}`);
        if (recordId) params.push(`record=${recordId}`);
        if (pageParam) params.push(`cursor=${pageParam}`);
        return {
          url: `/api/groups/${groupId}/activity${params.length ? `?${params.join("&")}` : ""}`,
        };
      },
      providesTags: (_r, _e, { groupId }) => [tag("Activity", g(groupId))],
    }),

    // ---- 封存的帳 (issue #210) ------------------------------------------------------
    /**
     * Moves the picked records out of the current ledger. Everything that reads the current
     * ledger moves, and so does each moved record's detail (its form turns read-only).
     */
    createArchive: build.mutation<
      { id: number; name: string; recordIds: number[] },
      { groupId: GroupId; recordIds: number[]; name?: string }
    >({
      query: ({ groupId, recordIds, name }) => ({
        url: `/api/groups/${groupId}/archives`,
        method: "POST",
        body: { recordIds, ...(name ? { name } : {}) },
      }),
      invalidatesTags: (_r, _e, { groupId }) => archiveChangeTags(groupId),
    }),
    renameArchive: build.mutation<
      ArchiveSummary,
      { groupId: GroupId; archiveId: number; name: string }
    >({
      query: ({ groupId, archiveId, name }) => ({
        url: `/api/groups/${groupId}/archives/${archiveId}`,
        method: "PATCH",
        body: { name },
      }),
      // Each record's read-only note names its archive.
      invalidatesTags: (_r, _e, { groupId }) => archiveChangeTags(groupId),
    }),
    mergeArchive: build.mutation<
      ArchiveSummary,
      { groupId: GroupId; archiveId: number; fromArchiveId: number }
    >({
      query: ({ groupId, archiveId, fromArchiveId }) => ({
        url: `/api/groups/${groupId}/archives/${archiveId}/merge`,
        method: "POST",
        body: { fromArchiveId },
      }),
      invalidatesTags: (_r, _e, { groupId }) => archiveChangeTags(groupId),
    }),

    // ---- expenses & settlements ------------------------------------------------
    createExpense: build.mutation<{ id: number }, { groupId: GroupId; body: unknown }>({
      query: ({ groupId, body }) => ({
        url: `/api/groups/${groupId}/expenses`,
        method: "POST",
        body,
      }),
      invalidatesTags: (_r, _e, { groupId }) => ledgerTags(groupId),
    }),
    updateExpense: build.mutation<
      { ok: boolean },
      { groupId: GroupId; expenseId: number; body: unknown }
    >({
      query: ({ groupId, expenseId, body }) => ({
        url: `/api/groups/${groupId}/expenses/${expenseId}`,
        method: "PATCH",
        body,
      }),
      invalidatesTags: (_r, _e, { groupId, expenseId }) => [
        ...ledgerTags(groupId),
        tag("Expense", `${groupId}:${expenseId}`),
        // Its 'ratio' refunds are recomputed from the new split.
        tag("Refund", g(groupId)),
      ],
    }),
    deleteExpense: build.mutation<{ ok: boolean }, { groupId: GroupId; expenseId: number }>({
      query: ({ groupId, expenseId }) => ({
        url: `/api/groups/${groupId}/expenses/${expenseId}`,
        method: "DELETE",
      }),
      // Not the record's own detail tag: its page is still mounted while the form navigates
      // away, and refetching a record that no longer exists would flash a 404 on the way out.
      invalidatesTags: (_r, _e, { groupId }) => ledgerTags(groupId),
    }),
    // A refund changes its expense's page too (the refund list under 參與者).
    createRefund: build.mutation<
      { id: number },
      { groupId: GroupId; expenseId: number; body: unknown }
    >({
      query: ({ groupId, expenseId, body }) => ({
        url: `/api/groups/${groupId}/expenses/${expenseId}/refunds`,
        method: "POST",
        body,
      }),
      invalidatesTags: (_r, _e, { groupId, expenseId }) => [
        ...ledgerTags(groupId),
        tag("Expense", `${groupId}:${expenseId}`),
      ],
    }),
    updateRefund: build.mutation<
      { ok: boolean },
      { groupId: GroupId; refundId: number; expenseId: number; body: unknown }
    >({
      query: ({ groupId, refundId, body }) => ({
        url: `/api/groups/${groupId}/refunds/${refundId}`,
        method: "PATCH",
        body,
      }),
      invalidatesTags: (_r, _e, { groupId, refundId, expenseId }) => [
        ...ledgerTags(groupId),
        tag("Refund", `${groupId}:${refundId}`),
        tag("Expense", `${groupId}:${expenseId}`),
      ],
    }),
    deleteRefund: build.mutation<
      { ok: boolean },
      { groupId: GroupId; refundId: number; expenseId: number }
    >({
      query: ({ groupId, refundId }) => ({
        url: `/api/groups/${groupId}/refunds/${refundId}`,
        method: "DELETE",
      }),
      // Not the refund's own detail tag, for the same reason as deleteExpense.
      invalidatesTags: (_r, _e, { groupId, expenseId }) => [
        ...ledgerTags(groupId),
        tag("Expense", `${groupId}:${expenseId}`),
      ],
    }),
    createSettlement: build.mutation<{ id: number }, { groupId: GroupId; body: unknown }>({
      query: ({ groupId, body }) => ({
        url: `/api/groups/${groupId}/settlements`,
        method: "POST",
        body,
      }),
      invalidatesTags: (_r, _e, { groupId }) => ledgerTags(groupId),
    }),
    updateSettlement: build.mutation<
      { ok: boolean },
      { groupId: GroupId; settlementId: number; body: unknown }
    >({
      query: ({ groupId, settlementId, body }) => ({
        url: `/api/groups/${groupId}/settlements/${settlementId}`,
        method: "PATCH",
        body,
      }),
      invalidatesTags: (_r, _e, { groupId, settlementId }) => [
        ...ledgerTags(groupId),
        tag("Settlement", `${groupId}:${settlementId}`),
      ],
    }),
    deleteSettlement: build.mutation<{ ok: boolean }, { groupId: GroupId; settlementId: number }>({
      query: ({ groupId, settlementId }) => ({
        url: `/api/groups/${groupId}/settlements/${settlementId}`,
        method: "DELETE",
      }),
      // Not the record's own detail tag, for the reason `deleteExpense` gives.
      invalidatesTags: (_r, _e, { groupId }) => ledgerTags(groupId),
    }),

    /** Brings a deleted record of any kind back, an expense together with its refunds. */
    restoreRecord: build.mutation<RestoredRecord, { groupId: GroupId; recordId: number }>({
      query: ({ groupId, recordId }) => ({
        url: `/api/groups/${groupId}/deleted-records/${recordId}/restore`,
        method: "POST",
      }),
      // A restored refund also changes its expense's page.
      invalidatesTags: (_r, _e, { groupId }) => [
        ...ledgerTags(groupId),
        tag("Expense", g(groupId)),
        tag("Settlement", g(groupId)),
        tag("Refund", g(groupId)),
      ],
    }),

    // ---- members -----------------------------------------------------------------
    addPlaceholderMember: build.mutation<unknown, { groupId: GroupId; firstName: string }>({
      query: ({ groupId, firstName }) => ({
        url: `/api/groups/${groupId}/members/placeholder`,
        method: "POST",
        body: { firstName },
      }),
      invalidatesTags: (_r, _e, { groupId }) => [tag("Members", g(groupId))],
    }),
    renameMember: build.mutation<unknown, { groupId: GroupId; userId: number; firstName: string }>({
      query: ({ groupId, userId, firstName }) => ({
        url: `/api/groups/${groupId}/members/${userId}`,
        method: "PATCH",
        body: { firstName },
      }),
      // The name is printed on every record, balance and log line it appears in.
      invalidatesTags: (_r, _e, { groupId }) => [
        tag("Members", g(groupId)),
        ...ledgerTags(groupId),
      ],
    }),
    // What claiming this placeholder would take. Not cached across opens: the dialog needs
    // the numbers as they are when it asks, and `Members` invalidation drops it anyway.
    getMergePreview: build.query<
      MergePreviewResponse,
      { groupId: GroupId; userId: number; intoUserId: number }
    >({
      query: ({ groupId, userId, intoUserId }) => ({
        url: `/api/groups/${groupId}/members/${userId}/merge?intoUserId=${intoUserId}`,
      }),
      keepUnusedDataFor: 0,
    }),
    mergeMember: build.mutation<
      { ok: true; recordCount: number; removed: number },
      {
        groupId: GroupId;
        userId: number;
        intoUserId: number;
        selfSettlements?: "delete" | "keep";
      }
    >({
      query: ({ groupId, userId, intoUserId, selfSettlements }) => ({
        url: `/api/groups/${groupId}/members/${userId}/merge`,
        method: "POST",
        body: { intoUserId, ...(selfSettlements ? { selfSettlements } : {}) },
      }),
      // Every record now names a different person; the placeholder is gone, and the log
      // gains a row. The beancount config's per-member accounts were re-keyed too.
      invalidatesTags: (_r, _e, { groupId }) => [
        tag("Members", g(groupId)),
        tag("Avatars", g(groupId)),
        tag("Expense", g(groupId)),
        tag("Settlement", g(groupId)),
        tag("Beancount", g(groupId)),
        ...ledgerTags(groupId),
      ],
    }),
    removeMember: build.mutation<unknown, { groupId: GroupId; userId: number }>({
      query: ({ groupId, userId }) => ({
        url: `/api/groups/${groupId}/members/${userId}`,
        method: "DELETE",
      }),
      // A refusal (409: the member is on records) changed nothing, so there is nothing to
      // refetch. Any other failure may have come after the delete committed (a lost
      // response), so the list is refetched then too.
      invalidatesTags: (_r, error, { groupId }) =>
        apiErrorStatus(error) === 409
          ? []
          : [tag("Members", g(groupId)), tag("Avatars", g(groupId))],
    }),

    // ---- rates -------------------------------------------------------------------
    putRate: build.mutation<
      unknown,
      {
        groupId: GroupId;
        base: string;
        quote: string;
        rate: number;
        /** What happens to the old records (issue #208), per group: see `OldRecordChoices`. */
        followers: OldRecordChoices["followers"];
        pinned: OldRecordChoices["pinned"];
      }
    >({
      query: ({ groupId, ...body }) => ({
        url: `/api/groups/${groupId}/rates`,
        method: "PUT",
        body,
      }),
      invalidatesTags: (_r, _e, { groupId }) => derivedFromRatesTags(groupId),
    }),
    deleteRate: build.mutation<
      unknown,
      {
        groupId: GroupId;
        base: string;
        quote: string;
        followers: OldRecordChoices["followers"];
        pinned: OldRecordChoices["pinned"];
      }
    >({
      query: ({ groupId, base, quote, followers, pinned }) => ({
        url: `/api/groups/${groupId}/rates?base=${base}&quote=${quote}&followers=${followers}&pinned=${pinned}`,
        method: "DELETE",
      }),
      invalidatesTags: (_r, _e, { groupId }) => derivedFromRatesTags(groupId),
    }),

    // ---- login methods ---------------------------------------------------------------
    unlinkIdentity: build.mutation<unknown, { provider: string }>({
      query: ({ provider }) => ({
        url: `/api/me/identities/${encodeURIComponent(provider)}`,
        method: "DELETE",
      }),
      // Unlinking the login the avatar came from moves it back to automatic.
      invalidatesTags: [tag("Identities", "ME"), tag("Profile", "ME"), "Avatars"],
    }),

    // ---- AI assistants (issues #147, #150) ---------------------------------------------
    // The token in the response is shown once and kept in component state; the cache holds a
    // copy of it only until `keepUnusedDataFor`, so the caller calls `.unwrap()` and `reset()`.
    // Creates no connection: it stores a code. The connection exists once the client exchanges it.
    decideOauthConsent: build.mutation<{ redirectTo: string }, OauthConsentDecision>({
      query: (body) => ({ url: "/api/oauth/consent", method: "POST", body }),
    }),
    createMcpConnection: build.mutation<CreateMcpConnectionResponse, CreateConnectionInput>({
      query: (body) => ({ url: "/api/me/mcp-connections", method: "POST", body }),
      invalidatesTags: [tag("McpConnections", "ME")],
    }),
    updateMcpConnection: build.mutation<
      { connection: McpConnectionItem },
      { id: number } & UpdateConnectionInput
    >({
      query: ({ id, ...body }) => ({
        url: `/api/me/mcp-connections/${id}`,
        method: "PATCH",
        body,
      }),
      invalidatesTags: [tag("McpConnections", "ME")],
    }),
    revokeMcpConnection: build.mutation<unknown, { id: number }>({
      query: ({ id }) => ({ url: `/api/me/mcp-connections/${id}`, method: "DELETE" }),
      invalidatesTags: [tag("McpConnections", "ME")],
    }),

    updateProfile: build.mutation<ProfileResponse, ProfileUpdate>({
      query: (body) => ({ url: "/api/me/profile", method: "PATCH", body }),
      invalidatesTags: [tag("Profile", "ME"), ...peopleTags],
    }),
    // No tags: the page reloads after a merge, since the session may now be another user's.
    mergeAccounts: build.mutation<
      { ok: true; keptUserId: number; groups: number; records: number },
      { keepUserId: number; selfSettlements: "keep" | "delete" }
    >({
      query: (body) => ({ url: "/api/me/merge", method: "POST", body }),
    }),
    cancelAccountMerge: build.mutation<unknown, void>({
      query: () => ({ url: "/api/me/merge", method: "DELETE" }),
    }),

    // ---- push notifications (issue #67) ----------------------------------------------
    getPushSubscriptions: build.query<PushSubscriptionsResponse, void>({
      query: () => ({ url: "/api/me/push-subscriptions" }),
      providesTags: [tag("PushSubscriptions", "ME")],
    }),
    savePushSubscription: build.mutation<
      unknown,
      { endpoint: string; keys: { p256dh: string; auth: string } }
    >({
      query: (body) => ({ url: "/api/me/push-subscriptions", method: "POST", body }),
      invalidatesTags: [tag("PushSubscriptions", "ME")],
    }),
    deletePushSubscription: build.mutation<unknown, { endpoint: string }>({
      query: (body) => ({ url: "/api/me/push-subscriptions", method: "DELETE", body }),
      invalidatesTags: [tag("PushSubscriptions", "ME")],
    }),
    sendTestPush: build.mutation<unknown, { endpoint: string }>({
      query: (body) => ({ url: "/api/me/push-subscriptions/test", method: "POST", body }),
    }),
    getGroupChat: build.query<GroupChatResponse, GroupId>({
      query: (groupId) => ({ url: `/api/groups/${groupId}/chat` }),
      providesTags: (_r, _e, groupId) => [tag("GroupChat", g(groupId))],
    }),
    getNotificationSettings: build.query<NotificationSettings, void>({
      query: () => ({ url: "/api/me/notification-settings" }),
      providesTags: [tag("NotificationSettings", "ME")],
    }),
    getMyGroupNotifications: build.query<MyGroupNotificationsResponse, void>({
      query: () => ({ url: "/api/me/groups/notifications" }),
      providesTags: [tag("MyGroupNotifications", "ME")],
    }),
    getGroupNotifications: build.query<GroupNotificationsResponse, GroupId>({
      query: (groupId) => ({ url: `/api/groups/${groupId}/notifications` }),
      providesTags: (_r, _e, groupId) => [tag("GroupNotifications", g(groupId))],
    }),

    // ---- creating and joining a group ------------------------------------------------
    createGroup: build.mutation<
      CreateGroupResponse,
      {
        title: string;
        settlementCurrency: string;
        timezone: string;
        /** 結算方式; 合併換算 when omitted. */
        settlementMode?: SettlementMode;
        /** People to add as members without an account. */
        memberNames?: string[];
      }
    >({
      query: (body) => ({ url: "/api/groups", method: "POST", body }),
      invalidatesTags: [tag("Me", "LIST"), tag("GroupPhotos", "LIST")],
    }),
    acceptInvite: build.mutation<
      AcceptInviteResponse,
      { code: string; placeholderUserId?: number }
    >({
      query: ({ code, placeholderUserId }) => ({
        url: `/api/invites/${encodeURIComponent(code)}/accept`,
        method: "POST",
        ...(placeholderUserId !== undefined ? { body: { placeholderUserId } } : {}),
      }),
      // A new member changes every group-scoped list that names members or splits them.
      invalidatesTags: (r) => [
        tag("Me", "LIST"),
        tag("GroupPhotos", "LIST"),
        ...(r
          ? [tag("Members", g(r.groupId)), ...ledgerTags(r.groupId), tag("Avatars", g(r.groupId))]
          : []),
      ],
    }),

    // ---- a web group's name and picture (issue #195) ----------------------------------
    renameGroup: build.mutation<GroupInfoResponse, { groupId: GroupId; title: string }>({
      query: ({ groupId, title }) => ({
        url: `/api/groups/${groupId}`,
        method: "PATCH",
        body: { title },
      }),
      invalidatesTags: (_r, error, { groupId }) =>
        error ? [] : [tag("Group", g(groupId)), tag("Me", "LIST"), tag("Activity", g(groupId))],
    }),
    uploadGroupPhoto: build.mutation<{ photoUrl: string | null }, { groupId: GroupId; file: File }>(
      {
        query: ({ groupId, file }) => {
          const body = new FormData();
          body.append("file", file);
          return { url: `/api/groups/${groupId}/photo`, method: "POST", body };
        },
        invalidatesTags: (_r, error, { groupId }) =>
          error
            ? []
            : [tag("Avatars", g(groupId)), tag("GroupPhotos", "LIST"), tag("Activity", g(groupId))],
      },
    ),

    // ---- deleting a group ----------------------------------------------------------
    deleteGroup: build.mutation<DeleteGroupResponse, { groupId: GroupId }>({
      query: ({ groupId }) => ({ url: `/api/groups/${groupId}`, method: "DELETE" }),
      invalidatesTags: (_r, _e, { groupId }) => [
        tag("DeleteRequest", g(groupId)),
        tag("Me", "LIST"),
        tag("GroupPhotos", "LIST"),
      ],
    }),
    approveDeleteRequest: build.mutation<unknown, { groupId: GroupId }>({
      query: ({ groupId }) => ({ url: `/api/groups/${groupId}/delete-request`, method: "POST" }),
      invalidatesTags: (_r, _e, { groupId }) => [
        tag("DeleteRequest", g(groupId)),
        tag("Me", "LIST"),
        tag("GroupPhotos", "LIST"),
      ],
    }),
    cancelDeleteRequest: build.mutation<unknown, { groupId: GroupId }>({
      query: ({ groupId }) => ({ url: `/api/groups/${groupId}/delete-request`, method: "DELETE" }),
      invalidatesTags: (_r, _e, { groupId }) => [tag("DeleteRequest", g(groupId))],
    }),
  }),
});

/**
 * The edits that update the screen before the server answers, or write the server's
 * answer straight into the cache instead of waiting for a refetch. They sit in a
 * second `injectEndpoints` so they can reach `baseApi.util` without the api
 * having to name its own type while it is still being defined.
 */
export const api = baseApi.injectEndpoints({
  endpoints: (build) => ({
    /** Flip a member between counted and not counted in splits. Rolled back if the server says no. */
    updateMemberStatus: build.mutation<
      unknown,
      { groupId: GroupId; userId: number; status: "active" | "inactive" }
    >({
      query: ({ groupId, userId, status }) => ({
        url: `/api/groups/${groupId}/members/${userId}`,
        method: "PATCH",
        body: { status },
      }),
      // Once saved, refetch: a members refetch already in flight (after adding, renaming
      // or a refused removal) would otherwise land after the optimistic edit and undo it
      // on screen, with nothing to correct it.
      invalidatesTags: (_r, error, { groupId }) => (error ? [] : [tag("Members", g(groupId))]),
      async onQueryStarted({ groupId, userId, status }, { dispatch, queryFulfilled }) {
        const patch = dispatch(
          baseApi.util.updateQueryData("getMembers", groupId, (draft) => {
            const member = draft.members.find((m) => m.id === userId);
            if (member) member.status = status;
          }),
        );
        try {
          await queryFulfilled;
        } catch {
          patch.undo();
        }
      },
    }),
    /**
     * Save the beancount accounts. The response is the saved config, written straight into
     * the cache so the page's "已儲存" baseline is the server's copy without a refetch.
     */
    putBeancountConfig: build.mutation<
      BeancountConfigResponse,
      { groupId: GroupId; config: BeancountConfigInput }
    >({
      query: ({ groupId, config }) => ({
        url: `/api/groups/${groupId}/beancount`,
        method: "PUT",
        body: config,
      }),
      async onQueryStarted({ groupId }, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          void dispatch(baseApi.util.upsertQueryData("getBeancountConfig", groupId, data));
        } catch {
          // the page shows the error from the mutation itself
        }
      },
    }),
    /**
     * Issue the first invite code, or replace the live one. The response is the new code,
     * written straight into the cache: the old code is dead the moment the server answers,
     * so the panel must not keep offering it while a refetch runs (or after one fails).
     */
    resetInvite: build.mutation<InviteResponse, { groupId: GroupId }>({
      query: ({ groupId }) => ({ url: `/api/groups/${groupId}/invite`, method: "POST" }),
      // The feed gains an 重設了邀請碼 row; Invite still refetches for any reader keyed
      // on the other spelling of the group id (a number where this one is a string).
      invalidatesTags: (_r, _e, { groupId }) => [
        tag("Invite", g(groupId)),
        tag("Activity", g(groupId)),
      ],
      async onQueryStarted({ groupId }, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          void dispatch(baseApi.util.upsertQueryData("getInvite", groupId, data));
        } catch {
          // the panel shows the error from the mutation itself; the old code is still live
        }
      },
    }),
    /**
     * Detach the group from its Telegram chat. Push is held back for groups with a chat (the chat
     * already says what changed), so the notifications read is stale too, and the feed gains a row.
     */
    unlinkChat: build.mutation<{ ok: true }, { groupId: GroupId }>({
      query: ({ groupId }) => ({ url: `/api/groups/${groupId}/chat`, method: "DELETE" }),
      invalidatesTags: (_r, _e, { groupId }) => [
        tag("GroupChat", g(groupId)),
        tag("GroupNotifications", g(groupId)),
        tag("MyGroupNotifications", "ME"),
        tag("Activity", g(groupId)),
        // Now a web group: the 群組設定 card becomes editable and the chat's photo no longer
        // applies (the avatars read is slow-refetched, so it would otherwise linger).
        tag("Group", g(groupId)),
        tag("Avatars", g(groupId)),
        tag("GroupPhotos", "LIST"),
      ],
    }),
    /** Put 記帳通知發送位置 back to the chat's General; the feed gains a row. */
    resetNoticeThread: build.mutation<{ ok: true }, { groupId: GroupId }>({
      query: ({ groupId }) => ({ url: `/api/groups/${groupId}/chat/topic`, method: "DELETE" }),
      invalidatesTags: (_r, _e, { groupId }) => [
        tag("GroupChat", g(groupId)),
        tag("Activity", g(groupId)),
      ],
    }),
    /** Post the beancount file to the caller's private chat with the bot; moves the watermark. */
    sendBeancountExport: build.mutation<
      { ok: true; included: number; corrected: number },
      { groupId: GroupId; params: Record<string, string> }
    >({
      query: ({ groupId, params }) => ({
        url: `/api/groups/${groupId}/beancount/export/send`,
        method: "POST",
        body: params,
      }),
      invalidatesTags: (_r, _e, { groupId }) => [tag("BeancountExport", g(groupId))],
    }),
    /**
     * Mute or unmute push for one group, from its settings or from 個人設定 → 通知. The switch
     * flips at once, in both reads of it, and rolls back on failure.
     */
    updateGroupNotifications: build.mutation<
      { muted: boolean },
      { groupId: GroupId; muted: boolean }
    >({
      query: ({ groupId, muted }) => ({
        url: `/api/groups/${groupId}/notifications`,
        method: "PATCH",
        body: { muted },
      }),
      async onQueryStarted({ groupId, muted }, { dispatch, queryFulfilled }) {
        const patches = [
          dispatch(
            baseApi.util.updateQueryData("getGroupNotifications", groupId, (draft) => {
              draft.muted = muted;
            }),
          ),
          dispatch(
            baseApi.util.updateQueryData("getMyGroupNotifications", undefined, (draft) => {
              const row = draft.groups.find((x) => String(x.id) === String(groupId));
              if (row) row.muted = muted;
            }),
          ),
        ];
        try {
          await queryFulfilled;
        } catch {
          patches.forEach((patch) => patch.undo());
        }
      },
    }),
    /** 全部關閉 / 全部開啟: the same choice for every group the caller is in. */
    updateAllGroupNotifications: build.mutation<MyGroupNotificationsResponse, { muted: boolean }>({
      query: (body) => ({ url: "/api/me/groups/notifications", method: "PATCH", body }),
      async onQueryStarted({ muted }, { dispatch, queryFulfilled }) {
        const patch = dispatch(
          baseApi.util.updateQueryData("getMyGroupNotifications", undefined, (draft) => {
            draft.groups.forEach((row) => {
              row.muted = muted;
            });
          }),
        );
        try {
          await queryFulfilled;
        } catch {
          patch.undo();
        }
      },
      // A group's own settings page may hold its switch from before.
      invalidatesTags: ["GroupNotifications"],
    }),
    /**
     * Change 通知類型 and / or 預設設定. A switch flips at once and rolls back on failure. The
     * default decides, for a group that has no choice of the caller's yet, whether it pushes, and
     * `applyToExisting` writes that choice to the groups that already have a Telegram chat, so
     * the group lists refetch.
     */
    updateNotificationSettings: build.mutation<
      NotificationSettings,
      {
        types?: Partial<NotificationSettings["types"]>;
        telegramDefault?: boolean;
        applyToExisting?: boolean;
      }
    >({
      query: (body) => ({ url: "/api/me/notification-settings", method: "PATCH", body }),
      async onQueryStarted({ types, telegramDefault }, { dispatch, queryFulfilled }) {
        const patch = dispatch(
          baseApi.util.updateQueryData("getNotificationSettings", undefined, (draft) => {
            Object.assign(draft.types, types);
            if (telegramDefault !== undefined) draft.telegramDefault = telegramDefault;
          }),
        );
        try {
          await queryFulfilled;
        } catch {
          patch.undo();
        }
      },
      invalidatesTags: (_r, _e, { telegramDefault }) =>
        telegramDefault === undefined
          ? []
          : [tag("MyGroupNotifications", "ME"), "GroupNotifications"],
    }),
    /**
     * The 貨幣與匯率 page's one 儲存 (issue #195): settlement currency, time zone and 結算方式
     * (issue #201) in one PATCH, whichever changed, with `rates` (only with 保留各幣別) saved
     * in the same transaction. A new settlement currency or mode re-converts everything and may
     * delete or add group rates, so the derived tags refresh. No optimistic edit: the page
     * keeps its own unsaved copy until this answers.
     */
    updateGroupSettings: build.mutation<
      SettingsResponse,
      {
        groupId: GroupId;
        settlementCurrency?: string;
        timezone?: string;
        settlementMode?: SettlementMode;
        rates?: Array<{ base: string; rate: number }>;
        /** With a switch back to 合併換算: what each currency's old records use (issue #208). */
        oldRecords?: OldRecordsArg;
      }
    >({
      query: ({ groupId, ...body }) => ({
        url: `/api/groups/${groupId}/settings`,
        method: "PATCH",
        body,
      }),
      invalidatesTags: (_r, _e, { groupId }) => [
        tag("Settings", g(groupId)),
        // `/api/me/groups` carries the 結算貨幣 and 結算方式 the record forms read.
        tag("Me", "LIST"),
        ...derivedFromRatesTags(groupId),
      ],
    }),
    /**
     * Change the group's time zone. It moves no record (a record's date is a plain day); it
     * decides which day "now" is, so stats ranges and the activity feed refresh, and the
     * settings entry shows the new value at once.
     */
    updateGroupTimezone: build.mutation<SettingsResponse, { groupId: GroupId; timezone: string }>({
      query: ({ groupId, timezone }) => ({
        url: `/api/groups/${groupId}/settings`,
        method: "PATCH",
        body: { timezone },
      }),
      async onQueryStarted({ groupId, timezone }, { dispatch, queryFulfilled }) {
        const patch = dispatch(
          baseApi.util.updateQueryData("getSettings", groupId, (draft) => {
            draft.timezone = timezone;
          }),
        );
        try {
          await queryFulfilled;
        } catch {
          patch.undo();
        }
      },
      invalidatesTags: (_r, _e, { groupId }) => [
        tag("Settings", g(groupId)),
        ...ledgerTags(groupId),
      ],
    }),
  }),
});

export const {
  useGetMeQuery,
  useGetSettlementPreviewQuery,
  useUpdateGroupTimezoneMutation,
  useUpdateGroupSettingsMutation,
  useRenameGroupMutation,
  useUploadGroupPhotoMutation,
  useGetGroupPhotosQuery,
  useGetMyBalancesQuery,
  useGetInviteQuery,
  useGetInvitePreviewQuery,
  useGetProfileQuery,
  useUpdateProfileMutation,
  useGetMcpConnectionsQuery,
  useGetMcpCallsInfiniteQuery,
  useGetOauthConsentQuery,
  useDecideOauthConsentMutation,
  useCreateMcpConnectionMutation,
  useUpdateMcpConnectionMutation,
  useRevokeMcpConnectionMutation,
  useGetIdentitiesQuery,
  useUnlinkIdentityMutation,
  useGetAccountMergePreviewQuery,
  useMergeAccountsMutation,
  useCancelAccountMergeMutation,
  useSavePushSubscriptionMutation,
  useDeletePushSubscriptionMutation,
  useSendTestPushMutation,
  useGetGroupChatQuery,
  useGetGroupNotificationsQuery,
  useUpdateGroupNotificationsMutation,
  useGetNotificationSettingsQuery,
  useGetMyGroupNotificationsQuery,
  useUpdateAllGroupNotificationsMutation,
  useUpdateNotificationSettingsMutation,
  useGetMembersQuery,
  useGetGroupInfoQuery,
  useGetSettingsQuery,
  useGetExpenseFacetsQuery,
  useGetExpensesInfiniteQuery,
  useGetBalanceQuery,
  useGetExpenseQuery,
  useGetSettlementQuery,
  useGetRefundQuery,
  useGetRefundParentQuery,
  useCreateRefundMutation,
  useUpdateRefundMutation,
  useDeleteRefundMutation,
  useGetStatsQuery,
  useGetRatesQuery,
  useGetEffectiveRateQuery,
  useLazyGetEffectiveRateQuery,
  useGetBeancountConfigQuery,
  useGetBeancountExportSummaryQuery,
  useGetDeleteRequestQuery,
  useGetActivityInfiniteQuery,
  useGetArchivesQuery,
  useGetArchiveQuery,
  useGetArchiveCandidatesQuery,
  useCreateArchiveMutation,
  useRenameArchiveMutation,
  useMergeArchiveMutation,
  useCreateExpenseMutation,
  useUpdateExpenseMutation,
  useDeleteExpenseMutation,
  useCreateSettlementMutation,
  useUpdateSettlementMutation,
  useDeleteSettlementMutation,
  useRestoreRecordMutation,
  useAddPlaceholderMemberMutation,
  useRenameMemberMutation,
  useGetMergePreviewQuery,
  useMergeMemberMutation,
  useRemoveMemberMutation,
  useUpdateMemberStatusMutation,
  usePutRateMutation,
  useDeleteRateMutation,
  usePutBeancountConfigMutation,
  useSendBeancountExportMutation,
  useCreateGroupMutation,
  useResetInviteMutation,
  useUnlinkChatMutation,
  useResetNoticeThreadMutation,
  useAcceptInviteMutation,
  useDeleteGroupMutation,
  useApproveDeleteRequestMutation,
  useCancelDeleteRequestMutation,
} = api;

// Avatars and this device's push subscriptions barely change, and every edit that changes them
// here (members, profile, sign-in methods, subscribing) already invalidates their tags, so they
// need not be asked for again on every page change.
export const useGetAvatarsQuery = withSlowRefetch(api.useGetAvatarsQuery);
export const useGetPushSubscriptionsQuery = withSlowRefetch(api.useGetPushSubscriptionsQuery);
