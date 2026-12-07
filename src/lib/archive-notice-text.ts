import { archivePeriodText } from "@/lib/archive-text";
import { escapeHtml } from "@/lib/telegram-html";

/**
 * The group-chat messages for 封存的帳 (issue #210). Pure, so they are unit-tested directly; the
 * sending is `archive-notice.ts`. The actor is named, as the tombstone names who deleted
 * something, since an archive can't be undone and the chat is where the group sees it happen.
 */

/** 「小明 封存了 48 筆紀錄：東京之旅（2026/03/01 – 2026/05/31）」 and what that means. */
export function formatArchivedNotice(input: {
  actorName: string;
  name: string;
  count: number;
  fromDay: string;
  toDay: string;
}): string {
  const period = archivePeriodText(input.fromDay, input.toDay);
  const title =
    input.name === period
      ? `「${escapeHtml(input.name)}」`
      : `「${escapeHtml(input.name)}」（${period}）`;
  return [
    `<b>${escapeHtml(input.actorName)}</b> 封存了 ${input.count} 筆紀錄：${title}`,
    "<i>這些紀錄不再算進餘額和統計，在 App 的「已封存的帳」可以查看，但不能再修改。</i>",
  ].join("\n");
}

/** 「小明 把「沖繩」合併進「東京之旅」，共 51 筆紀錄」. */
export function formatArchivesMergedNotice(input: {
  actorName: string;
  fromName: string;
  intoName: string;
  count: number;
}): string {
  return `<b>${escapeHtml(input.actorName)}</b> 把「${escapeHtml(input.fromName)}」合併進「${escapeHtml(input.intoName)}」，共 ${input.count} 筆紀錄`;
}
