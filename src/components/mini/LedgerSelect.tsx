"use client";

import { Archive } from "lucide-react";

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ArchiveSummary } from "@/lib/api-types";
import { archivePickerSubline } from "@/lib/archive-text";

const CURRENT = "current";

/**
 * Which ledger a page reads (issue #210): the current one, or one archive. Shared by 統計 and
 * the CSV export, so each archive is described the same way in both: its name over
 * 「from – to · N 筆」, plus its currency when it isn't the group's. `null` is the current ledger.
 * `countInTrigger` adds 「· N 筆」 to the closed picker (the export, where the count is the file).
 */
export function LedgerSelect({
  value,
  onChange,
  archives,
  currentCount,
  groupCurrency,
  countInTrigger = false,
  ariaLabel = "帳本",
}: {
  value: number | null;
  onChange: (archiveId: number | null) => void;
  archives: readonly ArchiveSummary[];
  /** Records in the current ledger. */
  currentCount: number;
  groupCurrency: string;
  countInTrigger?: boolean;
  ariaLabel?: string;
}) {
  const selected = archives.find((a) => a.id === value);
  const name = selected ? selected.name : "目前的帳";
  const count = selected ? selected.recordCount : currentCount;
  return (
    <Select
      value={value === null ? CURRENT : String(value)}
      onValueChange={(v) => onChange(v === CURRENT ? null : Number(v))}
    >
      <SelectTrigger aria-label={ariaLabel}>
        {/* The trigger shows the name (and, for the export, the count); the sub-line is for
            the open list. */}
        <SelectValue>
          <span className="flex min-w-0 items-center gap-2">
            {selected && <Archive className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
            <span className="truncate">
              {name}
              {countInTrigger && <span className="num"> · {count} 筆</span>}
            </span>
          </span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={CURRENT}>
          <span className="flex min-w-0 flex-col">
            <span className="truncate">目前的帳</span>
            <span className="truncate text-xs num text-muted-foreground">{currentCount} 筆</span>
          </span>
        </SelectItem>
        {archives.length > 0 && (
          <SelectGroup>
            <SelectSeparator />
            <SelectLabel>已封存的帳</SelectLabel>
            {archives.map((a) => (
              <SelectItem key={a.id} value={String(a.id)}>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{a.name}</span>
                  <span className="truncate text-xs num text-muted-foreground">
                    {archivePickerSubline(a, groupCurrency)}
                  </span>
                </span>
              </SelectItem>
            ))}
          </SelectGroup>
        )}
      </SelectContent>
    </Select>
  );
}
