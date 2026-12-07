"use client";

import { Archive, ArrowRight, BarChart3, Check, Loader2, Plus, Settings } from "lucide-react";
import Link from "next/link";
import { startTransition, use, useMemo, useOptimistic, useState } from "react";

import { ArchivePrompt } from "@/components/mini/ArchivePrompt";
import { Avatar } from "@/components/mini/Avatar";
import { BalanceStanding } from "@/components/mini/BalanceStanding";
import { ConfirmDialog } from "@/components/mini/ConfirmDialog";
import { DeleteRequestBanner } from "@/components/mini/DeleteRequestBanner";
import { ErrorNote } from "@/components/mini/ErrorNote";
import { LoadError } from "@/components/mini/LoadError";
import { Panel } from "@/components/mini/Panel";
import { RecordListSection, useRecordList } from "@/components/mini/RecordList";
import { GroupPageSkeleton } from "@/components/mini/skeletons";
import { SoloGroupCard } from "@/components/mini/SoloGroupCard";
import { TimezonePrompt } from "@/components/mini/TimezonePrompt";
import type { Platform } from "@/components/pages/platform";
import { describeError } from "@/lib/api-error";
import { labelUser } from "@/lib/label";
import { formatMoney } from "@/lib/money";
import { minimizeTransfers } from "@/lib/settlement-core";
import { byCurrencyLine } from "@/lib/settlement-mode";
import {
  useCreateSettlementMutation,
  useGetArchivesQuery,
  useGetAvatarsQuery,
  useGetBalanceQuery,
  useGetMembersQuery,
  useGetMeQuery,
} from "@/store/api";

type Profile = {
  userId: number;
  displayName: string | null;
  firstName: string | null;
  lastName: string | null;
  username: string | null;
};

type Transfer = {
  fromUserId: number;
  toUserId: number;
  amount: number;
  from: Profile | null;
  to: Profile | null;
};

