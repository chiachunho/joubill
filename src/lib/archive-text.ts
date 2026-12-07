import { ARCHIVE_NAME_MAX } from "@/lib/zod";

/**
 * Wording for 封存的帳 (issue #210), shared by the archive dialog, the list, the detail page
 * and the stats / export pickers, so an archive reads the same everywhere.
 */

/** 「支出 41 · 還款 5 · 退稅 2」, leaving out kinds there are none of. */
export function archiveCountsText(counts: {
  expense: number;
  settlement: number;
  refund: number;
}): string {
  const parts = [
    counts.expense > 0 ? `支出 ${counts.expense}` : null,
    counts.settlement > 0 ? `還款 ${counts.settlement}` : null,
    counts.refund > 0 ? `退稅 ${counts.refund}` : null,
  ].filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join(" · ") : "0 筆";
}

/**
 * 「2026/03/01 – 03/12」: the end drops the year when it is the same as the start's
 * (「2025/12/28 – 2026/01/03」 keeps both), and one day when both ends are the same.
 */
export function archivePeriodText(from: string, to: string): string {
  const fmt = (d: string) => d.replaceAll("-", "/");
  if (from === to) return fmt(from);
  const end = from.slice(0, 4) === to.slice(0, 4) ? fmt(to.slice(5)) : fmt(to);
  return `${fmt(from)} – ${end}`;
}

/**
 * The name an archive gets when none is typed: the group's name and the period,
 * 「東京 2026（03/01–03/12）」, with years only when the period crosses one.
 */
export function defaultArchiveName(groupTitle: string, period: { from: string; to: string }) {
  const sameYear = period.from.slice(0, 4) === period.to.slice(0, 4);
  const fmt = (d: string) => (sameYear ? d.slice(5) : d).replaceAll("-", "/");
  const range =
    period.from === period.to ? fmt(period.from) : `${fmt(period.from)}–${fmt(period.to)}`;
  const suffix = `（${range}）`;
  // A chat's title can be longer than an archive name may be, so the title gives way: the
  // name must still pass `archiveNameSchema` when it is prefilled and sent back.
  // Counted in UTF-16 units, as zod's max and the input's maxLength count, dropping whole
  // characters so an emoji is never cut in half.
  const title = groupTitle.trim();
  if (title.length + suffix.length <= ARCHIVE_NAME_MAX) return `${title}${suffix}`;
  const chars = Array.from(title);
  while (chars.length > 0 && chars.join("").length + 1 + suffix.length > ARCHIVE_NAME_MAX)
    chars.pop();
  return `${chars.join("").trimEnd()}…${suffix}`;
}

type ArchiveLine = {
  recordCount: number;
  fromDay: string;
  toDay: string;
  settlementCurrency: string;
};

/** An archive's line in 已封存的帳: 「48 筆 · 2026/03/01 – 03/12 · TWD」, always with its currency. */
export function archiveSubline(archive: ArchiveLine): string {
  return [
    `${archive.recordCount} 筆`,
    archivePeriodText(archive.fromDay, archive.toDay),
    archive.settlementCurrency,
  ].join(" · ");
}

/**
 * An archive's line in a picker (統計, 匯出, 合併): 「2026/03/01 – 03/12 · 48 筆」, with its
 * currency only when it differs from the group's (or the other archive's).
 */
export function archivePickerSubline(archive: ArchiveLine, currency: string): string {
  const parts = [archivePeriodText(archive.fromDay, archive.toDay), `${archive.recordCount} 筆`];
  if (archive.settlementCurrency !== currency) parts.push(archive.settlementCurrency);
  return parts.join(" · ");
}
