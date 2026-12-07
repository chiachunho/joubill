import { monthLabel } from "@/lib/format";

/**
 * A month in which any one day has more loaded records than this is listed one day at a
 * time; otherwise it stays a single month with the day beside each amount. A trip day of
 * twelve records reads badly as "18 日 / 18 日 / 18 日 …", while splitting a quiet month
 * into one-row days would only add headings. The whole month splits, not just the busy
 * day, so its headings never go month, day, month.
 */
export const DAY_SECTION_THRESHOLD = 5;

export interface RecordSection<T> {
  /** Unique within the list: `2026-11` for a month, `2026-11-26` for a day. */
  key: string;
  /** `2026/11`, or `2026/11/26`. */
  label: string;
  /** True when the section is one day, so its rows need not repeat the date. */
  byDay: boolean;
  records: T[];
}

/**
 * Groups records (already newest first) into month sections, splitting a month into day
 * sections when one of its days holds more than `threshold` records. Counts only what is
 * loaded, so a month can switch to days as further pages arrive.
 */
export function recordSections<T extends { spentAt: string }>(
  records: readonly T[],
  threshold = DAY_SECTION_THRESHOLD,
): RecordSection<T>[] {
  const months = new Map<string, T[]>();
  for (const r of records) {
    const m = r.spentAt.slice(0, 7);
    const list = months.get(m);
    if (list) list.push(r);
    else months.set(m, [r]);
  }
  const sections: RecordSection<T>[] = [];
  for (const [month, list] of months) {
    const days = new Map<string, T[]>();
    for (const r of list) {
      const d = days.get(r.spentAt);
      if (d) d.push(r);
      else days.set(r.spentAt, [r]);
    }
    const busiest = Math.max(...Array.from(days.values(), (d) => d.length));
    if (busiest <= threshold) {
      sections.push({
        key: month,
        label: monthLabel(list[0].spentAt),
        byDay: false,
        records: list,
      });
      continue;
    }
    for (const [day, dayList] of days) {
      sections.push({
        key: day,
        label: `${monthLabel(day)}/${day.slice(8, 10)}`,
        byDay: true,
        records: dayList,
      });
    }
  }
  return sections;
}
