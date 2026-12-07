"use client";

import { SlidersHorizontal, X } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Avatar } from "@/components/mini/Avatar";
import { DateRangePicker } from "@/components/mini/DateRangeSelect";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ExpenseListSummary, Member } from "@/lib/api-types";
import {
  activeFilterCount,
  DATE_PRESET_LABEL,
  DATE_PRESETS,
  dateFilterLabel,
  EMPTY_FILTER,
  type ExpenseFilter,
  filterQueryString,
  NOTE_FILTER_LABEL,
  NOTE_FILTERS,
  RECORD_TYPE_LABEL,
  RECORD_TYPES,
  summaryParts,
  toggleValue,
} from "@/lib/expense-filter";
import type { ExpenseViewMode } from "@/lib/expense-view";
import { memberLabels } from "@/lib/label";
import { cn } from "@/lib/utils";
import { useGetExpenseFacetsQuery, useGetMembersQuery } from "@/store/api";

/** 篩選 beside 只看我的: opens the panel, and shows how many conditions are set. */
export function ExpenseFilterButton({
  filter,
  onClick,
}: {
  filter: ExpenseFilter;
  onClick: () => void;
}) {
  const n = activeFilterCount(filter);
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={n ? `篩選，已設 ${n} 個條件` : "篩選"}
      className={cn(
        "inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors",
        n
          ? "bg-primary/10 text-primary"
          : "text-muted-foreground hover:bg-secondary hover:text-foreground",
      )}
    >
      <SlidersHorizontal className="size-3" />
      篩選
      {n > 0 && (
        <span className="inline-flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-2xs num text-primary-foreground">
          {n}
        </span>
      )}
    </button>
  );
}

function useMemberNames(groupId: string, selfUserId: number | undefined, skip: boolean) {
  const { data } = useGetMembersQuery(groupId, { skip });
  const members = data?.members ?? [];
  const labels = memberLabels(members);
  const name = (id: number) =>
    id === selfUserId ? "你" : (labels.get(id) ?? (data ? "已離開的成員" : "…"));
  return { members, name };
}

/**
 * The conditions in force, one removable chip each, under the list's controls. Names come
 * from the members list, read only when a person is part of the filter.
 */
