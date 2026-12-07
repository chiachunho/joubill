"use client";

import { Archive } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

import { ArchiveDialog } from "@/components/mini/ArchiveDialog";
import { Button } from "@/components/ui/button";
import { selectionProblem } from "@/lib/archive-plan";
import { useLocalPref } from "@/lib/use-local-pref";
import { useGetArchiveCandidatesQuery } from "@/store/api";

/**
 * 不用 is remembered on this device per group and per record count, so the prompt comes back
 * only once more records have been added and everyone is square again (issue #210).
 */
export function archivePromptKey(groupId: string, recordCount: number): string {
  return `joubill:archivePrompt:${groupId}:${recordCount}`;
}

/**
 * Asks, on the group page once everyone is settled, whether to archive the whole current ledger
 * and start the next trip from an empty one. Asked the way `TimezonePrompt` asks.
 */
export function ArchivePrompt({
  groupId,
  recordCount,
  basePath,
}: {
  groupId: string;
  recordCount: number;
  basePath: string;
}) {
  const router = useRouter();
  const [dismissed, setDismissed] = useLocalPref(archivePromptKey(groupId, recordCount));
  const [open, setOpen] = useState(false);
  const { data: candidates } = useGetArchiveCandidatesQuery(groupId, {
    skip: dismissed !== null || recordCount === 0,
  });
  const all = useMemo(() => new Set(candidates?.records.map((r) => r.id)), [candidates]);

  if (dismissed !== null || recordCount === 0 || !candidates || candidates.records.length === 0) {
    return null;
  }
  const count = candidates.records.length;
  // Settled within the balance's rounding but not within the archive's (or a refund whose
  // expense is already archived): leave the choice to the selection page.
  const canArchiveAll = selectionProblem(candidates.records, all) === null;

  return (
    <section className="px-4">
      <div className="space-y-3 rounded-2xl bg-secondary/50 px-4 py-3 text-sm">
        <p className="leading-relaxed">
          大家的帳都結清了。要把目前的 <b>{count} 筆</b>紀錄封存起來，下一趟從空白的帳開始嗎？
        </p>
        <p className="text-xs text-muted-foreground">
          封存的紀錄不再算進餘額和統計，之後在「已封存的帳」查看，但不能再修改。
        </p>
        <div className="flex gap-2">
          {canArchiveAll ? (
            <Button size="sm" onClick={() => setOpen(true)}>
              <Archive aria-hidden />
              封存 {count} 筆
            </Button>
          ) : (
            <Button size="sm" asChild>
              <Link href={`${basePath}/groups/${groupId}/archives/new`}>選擇要封存的紀錄</Link>
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => setDismissed("1")}>
            不用
          </Button>
        </div>
      </div>
      <ArchiveDialog
        open={open}
        onOpenChange={setOpen}
        groupId={groupId}
        candidates={candidates}
        selected={all}
        onDone={(archiveId) => {
          setOpen(false);
          router.push(`${basePath}/groups/${groupId}/archives/${archiveId}`);
        }}
      />
    </section>
  );
}
