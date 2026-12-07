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

/** 「2026/03/01 – 2026/05/31」, or one day when both ends are the same. */
export function archivePeriodText(from: string, to: string): string {
  const fmt = (d: string) => d.replaceAll("-", "/");
  return from === to ? fmt(from) : `${fmt(from)} – ${fmt(to)}`;
}

/**
 * An archive's one-line description under its name in a list or picker:
 * 「48 筆 · 2026/03/01 – 2026/05/31」, with its currency when it differs from the group's.
 */
export function archiveSubline(
  archive: { recordCount: number; fromDay: string; toDay: string; settlementCurrency: string },
  groupCurrency?: string,
): string {
  const parts = [`${archive.recordCount} 筆`, archivePeriodText(archive.fromDay, archive.toDay)];
  if (groupCurrency === undefined || archive.settlementCurrency !== groupCurrency) {
    parts.push(archive.settlementCurrency);
  }
  return parts.join(" · ");
}
