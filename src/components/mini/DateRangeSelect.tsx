"use client";

import { Calendar as CalendarIcon } from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { dayToLocalDate, localDateToDay } from "@/lib/day";
import type { StatsRangeKey } from "@/lib/stats-core";

export type StatsRangeValue = {
  key: StatsRangeKey;
  /** "YYYY-MM-DD", only meaningful (and only both set once picked) when key === "custom". */
  from?: string;
  to?: string;
};

/** Single source of truth for range labels — also imported by the stats
 *  pages for their "· 6 個月" badges, so a rename can't drift between the
 *  dropdown text and the chart headers. */
export const RANGE_LABELS: Record<StatsRangeKey, string> = {
  "1m": "1 個月",
  "3m": "3 個月",
  "6m": "6 個月",
  "1y": "1 年",
  all: "全部",
  custom: "自訂區間",
};

const PRESET_KEYS: Array<Exclude<StatsRangeKey, "custom">> = ["1m", "3m", "6m", "1y", "all"];

type Props = {
  value: StatsRangeValue;
  onChange: (value: StatsRangeValue) => void;
};

/** Range dropdown for the stats page: four presets plus a custom from/to
 *  picker. Shared by /mini and /app so the two hand-maintained page copies
 *  don't drift on how a range is represented. */
export function DateRangeSelect({ value, onChange }: Props) {
  const [open, setOpen] = useState(false);
  // Picking 自訂區間 opens the calendar, but only once the dropdown has closed: the
  // dropdown hands focus back to its trigger as it closes, which is outside the calendar
  // and would close it the moment it opened.
  const openOnClose = useRef(false);

  return (
    <div className="space-y-2">
      <Select
        value={value.key}
        onValueChange={(key) => {
          if (key === "custom") {
            onChange({ key: "custom", from: value.from, to: value.to });
            openOnClose.current = true;
          } else {
            onChange({ key: key as StatsRangeKey });
          }
        }}
      >
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent
          onCloseAutoFocus={(e) => {
            if (!openOnClose.current) return;
            openOnClose.current = false;
            e.preventDefault();
            setOpen(true);
          }}
        >
          {PRESET_KEYS.map((key) => (
            <SelectItem key={key} value={key}>
              {RANGE_LABELS[key]}
            </SelectItem>
          ))}
          <SelectItem value="custom">{RANGE_LABELS.custom}</SelectItem>
        </SelectContent>
      </Select>

      {value.key === "custom" && (
        <DateRangePicker
          from={value.from}
          to={value.to}
          open={open}
          onOpenChange={setOpen}
          onChange={(from, to) => onChange({ key: "custom", from, to })}
        />
      )}
    </div>
  );
}

/**
 * The from/to calendar behind the 自訂區間 option, on its own so the beancount export's
 * custom range picks days the same way the stats page does. Days are local "YYYY-MM-DD";
 * send them as they are (`customRangeToQuery`).
 */
export function DateRangePicker({
  from,
  to,
  open,
  onOpenChange,
  onChange,
}: {
  from?: string;
  to?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (from: string | undefined, to: string | undefined) => void;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          // Reads like the select above it: an input's size (text-base on a phone, sm from md up).
          className="h-9 w-full justify-start text-base font-normal md:text-sm"
        >
          <CalendarIcon className="size-3.5" />
          {from && to ? `${from} ~ ${to}` : "選擇日期範圍"}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        ref={contentRef}
        className="w-auto p-0"
        align="start"
        // Put keyboard focus on a day: the picked start, else today. Not DayPicker's
        // initialFocus, which focuses during its own mount, before the popover's focus scope
        // is in place; inside a dialog the dialog's trap then pulled focus back and the
        // popover closed the moment it opened. This runs once the scope is set up.
        onOpenAutoFocus={(e) => {
          const day = contentRef.current?.querySelector<HTMLElement>(
            '[aria-selected="true"], .day-today:not(.day-outside)',
          );
          if (!day) return;
          e.preventDefault();
          day.focus();
        }}
      >
        <Calendar
          mode="range"
          selected={{
            from: from ? dayToLocalDate(from) : undefined,
            to: to ? dayToLocalDate(to) : undefined,
          }}
          onSelect={(range) => {
            onChange(
              range?.from ? localDateToDay(range.from) : undefined,
              range?.to ? localDateToDay(range.to) : undefined,
            );
            if (range?.from && range?.to) onOpenChange(false);
          }}
          numberOfMonths={1}
        />
      </PopoverContent>
    </Popover>
  );
}
