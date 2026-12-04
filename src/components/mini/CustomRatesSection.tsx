"use client";

import { useEffect, useRef } from "react";
import { skipToken } from "@reduxjs/toolkit/query";
import { History, Plus, Trash2, Undo2 } from "lucide-react";

import { ErrorNote } from "@/components/mini/ErrorNote";
import { Panel, Section } from "@/components/mini/Panel";
import { RateRowsSkeleton } from "@/components/mini/skeletons";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  type DraftRow,
  fmtRate,
  impactLabel,
  pickableCurrencies,
  type RateChange,
} from "@/lib/rate-draft";
import { SUPPORTED_CURRENCIES } from "@/lib/zod";
import { useGetEffectiveRateQuery } from "@/store/api";

type Props = {
  groupId: string;
  /** The settlement currency as it will be saved: every rate here converts into it. */
  currency: string;
  /**
   * True when no old record keeps its rate, so nothing is asked about them: a new settlement
   * currency or 結算方式 not saved yet, or a group on 保留各幣別, where a rate applies to all.
   */
  rewritesAll: boolean;
  /** 保留各幣別 (saved or drafted): a currency with records shows 「N 筆」 and can't be deleted. */
  perCurrency: boolean;
  /** Records per currency (`GET …/rates`). */
  recordCounts: Record<string, number>;
  /** null while the saved rates are loading. */
  rows: DraftRow[] | null;
  /** Takes an updater, so edits made in one tick (a typed key, a market rate arriving) all land. */
  onRowsChange: (update: (rows: DraftRow[]) => DraftRow[]) => void;
  /** Today's market rate for a row's currency, once known: the page keeps it beside the rows. */
  onFallback: (base: string, fallback: string) => void;
  /** What 儲存 will send, from `planRateChanges`. */
  changes: RateChange[];
  /** Ticked boxes in 「這些改動會碰到舊紀錄」, by currency. */
  applyToOld: Record<string, boolean>;
  onApplyToOldChange: (base: string, apply: boolean) => void;
  /** Existing records each changed currency would re-convert; undefined while loading. */
  counts: Record<string, number | undefined>;
  onCount: (base: string, count: number | undefined) => void;
  disabled?: boolean;
};

let nextKey = 0;

/**
 * 自訂匯率 on the 貨幣與匯率 page (issue #196): one line per currency, 「1 JPY =」, the rate field
 * and 刪除, edited in place and saved by the page's one 儲存 (issue #195). A group custom rate
 * overrides the market rate for ALL of the group's records in that currency, past and future,
 * so a change that would re-convert existing records lists them in a box with a checkbox each
 * instead of asking in a dialog.
 */
