"use client";

import { useState } from "react";

import { ErrorNote } from "@/components/mini/ErrorNote";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { apiErrorStatus } from "@/lib/api-error";
import type { CandidatesResponse } from "@/lib/api-types";
import { selectionPeriod } from "@/lib/archive-plan";
import { archiveCountsText, archivePeriodText, defaultArchiveName } from "@/lib/archive-text";
import { SETTLEMENT_MODE_LABEL } from "@/lib/settlement-mode";
import { ARCHIVE_NAME_MAX } from "@/lib/zod";
import { useCreateArchiveMutation } from "@/store/api";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groupId: string;
  candidates: CandidatesResponse;
  /** The records to archive (already checked to net to zero by the caller). */
  selected: ReadonlySet<number>;
  /** Archived: the new archive's id. */
  onDone: (archiveId: number) => void;
};

/**
 * The confirmation before archiving (issue #210): what goes, its period and currency, a name
 * (the period when left empty), and that it can't be undone. Shared by the group page's prompt
 * and the selection page.
 */
export function ArchiveDialog({
  open,
  onOpenChange,
  groupId,
  candidates,
  selected,
  onDone,
}: Props) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [createArchive, { isLoading }] = useCreateArchiveMutation();

  const picked = candidates.records.filter((r) => selected.has(r.id));
  const period = selectionPeriod(candidates.records, selected);
  const suggested = period ? defaultArchiveName(candidates.groupTitle, period) : "";

  // Each opening starts from the suggested name, filled in so it can be kept or edited.
  const [seenOpen, setSeenOpen] = useState(false);
  if (seenOpen !== open) {
    setSeenOpen(open);
    if (open) {
      setName(suggested);
      setError(null);
    }
  }

  async function submit() {
    if (isLoading || picked.length === 0) return;
    setError(null);
    try {
      const result = await createArchive({
        groupId,
        recordIds: picked.map((r) => r.id),
        name: name.trim() || undefined,
      }).unwrap();
      onDone(result.id);
    } catch (e) {
      setError(
        apiErrorStatus(e) === 409
          ? "有紀錄剛被改過，選的紀錄已經不是每人都是 0。請重新整理後再試一次"
          : "封存失敗，請再試一次",
      );
    }
  }

  return (
    <Dialog open={open} onOpenChange={isLoading ? undefined : onOpenChange}>
      <DialogContent className="max-w-sm rounded-2xl">
        <DialogHeader>
          <DialogTitle>封存 {picked.length} 筆紀錄</DialogTitle>
          <DialogDescription>
            封存後這些紀錄移到「已封存的帳」，換算金額固定在現在的匯率；沒勾的紀錄留在目前的帳。
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <label className="space-y-1.5 block">
            <span className="text-sm font-medium">名稱</span>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={ARCHIVE_NAME_MAX}
              placeholder={suggested || "名稱"}
              aria-label="名稱"
              disabled={isLoading}
            />
          </label>
          <dl className="divide-y divide-border/60 rounded-2xl bg-secondary/50 text-sm">
            <Row label="紀錄" value={archiveCountsText(countKinds(picked))} />
            {period && <Row label="期間" value={archivePeriodText(period.from, period.to)} />}
            <Row
              label="結算貨幣"
              value={`${candidates.settlementCurrency} · ${SETTLEMENT_MODE_LABEL[candidates.settlementMode]}`}
            />
          </dl>
          <ErrorNote live={false}>封存後不能修改、刪除，也不能取消封存。</ErrorNote>
          {error && <ErrorNote>{error}</ErrorNote>}
        </form>
        <DialogFooter className="flex-row gap-2">
          <Button
            variant="outline"
            className="flex-1 rounded-lg"
            onClick={() => onOpenChange(false)}
            disabled={isLoading}
          >
            取消
          </Button>
          <Button
            loading={isLoading}
            className="flex-1 rounded-lg"
            onClick={submit}
            disabled={isLoading || picked.length === 0}
          >
            封存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3 px-4 py-2.5">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="text-right">{value}</dd>
    </div>
  );
}

function countKinds(records: readonly { type: string }[]) {
  const counts = { expense: 0, settlement: 0, refund: 0 };
  for (const r of records) {
    if (r.type === "expense" || r.type === "settlement" || r.type === "refund") counts[r.type]++;
  }
  return counts;
}
