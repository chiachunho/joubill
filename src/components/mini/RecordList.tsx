"use client";

import { skipToken } from "@reduxjs/toolkit/query";
import { ArrowRight, HandCoins, NotebookPen, User } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useMemo, useState, useSyncExternalStore } from "react";

import { Avatar, AvatarOverflow } from "@/components/mini/Avatar";
import {
  ExpenseFilterButton,
  ExpenseFilterChips,
  ExpenseFilterDialog,
  ExpenseFilterSummary,
} from "@/components/mini/ExpenseFilter";
import { LoadMoreFooter } from "@/components/mini/LoadMoreFooter";
import { Panel } from "@/components/mini/Panel";
import { RefundIcon } from "@/components/mini/RefundIcon";
import { SegmentedControl } from "@/components/mini/SegmentedControl";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  EMPTY_FILTER,
  type ExpenseFilter,
  expenseFilterKey,
  filterQueryString,
  isFilterActive,
  parseStoredFilter,
} from "@/lib/expense-filter";
import {
  EXPENSE_ONLY_MINE_KEY,
  EXPENSE_VIEW_MODE_KEY,
  expenseUserBalance,
  type ExpenseViewMode,
  isRefund,
  isSettlement,
  settlementParties,
} from "@/lib/expense-view";
import { labelUser } from "@/lib/label";
import { formatMoney } from "@/lib/money";
import { recordSections } from "@/lib/record-sections";
import { useAutoLoadMore } from "@/lib/use-auto-load-more";
import { useLocalPref, useSessionPref } from "@/lib/use-local-pref";
import { cn } from "@/lib/utils";
import { useGetExpensesInfiniteQuery } from "@/store/api";

/**
 * A ledger's record list (the group page's 紀錄, and one archive's, issue #210): the
 * 總額／淨額 switch, 只看我的, the filter panel, and the rows, paged. The page calls
 * `useRecordList` itself, so it can wait for the first page before drawing its skeleton away,
 * and hands the result to `RecordListSection`.
 */
export function useRecordList({ groupId, archiveId }: { groupId: string; archiveId?: number }) {
  // Expense-list view preferences, persisted in localStorage. The defaults render until the
  // browser's value is read, so the server and the first client render agree.
  const [storedViewMode, setViewMode] = useLocalPref(EXPENSE_VIEW_MODE_KEY);
  const [storedOnlyMine, setStoredOnlyMine] = useLocalPref(EXPENSE_ONLY_MINE_KEY);
  const viewMode: ExpenseViewMode = storedViewMode === "balance" ? "balance" : "total";
  const onlyMine = storedOnlyMine === "1";
  function toggleOnlyMine() {
    setStoredOnlyMine(onlyMine ? "0" : "1");
  }

  // The panel's filter is kept per group (and per archive) for this session
  // (sessionStorage), so it survives opening a record and coming back however one comes
  // back, and is gone the next time the app is opened; 只看我的 is a standing per-device
  // setting. Both are applied by the server, since the list is paged.
  const [storedFilter, setStoredFilter] = useSessionPref(expenseFilterKey(groupId, archiveId));
  const filter = useMemo(() => parseStoredFilter(storedFilter), [storedFilter]);
  const filtered = isFilterActive(filter);
  const [filterOpen, setFilterOpen] = useState(false);
  function setFilter(next: ExpenseFilter) {
    setStoredFilter(filterQueryString({ filter: next, involvesMe: false }));
  }

  const hydrated = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );

  // Paged by cursor; the pages are stitched back into one list below.
  const {
    data: expensesResult,
    currentData: currentExpenses,
    error: expensesError,
    refetch: refetchExpenses,
    hasNextPage: hasMoreExpenses,
    fetchNextPage: fetchMoreExpenses,
    isFetching: expensesFetching,
  } = useGetExpensesInfiniteQuery(
    // The stored filter and 只看我的 read as unset in the hydration render; asking before
    // they are read would fetch (and briefly show) the unfiltered list first.
    hydrated
      ? {
          groupId,
          filter: filterQueryString({ filter, involvesMe: onlyMine }),
          ...(archiveId ? { archive: archiveId } : {}),
        }
      : skipToken,
  );
  const expensePages = expensesResult?.pages;
  const { sentinelRef, loadMore, needsButton } = useAutoLoadMore({
    hasMore: hasMoreExpenses,
    loading: expensesFetching,
    error: expensesError,
    loadedPages: expensePages?.length ?? 0,
    onLoadMore: () => void fetchMoreExpenses(),
  });

  return {
    groupId,
    archiveId,
    viewMode,
    setViewMode,
    onlyMine,
    toggleOnlyMine,
    filter,
    setFilter,
    filtered,
    filterOpen,
    setFilterOpen,
    expensesResult,
    currentExpenses,
    expensePages,
    expensesError,
    refetchExpenses,
    hasMoreExpenses,
    expensesFetching,
    sentinelRef,
    loadMore,
    needsButton,
  };
}

