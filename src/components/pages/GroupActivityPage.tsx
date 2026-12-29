"use client";

import { History } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { use, useState } from "react";

import { ActivityList } from "@/components/mini/ActivityList";
import { EmptyState } from "@/components/mini/EmptyState";
import { ErrorNote } from "@/components/mini/ErrorNote";
import { LoadError } from "@/components/mini/LoadError";
import { LoadMoreFooter } from "@/components/mini/LoadMoreFooter";
import { PageHeader } from "@/components/mini/PageHeader";
import { SegmentedControl } from "@/components/mini/SegmentedControl";
import { ActivitySkeleton } from "@/components/mini/skeletons";
import type { Platform } from "@/components/pages/platform";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { parseHistoryFrom } from "@/lib/activity-link";
import {
  ACTIVITY_SOURCE_LABEL,
  ACTIVITY_SOURCES,
  type ActivitySource,
} from "@/lib/activity-source";
import { restoreErrorMessage } from "@/lib/api-error";
import { RECORD_KIND_LABEL } from "@/lib/record-notice";
import { recordPath } from "@/lib/record-path";
import type { Restorable } from "@/lib/records/restore";
import { useAutoLoadMore } from "@/lib/use-auto-load-more";
import {
  useGetActivityInfiniteQuery,
  useGetAvatarsQuery,
  useGetMeQuery,
  useRestoreRecordMutation,
} from "@/store/api";

/**
 * 復原 on a deleted record's 變更紀錄: brings it back and opens it. No confirm step, since what it
 * does can be undone by deleting the record again.
 */
function RestoreRecord({
  groupId,
  recordId,
  restorable,
  basePath,
}: {
  groupId: string;
  recordId: number;
  restorable: Restorable | null;
  basePath: Platform["basePath"];
}) {
  const router = useRouter();
  const [restore, { isLoading, isSuccess, error }] = useRestoreRecordMutation();
  // The error outlives the button: once someone else restored it, the button goes and this says why.
  if (!restorable && !error) return null;

  async function onRestore(type: Restorable["type"]) {
    const result = await restore({ groupId, recordId });
    if (!result.error) router.push(recordPath(basePath, type, Number(groupId), recordId));
  }

  return (
    <div className="space-y-2 px-4">
      {restorable && (
        <Button
          variant="outline"
          className="w-full rounded-lg"
          loading={isLoading || isSuccess}
          onClick={() => void onRestore(restorable.type)}
        >
          復原這筆{RECORD_KIND_LABEL[restorable.type]}
          {restorable.refunds > 0 && `和 ${restorable.refunds} 筆退稅`}
        </Button>
      )}
      {error && <ErrorNote>{restoreErrorMessage(error)}</ErrorNote>}
    </div>
  );
}

/**
 * The group's change log, or one record's.
 *
 * Both are the same list under a different filter, so they share a page rather
 * than a near-duplicate of one: `?record=<id>` narrows it to a single record's
 * history and drops the day headings, which a handful of rows don't need.
 */
export function GroupActivityPage({
  params,
  platform,
}: {
  params: Promise<{ id: string }>;
  platform: Platform;
}) {
  const { id } = use(params);
  const searchParams = useSearchParams();
  const recordId = searchParams.get("record");
  const [source, setSource] = useState<ActivitySource>("all");

  // A record's history is reached from its edit form or from the feed, and 返回
  // goes back to whichever it was (`from`, validated to a page inside this
  // group). Opened directly, or with a `from` that doesn't check out, it falls
  // back to the group home.
  const from = parseHistoryFrom(searchParams.get("from"), {
    appBase: platform.basePath,
    groupId: id,
  });
  const backHref = recordId
    ? (from ?? `${platform.basePath}/groups/${id}`)
    : `${platform.basePath}/groups/${id}/settings`;
  platform.useBack(backHref);

  // Paged rather than a single fetch: the feed is capped per page, so without this
  // everything older than the first page is unreachable. A single record's history
  // is short and always comes back whole (nextCursor null).
  const {
    data: result,
    currentData,
    error,
    hasNextPage,
    fetchNextPage,
    refetch,
    isFetching,
  } = useGetActivityInfiniteQuery({ groupId: id, recordId, source: recordId ? "all" : source });
  const pages = result?.pages;
  // `data` keeps the previous filter's pages while a new one loads; the list must not show
  // them (or the empty message) under a filter they were not fetched for.
  const switching = !currentData && !error;

  const entries = pages?.flatMap((p) => p.entries) ?? [];
  const hasMore = hasNextPage;
  const { sentinelRef, loadMore, needsButton } = useAutoLoadMore({
    hasMore,
    loading: isFetching,
    error,
    loadedPages: pages?.length ?? 0,
    onLoadMore: () => void fetchNextPage(),
  });
  const { data: avatars } = useGetAvatarsQuery(id);
  const { data: me } = useGetMeQuery();

  // A failed later page keeps the loaded feed; the footer offers the retry.
  if (error && !pages) {
    return <LoadError title="讀不到動態紀錄" detail="請稍後再試" />;
  }

  if (!pages) return <ActivitySkeleton />;

  return (
    <div className="space-y-6 py-4">
      <PageHeader
        back={<platform.BackLink href={backHref} />}
        title={recordId ? "變更紀錄" : "動態紀錄"}
      />

      {recordId && (
        <RestoreRecord
          key={recordId}
          groupId={id}
          recordId={Number(recordId)}
          // Not `pages`: they stay the previous record's while a refund's history loads.
          restorable={currentData?.pages[0]?.restorable ?? null}
          basePath={platform.basePath}
        />
      )}

      {!recordId && (
        <div className="px-4">
          <SegmentedControl
            label="篩選動態"
            value={source}
            options={ACTIVITY_SOURCES.map((s) => ({ value: s, label: ACTIVITY_SOURCE_LABEL[s] }))}
            onChange={setSource}
          />
        </div>
      )}

      {switching ? (
        <div className="space-y-2 px-4" aria-busy="true">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full rounded-lg" />
          ))}
        </div>
      ) : entries.length === 0 ? (
        <EmptyState icon={History}>
          {recordId
            ? "這筆紀錄還沒有被改動過"
            : source === "all"
              ? "這個群組還沒有任何改動紀錄"
              : "沒有符合的動態"}
        </EmptyState>
      ) : (
        <ActivityList
          entries={entries}
          photos={avatars?.userPhotos}
          currentUserId={me?.userId}
          appBase={platform.basePath}
          groupId={id}
          showRecordLabel={!recordId}
          groupByDay={!recordId}
          linkRows={!recordId}
          currentRecordId={recordId ? Number(recordId) : undefined}
        />
      )}

      {!switching && (hasMore || error) && (
        <LoadMoreFooter
          sentinelRef={sentinelRef}
          needsButton={needsButton || !!error}
          loading={isFetching}
          onClick={() => (hasMore ? loadMore() : void refetch())}
          className="px-4"
        />
      )}
    </div>
  );
}
