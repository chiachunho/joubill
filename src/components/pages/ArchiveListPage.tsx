"use client";

import { Archive, ChevronRight, Plus } from "lucide-react";
import Link from "next/link";
import { use } from "react";

import { EmptyState } from "@/components/mini/EmptyState";
import { IconTile } from "@/components/mini/IconTile";
import { LoadError } from "@/components/mini/LoadError";
import { PageHeader } from "@/components/mini/PageHeader";
import { Panel, Section } from "@/components/mini/Panel";
import { SettingsSubpageSkeleton } from "@/components/mini/skeletons";
import type { Platform } from "@/components/pages/platform";
import { describeError } from "@/lib/api-error";
import { archiveSubline } from "@/lib/archive-text";
import { useGetArchivesQuery, useGetSettingsQuery } from "@/store/api";

/** 已封存的帳 (issue #210): every archive of the group, and the way to make another. */
export function ArchiveListPage({
  params,
  platform,
}: {
  params: Promise<{ id: string }>;
  platform: Platform;
}) {
  const { id } = use(params);
  const backHref = `${platform.basePath}/groups/${id}/settings`;
  platform.useBack(backHref);

  const { data, error } = useGetArchivesQuery(id);
  const { data: settings } = useGetSettingsQuery(id);

  if (error) return <LoadError detail={describeError(error)} />;
  if (!data) return <SettingsSubpageSkeleton />;

  const newHref = `${platform.basePath}/groups/${id}/archives/new`;

  return (
    <div className="space-y-6 py-4">
      <PageHeader
        back={<platform.BackLink href={backHref} />}
        title="已封存的帳"
        description="大家結清後封存的紀錄。只能查看，換算金額固定在封存當時。"
      />

      <Section
        title={`已封存 (${data.archives.length})`}
        action={
          <Link
            href={newHref}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/10"
          >
            <Plus className="size-3" aria-hidden />
            封存紀錄
          </Link>
        }
      >
        {data.archives.length === 0 ? (
          <EmptyState icon={Archive} title="還沒有封存的帳">
            大家都結清之後，可以把那段期間的紀錄封存起來，從空白的帳重新開始。
          </EmptyState>
        ) : (
          <Panel as="ul">
            {data.archives.map((a) => (
              <li key={a.id}>
                <Link
                  href={`${platform.basePath}/groups/${id}/archives/${a.id}`}
                  className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-secondary"
                >
                  <IconTile icon={Archive} tone="muted" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{a.name}</span>
                    <span className="block truncate text-xs num text-muted-foreground">
                      {archiveSubline(a, settings?.settlementCurrency)}
                    </span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                </Link>
              </li>
            ))}
          </Panel>
        )}
      </Section>
    </div>
  );
}