export function ExpenseFilterChips({
  groupId,
  filter,
  selfUserId,
  onChange,
}: {
  groupId: string;
  filter: ExpenseFilter;
  selfUserId: number | undefined;
  onChange: (filter: ExpenseFilter) => void;
}) {
  const { name } = useMemberNames(
    groupId,
    selfUserId,
    filter.payers.length + filter.sharers.length === 0,
  );
  const chips: Array<{ key: string; label: string; remove: () => void }> = [];
  if (filter.date) {
    chips.push({
      key: "date",
      label: dateFilterLabel(filter.date),
      remove: () => onChange({ ...filter, date: null }),
    });
  }
  for (const id of filter.payers) {
    chips.push({
      key: `payer-${id}`,
      label: `${name(id)} 付`,
      remove: () => onChange({ ...filter, payers: filter.payers.filter((x) => x !== id) }),
    });
  }
  for (const id of filter.sharers) {
    chips.push({
      key: `sharer-${id}`,
      label: `${name(id)} 有分`,
      remove: () => onChange({ ...filter, sharers: filter.sharers.filter((x) => x !== id) }),
    });
  }
  for (const c of filter.currencies) {
    chips.push({
      key: `currency-${c}`,
      label: c,
      remove: () => onChange({ ...filter, currencies: filter.currencies.filter((x) => x !== c) }),
    });
  }
  for (const t of filter.types) {
    chips.push({
      key: `type-${t}`,
      label: RECORD_TYPE_LABEL[t],
      remove: () => onChange({ ...filter, types: filter.types.filter((x) => x !== t) }),
    });
  }
  if (filter.note) {
    chips.push({
      key: "note",
      label: NOTE_FILTER_LABEL[filter.note],
      remove: () => onChange({ ...filter, note: null }),
    });
  }
  if (chips.length === 0) return null;
  return (
    <ul className="mb-2 flex flex-wrap gap-1.5" aria-label="目前的篩選條件">
      {chips.map((c) => (
        <li key={c.key}>
          <button
            type="button"
            onClick={c.remove}
            aria-label={`移除篩選：${c.label}`}
            className="inline-flex items-center gap-1 rounded-lg bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/15"
          >
            {c.label}
            <X className="size-3" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * The line under the chips, shown only while the panel filters something: how many records
 * match and what they add up to. 只看我的 is not named here; its own toggle says it is on.
 */
export function ExpenseFilterSummary({
  summary,
  viewMode,
  onClear,
}: {
  summary: ExpenseListSummary | null | undefined;
  viewMode: ExpenseViewMode;
  onClear: () => void;
}) {
  const parts = summary ? summaryParts(summary, viewMode) : [];
  return (
    <div className="mb-3 flex items-center justify-between gap-2 rounded-lg bg-secondary px-3 py-2">
      <p className="min-w-0 text-xs text-muted-foreground">
        符合 <span className="font-semibold num text-foreground">{summary?.matched ?? "…"}</span> 筆
        {parts.map((p) => (
          <span key={p.label}>
            {" "}
            · {p.label}{" "}
            <span
              className={cn(
                "font-semibold num",
                p.tone === "positive"
                  ? "text-emerald-500"
                  : p.tone === "negative"
                    ? "text-rose-500"
                    : "text-foreground",
              )}
            >
              {p.amount}
            </span>
          </span>
        ))}
      </p>
      <button
        type="button"
        onClick={onClear}
        className="shrink-0 rounded-lg px-1.5 py-0.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
      >
        清除篩選
      </button>
    </div>
  );
}

function Option({
  selected,
  onClick,
  count,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  count?: number;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        "inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-sm transition-colors",
        selected
          ? "border-primary bg-primary/10 font-medium text-primary"
          : "border-input bg-background hover:bg-accent",
      )}
    >
      {children}
      {count !== undefined && (
        <span className="text-xs font-normal num text-muted-foreground">{count}</span>
      )}
    </button>
  );
}

function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <fieldset className="space-y-2">
      <legend className="sect">
        {title}
        {hint && <span className="ml-1 font-normal">{hint}</span>}
      </legend>
      <div className="flex flex-wrap gap-2">{children}</div>
    </fieldset>
  );
}

/**
 * The filter panel. It edits a draft and applies it on 顯示 N 筆, so each tap only refetches
 * the counts, not the list. Each option's count is how many records there would be with it
 * alone picked in its group and every other group as drafted; 只看我的 narrows all of them,
 * and is left alone by 清除全部 (it is its own switch on the list).
 */
export function ExpenseFilterDialog({
  open,
  onOpenChange,
  groupId,
  archiveId,
  filter,
  onlyMine,
  selfUserId,
  photoOf,
  onApply,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groupId: string;
  /** Count one archive's records (封存, issue #210) instead of the current ledger's. */
  archiveId?: number;
  filter: ExpenseFilter;
  onlyMine: boolean;
  selfUserId: number | undefined;
  photoOf: (userId: number) => string | null;
  onApply: (filter: ExpenseFilter) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] max-w-sm overflow-y-auto rounded-2xl">
        {open && (
          <FilterPanel
            groupId={groupId}
            archiveId={archiveId}
            initial={filter}
            onlyMine={onlyMine}
            selfUserId={selfUserId}
            photoOf={photoOf}
            onApply={(f) => {
              onApply(f);
              onOpenChange(false);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function FilterPanel({
  groupId,
  archiveId,
  initial,
  onlyMine,
  selfUserId,
  photoOf,
  onApply,
}: {
  groupId: string;
  archiveId?: number;
  initial: ExpenseFilter;
  onlyMine: boolean;
  selfUserId: number | undefined;
  photoOf: (userId: number) => string | null;
  onApply: (filter: ExpenseFilter) => void;
}) {
  const [draft, setDraft] = useState<ExpenseFilter>(initial);
  const [pickerOpen, setPickerOpen] = useState(false);
  const { members, name } = useMemberNames(groupId, selfUserId, false);
  // The counts of the draft before stay up while the new ones load, so the panel doesn't
  // flash empty on every tap; 顯示 waits for them.
  const {
    data: facets,
    isFetching,
    isError: facetsFailed,
  } = useGetExpenseFacetsQuery({
    groupId,
    archive: archiveId,
    filter: filterQueryString({ filter: draft, involvesMe: onlyMine }),
  });

  const customRange = draft.date?.kind === "range" ? draft.date : null;
  // A custom range with neither end picked filters nothing; it is kept only while picking.
  const toApply: ExpenseFilter =
    customRange && !customRange.from && !customRange.to ? { ...draft, date: null } : draft;
  const showCurrency = (facets?.currenciesUsed.length ?? 0) >= 2 || draft.currencies.length > 0;
  const currencies = [...new Set([...(facets?.currenciesUsed ?? []), ...draft.currencies])];
  // Active members first, in the list's order, then paused ones. Someone no longer in the
  // group is offered only while picked (from a URL), so the pick can still be undone here.
  const people = [
    ...members.filter((m: Member) => m.status === "active"),
    ...members.filter((m: Member) => m.status !== "active"),
  ].map((m) => m.id);
  const peopleFor = (key: "payers" | "sharers") => [
    ...people,
    ...(members.length ? draft[key].filter((id) => !people.includes(id)) : []),
  ];

  const personGroup = (key: "payers" | "sharers", title: string) => (
    <Group title={title} hint="可多選">
      {peopleFor(key).map((id) => (
        <Option
          key={id}
          selected={draft[key].includes(id)}
          onClick={() => setDraft({ ...draft, [key]: toggleValue(draft[key], id) })}
          count={facets?.[key === "payers" ? "payer" : "sharer"][id] ?? (facets ? 0 : undefined)}
        >
          {/* The picture repeats the name; leave it out of the button's name. */}
          <span aria-hidden>
            <Avatar src={photoOf(id)} name={labelOrQ(name(id))} userId={id} size="xs" />
          </span>
          {name(id)}
        </Option>
      ))}
    </Group>
  );

  return (
    <>
      <DialogHeader className="text-left">
        <DialogTitle>篩選紀錄</DialogTitle>
        <DialogDescription>
          同一類選多個是「或」，不同類之間是「而且」。
          {onlyMine && "「只看我的」開著，結果只會有你付或你分的紀錄。"}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-5">
        <Group title="日期">
          <Option
            selected={!draft.date}
            onClick={() => setDraft({ ...draft, date: null })}
            count={facets?.date.all}
          >
            不限
          </Option>
          {DATE_PRESETS.map((p) => (
            <Option
              key={p}
              selected={draft.date?.kind === "preset" && draft.date.preset === p}
              onClick={() => setDraft({ ...draft, date: { kind: "preset", preset: p } })}
              count={facets?.date[p]}
            >
              {DATE_PRESET_LABEL[p]}
            </Option>
          ))}
          <Option
            selected={!!customRange}
            onClick={() => {
              if (!customRange)
                setDraft({ ...draft, date: { kind: "range", from: null, to: null } });
              setPickerOpen(true);
            }}
          >
            自訂
          </Option>
        </Group>
        {customRange && (
          <DateRangePicker
            from={customRange.from ?? undefined}
            to={customRange.to ?? undefined}
            open={pickerOpen}
            onOpenChange={setPickerOpen}
            onChange={(from, to) =>
              setDraft({ ...draft, date: { kind: "range", from: from ?? null, to: to ?? null } })
            }
          />
        )}

        {personGroup("payers", "誰付的")}
        {personGroup("sharers", "誰有分到")}

        {showCurrency && (
          <Group title="幣別" hint="可多選">
            {currencies.map((c) => (
              <Option
                key={c}
                selected={draft.currencies.includes(c)}
                onClick={() => setDraft({ ...draft, currencies: toggleValue(draft.currencies, c) })}
                count={facets?.currency[c] ?? (facets ? 0 : undefined)}
              >
                {c}
              </Option>
            ))}
          </Group>
        )}

        <Group title="類型" hint="可多選">
          {RECORD_TYPES.map((t) => (
            <Option
              key={t}
              selected={draft.types.includes(t)}
              onClick={() => setDraft({ ...draft, types: toggleValue(draft.types, t) })}
              count={facets?.type[t]}
            >
              {RECORD_TYPE_LABEL[t]}
            </Option>
          ))}
        </Group>

        <Group title="備註">
          <Option
            selected={!draft.note}
            onClick={() => setDraft({ ...draft, note: null })}
            count={facets?.note.all}
          >
            不限
          </Option>
          {NOTE_FILTERS.map((v) => (
            <Option
              key={v}
              selected={draft.note === v}
              onClick={() => setDraft({ ...draft, note: v })}
              count={facets?.note[v]}
            >
              {NOTE_FILTER_LABEL[v]}
            </Option>
          ))}
        </Group>
      </div>

      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          className="flex-1"
          onClick={() => setDraft(EMPTY_FILTER)}
          disabled={activeFilterCount(draft) === 0}
        >
          清除全部
        </Button>
        <Button
          type="button"
          className="flex-1"
          onClick={() => onApply(toApply)}
          loading={isFetching}
        >
          {/* After a failed count, the number shown would be the previous draft's. */}
          {facets && !facetsFailed ? `顯示 ${facets.matched} 筆` : "顯示結果"}
        </Button>
      </div>
    </>
  );
}

function labelOrQ(s: string): string {
  return s || "?";
}