export function CustomRatesSection({
  groupId,
  currency,
  rewritesAll,
  perCurrency,
  recordCounts,
  rows,
  onRowsChange,
  onFallback,
  changes,
  applyToOld,
  onApplyToOldChange,
  counts,
  onCount,
  disabled,
}: Props) {
  // Records in a currency other than the settlement currency, which under 保留各幣別 need a rate.
  const hasForeign = Object.entries(recordCounts).some(([c, n]) => c !== currency && n > 0);
  // When every record is re-converted anyway, nothing is asked.
  const probed = rewritesAll ? [] : changes;
  const affected = probed.filter((c) => (counts[c.base] ?? 0) > 0);

  function update(key: string, patch: Partial<DraftRow>) {
    onRowsChange((current) => current.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  }

  function remove(row: DraftRow) {
    // A row added on this page has nothing to delete on the server: it simply goes.
    if (!row.saved) onRowsChange((current) => current.filter((r) => r.key !== row.key));
    else update(row.key, { removed: true });
  }

  function add() {
    nextKey += 1;
    const key = `new-${nextKey}`;
    onRowsChange((current) => [
      ...current,
      { key, base: "", input: "", saved: null, removed: false },
    ]);
  }

  return (
    <Section
      title={`自訂匯率（換成 ${currency}）`}
      action={
        <button
          type="button"
          onClick={add}
          disabled={!rows || disabled}
          className="-my-2 flex items-center gap-1 rounded-lg px-1 py-2 text-xs font-medium text-primary disabled:opacity-50"
        >
          <Plus className="size-3.5" />
          新增幣別
        </button>
      }
    >
      <Panel>
        {rows === null && <RateRowsSkeleton />}
        {rows?.length === 0 && perCurrency && !hasForeign && (
          <div className="space-y-1 px-4 py-3">
            <p className="text-sm text-muted-foreground">還沒有外幣紀錄</p>
            <p className="text-xs text-muted-foreground/80">
              第一次記某個外幣時，會用當天的市場匯率自動建立它的匯率
            </p>
          </div>
        )}
        {rows?.length === 0 && perCurrency && hasForeign && (
          <div className="space-y-1 px-4 py-3">
            <p className="text-sm text-muted-foreground">外幣還沒有匯率</p>
            <p className="text-xs text-muted-foreground/80">
              先照每筆紀錄當天的市場匯率換算，下次記這個幣別時會自動建立；也可以按「新增幣別」自己填
            </p>
          </div>
        )}
        {rows?.length === 0 && !perCurrency && (
          <div className="space-y-1 px-4 py-3">
            <p className="text-sm text-muted-foreground">
              未設定：每筆紀錄依它的日期，用當天市場匯率換算
            </p>
            <p className="text-xs text-muted-foreground/80">有自己填匯率的紀錄，照填的匯率換算</p>
          </div>
        )}
        {rows?.map((row) => (
          <RateLine
            key={row.key}
            groupId={groupId}
            currency={currency}
            row={row}
            choices={pickableCurrencies(SUPPORTED_CURRENCIES, rows, currency, row.base)}
            disabled={disabled}
            // Under 保留各幣別 a currency with records always needs its rate.
            recordCount={perCurrency && (row.saved || row.auto) ? (recordCounts[row.base] ?? 0) : 0}
            onPick={(base) => update(row.key, { base })}
            onInput={(input) => update(row.key, { input })}
            onFallback={(fallback) => onFallback(row.base, fallback)}
            onRemove={() => remove(row)}
            onRestore={() => update(row.key, { removed: false })}
          />
        ))}
      </Panel>

      {probed.map((c) => (
        <ImpactProbe key={c.base} groupId={groupId} base={c.base} onCount={onCount} />
      ))}

      {affected.length > 0 && (
        <div className="mt-3 rounded-2xl border border-border bg-secondary/30 px-4 py-3">
          <div className="flex gap-3">
            <History className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div className="space-y-2 min-w-0 flex-1">
              <div>
                <p className="text-sm font-semibold">這些改動會碰到舊紀錄</p>
                <p className="text-xs text-muted-foreground">沒勾的，舊紀錄維持原本的匯率</p>
              </div>
              {affected.map((c) => {
                const id = `apply-old-${c.base}`;
                return (
                  <div key={c.base} className="flex items-center gap-2">
                    <Checkbox
                      id={id}
                      checked={applyToOld[c.base] ?? false}
                      disabled={disabled}
                      onCheckedChange={(v) => onApplyToOldChange(c.base, v === true)}
                    />
                    <label htmlFor={id} className="text-sm num">
                      {impactLabel(c, counts[c.base] ?? 0)}
                    </label>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </Section>
  );
}

/**
 * Asks how many existing records a change to `base` would re-convert (those without a pin of
 * their own) and reports it. Waits on `currentData`, not the previous currency's `data`, or the
 * box could show another currency's count.
 */
function ImpactProbe({
  groupId,
  base,
  onCount,
}: {
  groupId: string;
  base: string;
  /** Stable (the page's `useCallback`), so the effects below don't re-run on every render. */
  onCount: (base: string, count: number | undefined) => void;
}) {
  const { currentData, isError, isFetching, refetch } = useGetEffectiveRateQuery({
    groupId,
    base,
    counts: true,
  });
  // A count still being refetched (after a save that may have pinned records) is not trusted:
  // locking on a stale count would log an empty 鎖定了匯率 event.
  const count =
    currentData === undefined || isFetching
      ? undefined
      : (currentData.affectedExpenses ?? 0) + (currentData.affectedSettlements ?? 0);
  useEffect(() => {
    onCount(base, count);
  }, [base, count, onCount]);
  // Gone (the change was undone or saved): forget the count, so a later change waits for a fresh one.
  useEffect(() => () => onCount(base, undefined), [base, onCount]);
  // Without a count 儲存 stays disabled, so a failed read must say so and offer a retry.
  if (!isError || isFetching) return null;
  return (
    <ErrorNote className="mt-3">
      無法確認 {base} 有幾筆舊紀錄，
      <button type="button" className="font-medium underline" onClick={() => void refetch()}>
        再試一次
      </button>
    </ErrorNote>
  );
}

function RateLine({
  groupId,
  currency,
  row,
  choices,
  disabled,
  recordCount,
  onPick,
  onInput,
  onFallback,
  onRemove,
  onRestore,
}: {
  groupId: string;
  currency: string;
  row: DraftRow;
  choices: string[];
  disabled?: boolean;
  /** Above 0, 「N 筆」 stands where 刪除 would be: the rate can't be deleted. */
  recordCount: number;
  onPick: (base: string) => void;
  onInput: (input: string) => void;
  onFallback: (fallback: string) => void;
  onRemove: () => void;
  onRestore: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  /** Set by a pick, so the menu hands the focus to the rate field instead of back to itself. */
  const picked = useRef(false);
  // Today's market rate is the field's placeholder, and what an empty field is filled back with.
  const { currentData: reference } = useGetEffectiveRateQuery(
    row.base && row.base !== currency ? { groupId, base: row.base, quote: currency } : skipToken,
  );
  const market = reference?.marketRate ?? null;
  const marketLoading = row.base !== "" && reference === undefined;
  // A row the switch to 保留各幣別 added already knows today's rate from the preview.
  const fallback = market != null ? fmtRate(market) : row.fallback;

  // The page saves an empty field as this number, as if it had been left (see planRateChanges).
  useEffect(() => {
    if (fallback !== undefined && fallback !== row.fallback) onFallback(fallback);
  }, [fallback, row.fallback, onFallback]);

  if (row.removed) {
    // Struck through in place, the field kept but disabled, until 儲存 deletes it.
    return (
      <div className="flex items-center gap-2 px-4 py-2.5">
        <span className="w-24 shrink-0 text-sm num text-muted-foreground">1 {row.base} =</span>
        <Input
          type="text"
          aria-label={`1 ${row.base} 換多少 ${currency}`}
          className="h-8 min-w-0 flex-1 rounded-lg border-0 bg-background/60 text-right text-sm num line-through"
          value={row.input}
          disabled
          readOnly
        />
        <button
          type="button"
          onClick={onRestore}
          disabled={disabled}
          className="flex w-9 shrink-0 justify-center rounded-lg py-1.5 text-primary transition-colors hover:bg-primary/10 disabled:opacity-30"
          aria-label={`復原 ${row.base} 自訂匯率`}
        >
          <Undo2 className="size-3.5" />
        </button>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2 px-4 py-2.5">
      {row.saved || row.auto ? (
        <span className="w-24 shrink-0 text-sm num">1 {row.base} =</span>
      ) : (
        <Select
          value={row.base}
          onValueChange={(base) => {
            picked.current = true;
            onPick(base);
          }}
          disabled={disabled}
        >
          <SelectTrigger
            aria-label="幣別"
            size="sm"
            className="w-24 shrink-0 gap-1 border-0 bg-background/60"
          >
            <span className="text-muted-foreground">1</span>
            <SelectValue placeholder="幣別" />
          </SelectTrigger>
          <SelectContent
            onCloseAutoFocus={(e) => {
              if (!picked.current) return;
              picked.current = false;
              // The field is enabled by the re-render the pick causes, so focus it after that.
              e.preventDefault();
              setTimeout(() => inputRef.current?.focus(), 0);
            }}
          >
            {choices.map((c) => (
              <SelectItem key={c} value={c}>
                {c}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <div className="relative min-w-0 flex-1">
        <Input
          ref={inputRef}
          type="text"
          inputMode="decimal"
          aria-label={row.base ? `1 ${row.base} 換多少 ${currency}` : "匯率"}
          className="h-8 rounded-lg border-0 bg-background/60 text-right text-sm num"
          placeholder={fallback}
          value={row.input}
          disabled={disabled || row.base === ""}
          onChange={(e) => onInput(e.target.value)}
          onBlur={() => {
            // Out of the field it is never empty: an empty one becomes today's market rate,
            // saved as a fixed rate (a change like any other).
            if (row.input.trim() === "" && fallback !== undefined) onInput(fallback);
          }}
        />
        {marketLoading && row.input === "" && (
          <Skeleton className="pointer-events-none absolute top-1/2 right-3 h-3.5 w-14 -translate-y-1/2" />
        )}
      </div>
      {recordCount > 0 ? (
        <span
          className="w-9 shrink-0 text-center text-xs num text-muted-foreground"
          title={`${row.base} 有 ${recordCount} 筆紀錄，匯率不能刪除`}
        >
          {recordCount} 筆
        </span>
      ) : (
        <button
          type="button"
          onClick={onRemove}
          disabled={disabled}
          className="flex w-9 shrink-0 justify-center rounded-lg py-1.5 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:opacity-30"
          aria-label={row.base ? `刪除 ${row.base} 自訂匯率` : "刪除這一列"}
        >
          <Trash2 className="size-3.5" />
        </button>
      )}
    </div>
  );
}
