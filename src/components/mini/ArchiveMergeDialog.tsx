"use client";

import { useState } from "react";

import { ErrorNote } from "@/components/mini/ErrorNote";
import { RadioCard } from "@/components/mini/RadioCard";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ArchiveSummary } from "@/lib/api-types";
import { archivePeriodText, archivePickerSubline } from "@/lib/archive-text";
import { useGetArchivesQuery, useMergeArchiveMutation } from "@/store/api";

/**
 * 合併另一本進來 (issue #210): fold another archive of the same settlement currency into this
 * one, the remedy for archiving a trip in two parts. It can't be undone, as archiving can't.
 */
export function ArchiveMergeDialog({
  open,
  onOpenChange,
  groupId,
  into,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groupId: string;
  into: ArchiveSummary;
}) {
  const { data } = useGetArchivesQuery(groupId, { skip: !open });
  const [mergeArchive, { isLoading }] = useMergeArchiveMutation();
  const [picked, setPicked] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [seenOpen, setSeenOpen] = useState(open);
  if (seenOpen !== open) {
    setSeenOpen(open);
    if (open) {
      setPicked(null);
      setError(null);
    }
  }

  const others = (data?.archives ?? []).filter((a) => a.id !== into.id);
  // Starts on the first one that can be merged, so what merging does is shown straight away.
  const firstMergeable = others.find((a) => a.settlementCurrency === into.settlementCurrency);
  const from = others.find((a) => a.id === (picked ?? firstMergeable?.id));

  async function submit() {
    if (!from || isLoading) return;
    setError(null);
    try {
      await mergeArchive({ groupId, archiveId: into.id, fromArchiveId: from.id }).unwrap();
      onOpenChange(false);
    } catch {
      setError("合併失敗，請再試一次");
    }
  }

  return (
    <Dialog open={open} onOpenChange={isLoading ? undefined : onOpenChange}>
      <DialogContent className="max-w-sm rounded-2xl">
        <DialogHeader>
          <DialogTitle>合併另一本進來</DialogTitle>
          <DialogDescription>選一本封存，它的紀錄會併進「{into.name}」。</DialogDescription>
        </DialogHeader>
        {data && others.length === 0 ? (
          <p className="text-sm text-muted-foreground">沒有其他封存的帳可以合併。</p>
        ) : (
          <fieldset className="space-y-2">
            <legend className="sr-only">要併進來的帳</legend>
            {others.map((a) => {
              const otherCurrency = a.settlementCurrency !== into.settlementCurrency;
              return (
                <RadioCard
                  key={a.id}
                  name="merge-from"
                  checked={from?.id === a.id}
                  onChange={() => setPicked(a.id)}
                  disabled={otherCurrency || isLoading}
                  className={otherCurrency ? "cursor-not-allowed opacity-60" : undefined}
                  hint={
                    otherCurrency
                      ? `結算貨幣是 ${a.settlementCurrency}，跟這本（${into.settlementCurrency}）不同，不能合併`
                      : archivePickerSubline(a, into.settlementCurrency)
                  }
                >
                  <span className="block truncate">{a.name}</span>
                </RadioCard>
              );
            })}
          </fieldset>
        )}
        {from && (
          <p className="text-xs text-muted-foreground">
            合併後共 {into.recordCount + from.recordCount} 筆，期間{" "}
            {archivePeriodText(
              from.fromDay < into.fromDay ? from.fromDay : into.fromDay,
              from.toDay > into.toDay ? from.toDay : into.toDay,
            )}
            ，名稱沿用這本。
          </p>
        )}
        <ErrorNote live={false}>合併後不能再拆開。</ErrorNote>
        {error && <ErrorNote>{error}</ErrorNote>}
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
            disabled={!from || isLoading}
          >
            合併
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
