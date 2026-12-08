import { archivePeriodText } from "@/lib/archive-text";
import { escapeHtml, mention } from "@/lib/telegram-html";

/**
 * The group-chat messages for 封存的帳 (issue #210). Pure, so they are unit-tested directly; the
 * sending is `archive-notice.ts`. The actor is named (and mentioned), as the tombstone names who
 * deleted something, since an archive can't be undone and the chat is where the group sees it.
 */

type Actor = { name: string; telegramId: number | null };

/**
 * 「小明 封存了 <b>48 筆</b>：東京 2026（03/01–03/12）」. One line on purpose: the period is on the
 * archive page behind the button, and what archiving means (settled, read-only, frozen rates) is
 * on each moved card and on /help/archives, not repeated in the chat.
 */
export function formatArchivedNotice(input: { actor: Actor; name: string; count: number }): string {
  return `${mention(input.actor.name, input.actor.telegramId)} 封存了 <b>${input.count} 筆</b>：${escapeHtml(input.name)}`;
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
