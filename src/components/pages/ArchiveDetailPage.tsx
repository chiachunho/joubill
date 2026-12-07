"use client";

import { GitMerge, History, MoreHorizontal, Pencil } from "lucide-react";
import Link from "next/link";
import { use, useState } from "react";

import { ArchiveMergeDialog } from "@/components/mini/ArchiveMergeDialog";
import { LoadError } from "@/components/mini/LoadError";
import { MemberNameDialog } from "@/components/mini/MemberNameDialog";
import { Panel, Section } from "@/components/mini/Panel";
import { Pill } from "@/components/mini/Pill";
import { RecordListSection, useRecordList } from "@/components/mini/RecordList";
import { ArchiveDetailSkeleton } from "@/components/mini/skeletons";
import type { Platform } from "@/components/pages/platform";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { activityFeedHref } from "@/lib/activity-link";
import { apiErrorStatus, describeError } from "@/lib/api-error";
import { archiveCountsText, archivePeriodText } from "@/lib/archive-text";
import { dayInZone, todayIn } from "@/lib/day";
import { formatMoney } from "@/lib/money";
import { SETTLEMENT_MODE_LABEL } from "@/lib/settlement-mode";
import { ARCHIVE_NAME_MAX } from "@/lib/zod";
import {
  useGetArchiveQuery,
  useGetAvatarsQuery,
  useGetMeQuery,
  useRenameArchiveMutation,
} from "@/store/api";

/**
 * One archive (issue #210): its summary and its records, read-only, with the same list as the
 * group page (filters, 總額 / 淨額, 只看我的), at the rates frozen when it was archived.
 */
export function ArchiveDetailPage({
  params,
  platform,
}: {
  params: Promise<{ id: string; archiveId: string }>;
  platform: Platform;
}) {
  const { id, archiveId: rawArchiveId } = use(params);
  const archiveId = Number(rawArchiveId);
  const backHref = `${platform.basePath}/groups/${id}/archives`;
  platform.useBack(backHref);

  const { data: archive, error } = useGetArchiveQuery({ groupId: id, archiveId });
  const { data: me } = useGetMeQuery();
  const { data: avatars } = useGetAvatarsQuery(id);
  const selfPhotoUrl = platform.useSelfPhoto();
  const list = useRecordList({ groupId: id, archiveId });
  const [renameOpen, setRenameOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [renameArchive] = useRenameArchiveMutation();

  const selfUserId = me?.userId;
  function getPhoto(userId: number): string | null {
    const apiPhoto = avatars?.userPhotos[userId] ?? null;
    if (apiPhoto) return apiPhoto;
    if (selfUserId !== undefined && userId === selfUserId) return selfPhotoUrl;
    return null;
  }

  if (error) {
    return (
      <LoadError
        title={apiErrorStatus(error) === 404 ? "找不到這本封存的帳" : undefined}
        detail={describeError(error)}
      />
    );
  }
  if (!archive || !list.expensePages) return <ArchiveDetailSkeleton />;

  const zone = deviceZone();
  const createdDay = dayInZone(new Date(archive.createdAt), zone);
  // 「3/14」 this year, 「2025/3/14」 before.
  const [y, m, d] = createdDay.split("-");
  const createdText = `${y === todayIn(zone).slice(0, 4) ? "" : `${y}/`}${Number(m)}/${Number(d)}`;

  return (
    <div className="space-y-6 py-4">
      <div className="px-4">
        <platform.BackLink href={backHref} />
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-2 text-lg font-semibold">
              <span className="truncate">{archive.name}</span>
              <Pill>已封存</Pill>
            </h1>
            <p className="mt-1 text-xs text-muted-foreground">
              {archive.createdByName} 於 {createdText} 封存 · 這本每人都已結清
            </p>
          </div>
          <ArchiveMenu
            activityHref={activityFeedHref({ appBase: platform.basePath, groupId: id })}
            onRename={() => setRenameOpen(true)}
            onMerge={() => setMergeOpen(true)}
          />
        </div>
      </div>

      <Section title={`摘要 · ${archive.settlementCurrency}`}>
        <Panel as="dl">
          <SummaryRow label="期間" value={archivePeriodText(archive.fromDay, archive.toDay)} />
          <SummaryRow
            label="支出合計"
            value={formatMoney(archive.expenseTotal, archive.settlementCurrency)}
          />
          <SummaryRow label="紀錄" value={archiveCountsText(archive.counts)} />
          <SummaryRow label="結算方式" value={SETTLEMENT_MODE_LABEL[archive.settlementMode]} />
        </Panel>
      </Section>

      <RecordListSection
        list={list}
        basePath={platform.basePath}
        selfUserId={selfUserId}
        getPhoto={getPhoto}
        emptyText="這本沒有紀錄"
      />

      <MemberNameDialog
        open={renameOpen}
        onOpenChange={setRenameOpen}
        title="改名"
        initialName={archive.name}
        confirmLabel="儲存"
        fieldLabel="名稱"
        maxLength={ARCHIVE_NAME_MAX}
        onSubmit={async (name) => {
          try {
            await renameArchive({ groupId: id, archiveId, name: name.trim() }).unwrap();
            setRenameOpen(false);
            return null;
          } catch {
            return "儲存失敗，請再試一次";
          }
        }}
      />
      <ArchiveMergeDialog
        open={mergeOpen}
        onOpenChange={setMergeOpen}
        groupId={id}
        into={archive}
      />
    </div>
  );
}

function deviceZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3 px-4 py-3 text-sm">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="text-right font-semibold num">{value}</dd>
    </div>
  );
}

function ArchiveMenu({
  activityHref,
  onRename,
  onMerge,
}: {
  activityHref: string;
  onRename: () => void;
  onMerge: () => void;
}) {
  const [open, setOpen] = useState(false);
  const item =
    "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm hover:bg-secondary";
  const icon = "size-4 shrink-0 text-muted-foreground";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          aria-label="這本封存的帳的選項"
          className="shrink-0 rounded-lg bg-secondary p-2 text-muted-foreground transition-colors hover:text-foreground"
        >
          <MoreHorizontal className="size-4" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-52 p-1">
        <button
          className={item}
          onClick={() => {
            setOpen(false);
            onRename();
          }}
        >
          <Pencil className={icon} aria-hidden />
          改名
        </button>
        <button
          className={item}
          onClick={() => {
            setOpen(false);
            onMerge();
          }}
        >
          <GitMerge className={icon} aria-hidden />
          合併另一本進來
        </button>
        <Link href={activityHref} className={item}>
          <History className={icon} aria-hidden />
          動態紀錄
        </Link>
      </PopoverContent>
    </Popover>
  );
}
