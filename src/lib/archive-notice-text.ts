import { archivePeriodText } from "@/lib/archive-text";
import { escapeHtml, mention } from "@/lib/telegram-html";

/**
 * The group-chat messages for 封存的帳 (issue #210). Pure, so they are unit-tested directly; the
 * sending is `archive-notice.ts`. The actor is named (and mentioned), as the tombstone names who
 * deleted something, since an archive can't be undone and the chat is where the group sees it.
 */

type Actor = { name: string; telegramId: number | null };

/**
 * 「<b>已封存 48 筆紀錄</b>：東京 2026（03/01–03/12）」, then the period and who archived it,
 * then what that means for the records.
 */
export function formatArchivedNotice(input: {
  actor: Actor;
  name: string;
  count: number;
  fromDay: string;
  toDay: string;
}): string {
  return [
    `<b>已封存 ${input.count} 筆紀錄</b>：${escapeHtml(input.name)}`,
    `${archivePeriodText(input.fromDay, input.toDay)} · ${mention(input.actor.name, input.actor.telegramId)} 封存`,
    "這些紀錄每人都已結清。封存的紀錄不能再修改，換算金額固定在封存當時的匯率。",
  ].join("\n");
}

/** 「小美 把「東京 2026（03/13）」併進「東京 2026（03/01–03/12）」」 over the merged archive's size and period. */
export function formatArchivesMergedNotice(input: {
  actor: Actor;
  fromName: string;
  intoName: string;
  count: number;
  fromDay: string;
  toDay: string;
}): string {
  return [
    `${mention(input.actor.name, input.actor.telegramId)} 把「${escapeHtml(input.fromName)}」併進「${escapeHtml(input.intoName)}」`,
    `現在共 ${input.count} 筆 · ${archivePeriodText(input.fromDay, input.toDay)}`,
  ].join("\n");
}
