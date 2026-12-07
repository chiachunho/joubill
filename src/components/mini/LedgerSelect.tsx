"use client";

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ArchiveSummary } from "@/lib/api-types";
import { archiveSubline } from "@/lib/archive-text";

const CURRENT = "current";

/**
 * Which ledger a page reads (issue #210): the current one, or one archive. Shared by 統計 and
 * the CSV export, so each archive is described the same way in both: its name over
 * 「N 筆 · from – to」, plus its currency when it isn't the group's. `null` is the current ledger.
 */
export function LedgerSelect({
  value,
  onChange,
  archives,
  groupCurrency,
  ariaLabel = "帳本",
}: {
  value: number | null;
  onChange: (archiveId: number | null) => void;
  archives: readonly ArchiveSummary[];
  groupCurrency?: string;
  ariaLabel?: string;
}) {
  const selected = archives.find((a) => a.id === value);
  return (
    <Select
      value={value === null ? CURRENT : String(value)}
      onValueChange={(v) => onChange(v === CURRENT ? null : Number(v))}
    >
      <SelectTrigger aria-label={ariaLabel}>
        {/* The trigger shows just the name; the sub-line is for the open list. */}
        <SelectValue>{selected ? selected.name : "目前的帳"}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={CURRENT}>目前的帳</SelectItem>
        {archives.length > 0 && (
          <SelectGroup>
            <SelectLabel>已封存的帳</SelectLabel>
            {archives.map((a) => (
              <SelectItem key={a.id} value={String(a.id)}>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{a.name}</span>
                  <span className="truncate text-xs num text-muted-foreground">
                    {archiveSubline(a, groupCurrency)}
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