export function GroupDetailPage({
  params,
  platform,
}: {
  params: Promise<{ id: string }>;
  platform: Platform;
}) {
  const { id } = use(params);

  const { data: me } = useGetMeQuery();
  const selfUserId = me?.userId;
  const groupTitle = me?.groups.find((g) => g.id === Number(id))?.title ?? "";

  const selfPhotoUrl = platform.useSelfPhoto();

  const list = useRecordList({ groupId: id });
  const { expensePages, expensesError } = list;

  const { data: balance, error: balanceError, refetch: refetchBalance } = useGetBalanceQuery(id);

  // Balances only list people whose net is non-zero, so a group with several members and
  // no balances is rare but possible; a lone member always has none. Only then is the
  // roster worth a request. A failed read just means no card. Always re-read on mount: the
  // card is a claim that nobody else is here, and a cached roster from a few seconds ago
  // may predate someone joining.
  const { data: members, isFetching: membersFetching } = useGetMembersQuery(id, {
    skip: !balance || balance.balances.length > 0,
    refetchOnMountOrArgChange: true,
  });

  const { data: avatars, error: avatarsError } = useGetAvatarsQuery(id);
  if (avatarsError) console.error("[avatars]", avatarsError);

  const [createSettlement] = useCreateSettlementMutation();

  const computedTransfers = useMemo<Transfer[]>(() => {
    if (!balance) return [];
    const profileMap = new Map(balance.balances.map((b) => [b.userId, b]));
    return minimizeTransfers(balance.balances).map((t) => ({
      ...t,
      from: profileMap.get(t.fromUserId) ?? null,
      to: profileMap.get(t.toUserId) ?? null,
    }));
  }, [balance]);

  const [optimisticTransfers, dropOptimisticTransfer] = useOptimistic(
    computedTransfers,
    (state: Transfer[], removedIdx: number) => state.filter((_, i) => i !== removedIdx),
  );

  const [pendingIdx, setPendingIdx] = useState<number | null>(null);
  const [settleConfirm, setSettleConfirm] = useState<{ transfer: Transfer; idx: number } | null>(
    null,
  );
  const [settleError, setSettleError] = useState<string | null>(null);

  function getPhoto(userId: number): string | null {
    const apiPhoto = avatars?.userPhotos[userId] ?? null;
    if (apiPhoto) return apiPhoto;
    // Fall back to TG SDK photo only for the current user when bot API has none
    if (selfUserId !== undefined && userId === selfUserId) return selfPhotoUrl;
    return null;
  }

  function markSettled(transfer: Transfer, idx: number) {
    if (!balance || pendingIdx !== null) return;
    setSettleConfirm({ transfer, idx });
  }

  async function doSettle() {
    if (!settleConfirm || !balance) return;
    const { transfer, idx } = settleConfirm;
    setSettleConfirm(null);
    setSettleError(null);
    setPendingIdx(idx);
    startTransition(() => dropOptimisticTransfer(idx));
    try {
      await createSettlement({
        groupId: id,
        body: {
          fromUserId: transfer.fromUserId,
          toUserId: transfer.toUserId,
          amount: transfer.amount,
          currency: balance.currency,
        },
      }).unwrap();
    } catch {
      setSettleError("沒有記成功，請再試一次。");
    }
    // A saved settlement already invalidated both; this holds the spinner until the new
    // numbers are in, and after a failure puts back the transfer that was optimistically dropped.
    await Promise.all([refetchBalance(), list.refetchExpenses()]);
    setPendingIdx(null);
  }

  // A failed later page keeps the loaded list and surfaces as the footer's retry button.
  const error = (!expensePages ? expensesError : undefined) ?? balanceError;
  if (error) {
    return <LoadError detail={describeError(error)} />;
  }

  // Wait for `me` too: balance view and the "only mine" filter depend on selfUserId.
  if (!expensePages || !balance || !me) {
    return <GroupPageSkeleton />;
  }

  const allSettled = balance.balances.length === 0;
  // 保留各幣別 (issue #201): each balance lists what it is made of, per original currency.
  const showByCurrency = balance.settlementMode === "per_currency";
  // "All settled" says nothing for a group of one, and the card takes its place.
  const onlyMember =
    allSettled &&
    selfUserId !== undefined &&
    !membersFetching &&
    !!members &&
    // Inactive members are still members (they can be switched back on in 群組設定), so
    // a group whose only others are inactive is not "alone".
    members.members.every((m) => m.id === selfUserId);
  const hasOtherMembers =
    !allSettled ||
    (!membersFetching && !!members && members.members.some((m) => m.id !== selfUserId));
  // Until the roster is current we can't tell the two apart; show neither rather than flash
  // the banner and swap it for the card.
  const showSettled = allSettled && !onlyMember && !membersFetching;

  return (
    <div className="space-y-6 py-4">
      {/* Group header — photo + title centered, platform's leading control left, settings icon right */}
      <div className="relative flex items-center justify-center px-4">
        <platform.HeaderLeading />
        <div className="flex min-w-0 items-center gap-2.5">
          {/* The same picture, or initials, as the group's row in the group list. */}
          <Avatar src={avatars?.groupPhoto} name={groupTitle} userId={Number(id)} size="sm" />
          <h1 className="truncate text-sm font-semibold">{groupTitle}</h1>
        </div>
        <Link
          href={`${platform.basePath}/groups/${id}/settings`}
          className="absolute right-4 rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          <Settings className="size-4" />
        </Link>
      </div>

      <DeleteRequestBanner groupId={id} selfUserId={selfUserId} redirectPath={platform.basePath} />

      <TimezonePrompt groupId={id} />

      {/* Nobody else can record anything in a group of one, so it asks nothing there. */}
      {hasOtherMembers && <platform.GroupPrompt />}

      {onlyMember && (
        <SoloGroupCard groupId={id} basePath={platform.basePath} inviteHint={platform.inviteHint} />
      )}

      {showSettled && (
        <div className="mx-4 rounded-2xl bg-primary/10 px-4 py-3 text-center">
          <p className="text-sm font-medium text-primary">所有帳款已結清</p>
          <div className="mt-2 flex justify-center gap-4">
            <Link
              href={`${platform.basePath}/groups/${id}/stats`}
              className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              <BarChart3 className="size-3" />
              統計
            </Link>
          </div>
        </div>
      )}

      {showSettled && (expensePages[0]?.total ?? 0) > 0 && (
        <ArchivePrompt
          groupId={id}
          recordCount={expensePages[0]?.total ?? 0}
          basePath={platform.basePath}
        />
      )}

      {!allSettled && (
        <section className="px-4" aria-labelledby="balance-heading">
          <div className="mb-2.5 flex items-center justify-between">
            <p id="balance-heading" className="sect">
              餘額
            </p>
            <Link
              href={`${platform.basePath}/groups/${id}/stats`}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              <BarChart3 className="size-3" />
              統計
            </Link>
          </div>
          <Panel>
            {balance.balances.map((b) => (
              <div key={b.userId} className="flex items-center gap-3 px-4 py-3">
                <Avatar src={getPhoto(b.userId)} name={labelUser(b)} userId={b.userId} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm">{labelUser(b, selfUserId)}</span>
                  {showByCurrency && b.byCurrency.some((c) => c.currency !== balance.currency) && (
                    <span className="block text-xs num text-muted-foreground">
                      {byCurrencyLine(b.byCurrency)}
                    </span>
                  )}
                </span>
                <BalanceStanding amount={b.amount} currency={balance.currency} />
              </div>
            ))}
          </Panel>
        </section>
      )}

      {optimisticTransfers.length > 0 && (
        <section className="px-4">
          <div className="mb-2.5">
            <p className="sect">待還款</p>
          </div>
          <div className="space-y-2">
            {optimisticTransfers.map((t, i) => (
              <div key={i} className="rounded-2xl bg-secondary/50 px-4 py-3">
                <div className="flex items-center gap-2">
                  <Avatar
                    src={getPhoto(t.fromUserId)}
                    name={labelUser(t.from)}
                    userId={t.fromUserId}
                    size="sm"
                  />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">
                    {labelUser(t.from, selfUserId)}
                  </span>
                  <ArrowRight className="size-3.5 shrink-0 text-muted-foreground/60" />
                  <span className="min-w-0 flex-1 truncate text-right text-sm font-medium">
                    {labelUser(t.to, selfUserId)}
                  </span>
                  <Avatar
                    src={getPhoto(t.toUserId)}
                    name={labelUser(t.to)}
                    userId={t.toUserId}
                    size="sm"
                  />
                </div>
                <div className="mt-2.5 flex items-center justify-between">
                  <p className="text-base font-semibold num">
                    {formatMoney(t.amount, balance.currency)}
                  </p>
                  <button
                    disabled={pendingIdx === i}
                    onClick={() => markSettled(t, i)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-primary/10 px-3 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/20 disabled:opacity-50"
                  >
                    {pendingIdx === i ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <Check className="size-3" />
                    )}
                    {pendingIdx === i ? "處理中" : "標記已還"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Expenses */}
      <RecordListSection
        list={list}
        basePath={platform.basePath}
        selfUserId={selfUserId}
        getPhoto={getPhoto}
        actions={
          <div className="flex items-center gap-1.5">
            <Link
              href={`${platform.basePath}/groups/${id}/settlements/new`}
              className="inline-flex items-center gap-1 rounded-lg bg-secondary px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-secondary/70"
            >
              <Plus className="size-3" />
              還款
            </Link>
            <Link
              href={`${platform.basePath}/groups/${id}/expenses/new`}
              className="inline-flex items-center gap-1 rounded-lg bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
            >
              <Plus className="size-3" />
              支出
            </Link>
          </div>
        }
        emptyText={onlyMember ? "先加入成員，再記第一筆支出" : "還沒有任何紀錄"}
        emptyExtra={<ArchivesLink basePath={platform.basePath} groupId={id} />}
      />

      {settleError && (
        <ErrorNote className="mx-4" onDismiss={() => setSettleError(null)}>
          {settleError}
        </ErrorNote>
      )}

      <ConfirmDialog
        open={settleConfirm !== null}
        onOpenChange={(open) => {
          if (!open) setSettleConfirm(null);
        }}
        title={
          settleConfirm
            ? `確認${labelUser(settleConfirm.transfer.from, selfUserId)}已還${labelUser(settleConfirm.transfer.to, selfUserId)}？`
            : ""
        }
        description={
          settleConfirm && balance ? (
            <span>
              會記一筆還款：{labelUser(settleConfirm.transfer.from, selfUserId)} →{" "}
              {labelUser(settleConfirm.transfer.to, selfUserId)}
              <br />
              <span className="font-semibold num text-foreground">
                {formatMoney(settleConfirm.transfer.amount, balance.currency)}
              </span>
            </span>
          ) : undefined
        }
        confirmLabel="記一筆還款"
        onConfirm={doSettle}
      />
    </div>
  );
}

/**
 * 已封存的帳 under an empty ledger (issue #210): after archiving, the records people just watched
 * leave the list, and this is where they went. Shown only when the group has an archive.
 */
function ArchivesLink({ basePath, groupId }: { basePath: string; groupId: string }) {
  const { data } = useGetArchivesQuery(groupId);
  if (!data || data.archives.length === 0) return null;
  return (
    <div className="mt-3 flex justify-center">
      <Link
        href={`${basePath}/groups/${groupId}/archives`}
        className="inline-flex items-center gap-1 rounded-lg bg-secondary px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-secondary/70"
      >
        <Archive className="size-3" />
        已封存的帳
      </Link>
    </div>
  );
}
