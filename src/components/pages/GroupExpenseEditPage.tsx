"use client";

import { useSearchParams } from "next/navigation";
import { use, useMemo } from "react";

import { ExpenseForm } from "@/components/mini/ExpenseForm";
import { LoadError } from "@/components/mini/LoadError";
import { FormSkeleton } from "@/components/mini/skeletons";
import type { Platform } from "@/components/pages/platform";
import { describeError } from "@/lib/api-error";
import { groupPathWithListFilter } from "@/lib/expense-filter";
import { focusesReceipts } from "@/lib/record-path";
import {
  useGetAvatarsQuery,
  useGetExpenseQuery,
  useGetMembersQuery,
  useGetMeQuery,
} from "@/store/api";

export function GroupExpenseEditPage({
  params,
  platform,
}: {
  params: Promise<{ id: string; expenseId: string }>;
  platform: Platform;
}) {
  const { id, expenseId } = use(params);
  const groupId = Number(id);
  const eid = Number(expenseId);
  const searchParams = useSearchParams();
  const focusReceipts = focusesReceipts(searchParams);

  const { data: me, error: meError } = useGetMeQuery();
  const { data: ms, error: msError } = useGetMembersQuery(groupId);
  const { data: exp, error: expError } = useGetExpenseQuery({ groupId, expenseId: eid });
  const { data: avatars } = useGetAvatarsQuery(groupId);

  const selfPhotoUrl = platform.useSelfPhoto();

  const selfId = me?.userId;
  const photos = useMemo<Record<number, string | null>>(() => {
    const base: Record<number, string | null> = { ...(avatars?.userPhotos ?? {}) };
    if (selfId && selfPhotoUrl && !base[selfId]) base[selfId] = selfPhotoUrl;
    return base;
  }, [avatars, selfId, selfPhotoUrl]);

  if (meError || msError || expError) {
    return <LoadError detail={describeError(meError ?? msError ?? expError)} />;
  }
  if (!me || !ms || !exp) return <FormSkeleton variant="expense" />;

  const group = me.groups.find((g) => g.id === groupId);
  if (!group) {
    return <LoadError detail="你不屬於這個群組" />;
  }

  return (
    <ExpenseForm
      groupId={groupId}
      currentUserId={me.userId}
      settlementCurrency={group.settlementCurrency}
      settlementMode={group.settlementMode}
      members={ms.members}
      photos={photos}
      returnPath={groupPathWithListFilter(`${platform.basePath}/groups/${groupId}`, searchParams)}
      initial={exp}
      focusReceipts={focusReceipts}
    />
  );
}