export type RecordList = ReturnType<typeof useRecordList>;

export function RecordListSection({
  list,
  basePath,
  selfUserId,
  getPhoto,
  actions,
  emptyText,
  emptyExtra,
}: {
  list: RecordList;
  basePath: string;
  selfUserId: number | undefined;
  getPhoto: (userId: number) => string | null;
  /** On the right of the 紀錄 (N) label: ＋ 還款 / ＋ 支出 on the current ledger. */
  actions?: ReactNode;
  /** The empty list's line when nothing narrows it. */
  emptyText: string;
  /** Under the list when the ledger itself is empty, such as the way to 已封存的帳. */
  emptyExtra?: ReactNode;
}) {
  const {
    groupId,
    archiveId,
    viewMode,
    setViewMode,
    onlyMine,
    toggleOnlyMine,
    filter,
    setFilter,
    filtered,
    filterOpen,
    setFilterOpen,
    expensesResult,
    currentExpenses,
    expensePages,
    expensesError,
    refetchExpenses,
    hasMoreExpenses,
    expensesFetching,
    sentinelRef,
    loadMore,
    needsButton,
  } = list;
  if (!expensePages) return null;

  // Filtered by the server (filter and 只看我的), then grouped by YYYY/MM.
  const visibleExpenses = expensePages.flatMap((p) => p.expenses);
  const listSummary = expensePages[0]?.summary;
  // After the filter changes, the previous filter's list stays up until the new one is in;
  // dimmed, so it isn't read as what the new chips matched.
  const listStale = expensesResult !== undefined && currentExpenses === undefined;
  const sections = recordSections(visibleExpenses);
  // `total` counts the whole ledger, whatever 只看我的 and the filter leave.
  const ledgerEmpty = (expensePages[0]?.total ?? visibleExpenses.length) === 0;

  return (
    <>
      <section className="px-4">
        <div className="mb-2.5 flex items-center justify-between">
          {/* The group's whole count; what a filter leaves is on the line under the controls. */}
          <p className="sect">紀錄 ({expensePages[0]?.total ?? visibleExpenses.length})</p>
          {actions}
        </div>

        {/* View controls: total/balance segmented toggle, 只看我的 and 篩選 */}
        <div className="mb-3 flex items-center justify-between gap-2">
          <SegmentedControl
            size="sm"
            label="金額顯示"
            value={viewMode}
            options={[
              { value: "total", label: "總額" },
              { value: "balance", label: "淨額" },
            ]}
            onChange={setViewMode}
          />
          <div className="flex-1" />
          {selfUserId !== undefined && (
            <button
              aria-pressed={onlyMine}
              onClick={toggleOnlyMine}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                onlyMine
                  ? "bg-primary/10 text-primary"
                  : "text-muted-foreground hover:bg-secondary hover:text-foreground"
              }`}
            >
              <User className="size-3" />
              只看我的
            </button>
          )}
          <ExpenseFilterButton filter={filter} onClick={() => setFilterOpen(true)} />
        </div>

        <ExpenseFilterChips
          groupId={groupId}
          filter={filter}
          selfUserId={selfUserId}
          onChange={setFilter}
        />
        {filtered && (
          <ExpenseFilterSummary
            summary={listStale ? undefined : listSummary}
            viewMode={viewMode}
            onClear={() => setFilter(EMPTY_FILTER)}
          />
        )}

        <div
          aria-busy={listStale || undefined}
          className={cn("transition-opacity", listStale && "opacity-60")}
        >
          {visibleExpenses.length === 0 ? (
            <div className="rounded-2xl bg-secondary/50 px-4 py-8 text-center">
              <p className="text-sm text-muted-foreground">
                {filtered ? "沒有符合這些條件的紀錄" : onlyMine ? "沒有和你有關的紀錄" : emptyText}
              </p>
              {filtered && (
                <button
                  type="button"
                  onClick={() => setFilter(EMPTY_FILTER)}
                  className="mt-2 rounded-lg px-2.5 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/10"
                >
                  清除篩選
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {sections.map((section) => (
                <div key={section.key}>
                  <p className="mb-2 text-xs font-medium text-muted-foreground">{section.label}</p>
                  <Panel>
                    {section.records.map((e) => {
                      // A day section's heading already says the day.
                      const dayLine = !section.byDay && (
                        <p className="text-xs text-muted-foreground">
                          {Number(e.spentAt.slice(8, 10))} 日
                        </p>
                      );
                      const rowClass =
                        "flex items-center gap-3 px-4 py-3 transition-colors hover:bg-accent/30 active:bg-accent/50";

                      // A refund renders with the person it was paid out to and links to
                      // the refund form (issue #178).
                      if (isRefund(e)) {
                        const to = e.splits[0];
                        const rbal = expenseUserBalance(e, selfUserId);
                        const toLabel = to
                          ? labelUser({ ...to, userId: to.debtorId }, selfUserId)
                          : "?";
                        return (
                          <Link
                            key={e.id}
                            href={`${basePath}/groups/${groupId}/refunds/${e.id}`}
                            className={rowClass}
                          >
                            <Avatar
                              src={getPhoto(to?.debtorId ?? 0)}
                              name={to ? labelUser({ ...to, userId: to.debtorId }) : "?"}
                              userId={to?.debtorId ?? 0}
                              size="sm"
                            />
                            <div className="min-w-0 flex-1">
                              <p className="flex items-center gap-1 text-sm font-medium">
                                <span className="truncate">{e.description || "退稅"}</span>
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <span className="inline-flex shrink-0 items-center rounded-lg bg-muted p-1 text-muted-foreground">
                                      <RefundIcon className="size-3" aria-label="退稅" role="img" />
                                    </span>
                                  </TooltipTrigger>
                                  <TooltipContent>退稅</TooltipContent>
                                </Tooltip>
                                {e.hasNote && <NoteMark />}
                              </p>
                              <p className="truncate text-xs text-muted-foreground">
                                {viewMode === "balance" && rbal.paid > 0
                                  ? `你分回 ${formatMoney(rbal.paid, e.currency)}`
                                  : `${toLabel} 收到`}
                              </p>
                            </div>
                            <div className="shrink-0 text-right">
                              {viewMode === "balance" ? (
                                <p
                                  className={`text-sm font-semibold num ${
                                    rbal.net > 0
                                      ? "text-emerald-500"
                                      : rbal.net < 0
                                        ? "text-rose-500"
                                        : "text-muted-foreground"
                                  }`}
                                >
                                  {formatMoney(rbal.net, e.currency, { signed: true })}
                                </p>
                              ) : (
                                <p className="text-sm font-semibold num">
                                  {formatMoney(e.amount, e.currency)}
                                </p>
                              )}
                              {dayLine}
                            </div>
                          </Link>
                        );
                      }

                      // Repayments render as a from → to row and link to the
                      // settlement form instead of the expense form.
                      if (isSettlement(e)) {
                        const { from, to } = settlementParties(e);
                        const sbal = expenseUserBalance(e, selfUserId);
                        return (
                          <Link
                            key={e.id}
                            href={`${basePath}/groups/${groupId}/settlements/${e.id}`}
                            className={rowClass}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-1.5">
                              <Avatar
                                src={getPhoto(from?.userId ?? 0)}
                                name={labelUser(from)}
                                userId={from?.userId ?? 0}
                                size="sm"
                              />
                              <span className="max-w-[60px] truncate text-sm">
                                {labelUser(from, selfUserId)}
                              </span>
                              <ArrowRight className="size-3 shrink-0 text-muted-foreground/50" />
                              <Avatar
                                src={getPhoto(to?.userId ?? 0)}
                                name={labelUser(to)}
                                userId={to?.userId ?? 0}
                                size="sm"
                              />
                              <span className="max-w-[60px] truncate text-sm">
                                {labelUser(to, selfUserId)}
                              </span>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <span className="inline-flex shrink-0 items-center rounded-lg bg-muted p-1 text-muted-foreground">
                                    <HandCoins className="size-3" />
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent>還款</TooltipContent>
                              </Tooltip>
                              {e.hasNote && <NoteMark />}
                            </div>
                            <div className="shrink-0 text-right">
                              {viewMode === "balance" ? (
                                <p
                                  className={`text-sm font-semibold num ${
                                    sbal.net > 0
                                      ? "text-emerald-500"
                                      : sbal.net < 0
                                        ? "text-rose-500"
                                        : "text-muted-foreground"
                                  }`}
                                >
                                  {formatMoney(sbal.net, e.currency, { signed: true })}
                                </p>
                              ) : (
                                <p className="text-sm font-semibold num">
                                  {formatMoney(e.amount, e.currency)}
                                </p>
                              )}
                              {dayLine}
                            </div>
                          </Link>
                        );
                      }

                      const payerLabel =
                        e.payers.length === 0
                          ? "?"
                          : e.payers.length === 1
                            ? labelUser(e.payers[0], selfUserId)
                            : e.payers.length === 2
                              ? `${labelUser(e.payers[0], selfUserId)}、${labelUser(e.payers[1], selfUserId)}`
                              : `${labelUser(e.payers[0], selfUserId)} +${e.payers.length - 1}`;
                      const bal = expenseUserBalance(e, selfUserId);
                      // Balance view: spell out 你付 (what you fronted) and 你分 (your share)
                      // so the net on the right reads as 付 − 分. Avatars already show who paid.
                      const payerLine =
                        viewMode !== "balance"
                          ? `${payerLabel} 付`
                          : bal.paid > 0 && bal.owed > 0
                            ? `你付 ${formatMoney(bal.paid, e.currency)} · 你分 ${formatMoney(bal.owed, e.currency)}`
                            : bal.paid > 0
                              ? `你付 ${formatMoney(bal.paid, e.currency)}`
                              : bal.owed > 0
                                ? `你分 ${formatMoney(bal.owed, e.currency)}`
                                : `${payerLabel} 付`;
                      return (
                        <Link
                          key={e.id}
                          href={`${basePath}/groups/${groupId}/expenses/${e.id}/edit`}
                          // Every row in view would otherwise prefetch its edit page: about six requests
                          // per visit to this page, for pages hardly any of them will open.
                          prefetch={false}
                          className={rowClass}
                        >
                          {/* Stacked avatars for multiple payers */}
                          <div className="relative flex shrink-0">
                            {e.payers.slice(0, 2).map((p, idx) => (
                              <div key={p.userId} className={idx > 0 ? "-ml-2" : ""}>
                                <Avatar
                                  src={getPhoto(p.userId)}
                                  name={labelUser(p)}
                                  userId={p.userId}
                                  size="sm"
                                />
                              </div>
                            ))}
                            {e.payers.length > 2 && (
                              <div className="-ml-2">
                                <AvatarOverflow count={e.payers.length - 2} size="sm" />
                              </div>
                            )}
                            {e.payers.length === 0 && (
                              <Avatar src={null} name="?" userId={0} size="sm" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            {e.description ? (
                              <>
                                <p className="flex items-center gap-1 text-sm font-medium">
                                  <span className="truncate">{e.description}</span>
                                  {e.hasNote && <NoteMark />}
                                </p>
                                <p className="truncate text-xs text-muted-foreground">
                                  {payerLine}
                                </p>
                              </>
                            ) : (
                              <p className="flex items-center gap-1 text-sm font-medium">
                                <span className="truncate">{payerLine}</span>
                                {e.hasNote && <NoteMark />}
                              </p>
                            )}
                          </div>
                          <div className="shrink-0 text-right">
                            {viewMode === "balance" ? (
                              <p
                                className={`text-sm font-semibold num ${
                                  bal.net > 0
                                    ? "text-emerald-500"
                                    : bal.net < 0
                                      ? "text-rose-500"
                                      : "text-muted-foreground"
                                }`}
                              >
                                {formatMoney(bal.net, e.currency, { signed: true })}
                              </p>
                            ) : (
                              <p className="text-sm font-semibold num">
                                {formatMoney(e.amount, e.currency)}
                              </p>
                            )}
                            {dayLine}
                          </div>
                        </Link>
                      );
                    })}
                  </Panel>
                </div>
              ))}
            </div>
          )}
        </div>
        {/* By the ledger's own count, so 只看我的 or a filter doesn't hide the way out of an empty ledger. */}
        {ledgerEmpty && emptyExtra}

        {/* Also on a failed refresh of a fully loaded list, so the stale rows come with a retry. */}
        {(hasMoreExpenses || expensesError) && (
          <LoadMoreFooter
            sentinelRef={sentinelRef}
            needsButton={needsButton || !!expensesError}
            loading={expensesFetching}
            onClick={() => (hasMoreExpenses ? loadMore() : void refetchExpenses())}
            className="mt-4"
          />
        )}
      </section>

      <ExpenseFilterDialog
        open={filterOpen}
        onOpenChange={setFilterOpen}
        groupId={groupId}
        archiveId={archiveId}
        filter={filter}
        onlyMine={onlyMine}
        selfUserId={selfUserId}
        photoOf={getPhoto}
        onApply={setFilter}
      />
    </>
  );
}

const noSubscription = () => () => {};

/** Marks a list row whose record has a 備註; the note itself is read on the record's page. */
function NoteMark() {
  return (
    <NotebookPen className="size-3 shrink-0 text-muted-foreground" aria-label="有備註" role="img" />
  );
}
