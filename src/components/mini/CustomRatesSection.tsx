"use client";

import { skipToken } from "@reduxjs/toolkit/query";
import { Plus, Trash2, Undo2 } from "lucide-react";
import { useEffect, useRef } from "react";

import { ErrorNote } from "@/components/mini/ErrorNote";
import { Panel, Section } from "@/components/mini/Panel";
import { RadioCard } from "@/components/mini/RadioCard";
import { RateRowsSkeleton } from "@/components/mini/skeletons";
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
  askedGroups,
  DEFAULT_OLD_RECORD_CHOICES,
  type DraftRow,
  fmtRate,
  groupTitle,
  OLD_RECORD_CHOICES,
  type OldRateQuestion,
  type OldRecordChoices,
  type OldRecordCounts,
  oldRecordOptionText,
  pickableCurrencies,
  questionLegend,
} from "@/lib/rate-draft";
import { SUPPORTED_CURRENCIES } from "@/lib/zod";
import { useGetEffectiveRateQuery } from "@/store/api";

type Props = {
  groupId: string;
  /** The settlement currency as it will be saved: every rate here converts into it. */
  currency: string;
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
  /**
   * 「舊紀錄要用哪個匯率」, one per currency whose old records a save reaches (issue #208); empty
   * when nothing is asked (a new 結算貨幣, or 保留各幣別, where a rate applies to every record).
   */
  questions: OldRateQuestion[];
  /** The picks, by currency; both keeping what the records use now until one is made. */
  choices: Record<string, OldRecordChoices>;
  onChoiceChange: (base: string, choices: OldRecordChoices) => void;
  /** Each changed currency's old records, by kind; undefined while loading. */
  counts: Record<string, OldRecordCounts | undefined>;
  onCount: (base: string, counts: OldRecordCounts | undefined) => void;
  disabled?: boolean;
};

let nextKey = 0;

/**
 * 自訂匯率 on the 貨幣與匯率 page (issue #196): one line per currency, 「1 JPY =」, the rate field
 * and 刪除, edited in place and saved by the page's one 儲存 (issue #195). A group custom rate
 * overrides the market rate for ALL of the group's records in that currency, past and future,
 * so a change that reaches existing records asks, in a box of choices per currency rather than a
 * dialog, which rate those records should use (「舊紀錄要用哪個匯率」, issue #208).
 */
export function CustomRatesSection({
  groupId,
  currency,
  perCurrency,
  recordCounts,
  rows,
  onRowsChange,
  onFallback,
  questions,
  choices,
  onChoiceChange,
  counts,
  onCount,
  disabled,
}: Props) {
  // Records in a currency other than the settlement currency, which under 保留各幣別 need a rate.
  const hasForeign = Object.entries(recordCounts).some(([c, n]) => c !== currency && n > 0);
  // A currency is shown once its counts say there is something to ask.
  const affected = questions.filter((q) => {
    const n = counts[q.base];
    if (n === undefined) return false;
    const asked = askedGroups(q, n);
    return asked.followers || asked.pinned;
  });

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

      {questions.map((q) => (
        <ImpactProbe key={q.base} groupId={groupId} base={q.base} onCount={onCount} />
      ))}

      {affected.length > 0 && (
        <div className="space-y-4 mt-3 rounded-2xl border border-border bg-secondary/30 px-4 py-3">
          <p className="text-sm font-semibold">舊紀錄要用哪個匯率</p>
          {affected.map((q) => {
            const n = counts[q.base]!;
            const asked = askedGroups(q, n);
            const picked = choices[q.base] ?? DEFAULT_OLD_RECORD_CHOICES;
            return (
              <fieldset key={q.base} className="space-y-3 text-sm">
                <legend className="font-medium num">{questionLegend(q)}</legend>
                {(["followers", "pinned"] as const)
                  .filter((group) => asked[group])
                  .map((group) => (
                    <fieldset key={group} className="flex flex-col gap-2">
                      <legend className="mb-1 text-sm font-medium">
                        {groupTitle(q, group)}
                        <span className="ml-1.5 text-xs font-normal num text-muted-foreground">
                          {group === "followers" ? n.auto : n.pinned} 筆
                        </span>
                      </legend>
                      {OLD_RECORD_CHOICES.map((choice) => {
                        const text = oldRecordOptionText(q, n, group, choice);
                        return (
                          <RadioCard
                            key={choice}
                            name={`old-${q.base}-${group}`}
                            checked={picked[group] === choice}
                            onChange={() => onChoiceChange(q.base, { ...picked, [group]: choice })}
                            disabled={disabled}
                            hint={text.hint && <span className="num">{text.hint}</span>}
                          >
                            <span className="num">{text.label}</span>
                          </RadioCard>
                        );
                      })}
                    </fieldset>
                  ))}
              </fieldset>
            );
          })}
        </div>
      )}
    </Section>
  );
}

/**
 * Asks how many existing records in `base` a change reaches, those without a rate of their own
 * and those with one (issue #208), and reports them. Waits on `currentData`, not the previous currency's `data`, or the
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
  onCount: (base: string, counts: OldRecordCounts | undefined) => void;
}) {
  const { currentData, isError, isFetching, refetch } = useGetEffectiveRateQuery({
    groupId,
    base,
    counts: true,
  });
  // A count still being refetched (after a save that may have pinned records) is not trusted:
  // locking on a stale count would log an empty 鎖定了匯率 event.
  const ready = currentData !== undefined && !isFetching;
  const auto = ready
    ? (currentData.affectedExpenses ?? 0) + (currentData.affectedSettlements ?? 0)
    : -1;
  const pinned = ready ? (currentData.pinnedRecords ?? 0) : -1;
  useEffect(() => {
    onCount(base, auto < 0 ? undefined : { auto, pinned });
  }, [base, auto, pinned, onCount]);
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
