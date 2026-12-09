import { labelUser, type Profile } from "@/lib/label";
import { fmtGrouped, formatMoney } from "@/lib/money";
import { noteMark } from "@/lib/record-notice";
import { escapeHtml, mention } from "@/lib/telegram-html";

/**
 * The text of an expense card, without its panel hint or keyboard. Pure, so the layout
 * is unit-tested and the same lines can be reused wherever an expense is summarised
 * (the card in the group, the private-chat confirmation).
 *
 *   <b>晚餐</b> ✎　小明 付 <b>NT$600</b>    (✎ only when it has a 備註)
 *   ・小明 NT$200
 *   ・阿華 NT$200
 *
 * One person per line, because a long name squeezed into "A、B、C 各 NT$200" wraps into
 * something unreadable. With several payers each line says what that person paid and
 * what their share is, so nobody has to match two lists up.
 */

export type CardPerson = Profile & { id: number; telegramId: number | null };

export type ExpenseCardInput = {
  description: string | null;
  /** 備註: only marked with ✎ after the description, never written out (see `noteMark`). */
  note?: string | null;
  amount: number;
  currency: string;
  /** The amount in the group's settlement currency, when the expense is in another one. */
  converted: { amount: number; currency: string } | null;
  payers: Array<{ user: CardPerson; amount: number }>;
  splits: Array<{ user: CardPerson; amount: number; weight: number }>;
};

function name(u: CardPerson): string {
  return mention(labelUser(u), u.telegramId);
}

function weightOf(weight: number): string {
  return weight !== 1 ? ` ×${fmtGrouped(weight)}` : "";
}

/** `<b>晚餐</b> ✎　小明 付 <b>NT$600</b>（≈ ¥2,800）` */
export function cardHeadline(e: ExpenseCardInput): string {
  const who = e.payers.length > 0 ? e.payers.map((p) => name(p.user)).join("、") : "?";
  const money = `<b>${formatMoney(e.amount, e.currency)}</b>`;
  const fx = e.converted ? `（≈ ${formatMoney(e.converted.amount, e.converted.currency)}）` : "";
  const mark = noteMark(e.note);
  const desc = e.description ? `<b>${escapeHtml(e.description)}</b>${mark}　` : "";
  return `${desc}${who} 付 ${money}${fx}${e.description ? "" : mark}`;
}

/** The per-person lines under the headline. */
export function cardPeopleLines(e: ExpenseCardInput): string[] {
  if (e.splits.length === 0) return ["（沒有人分帳）"];

  // One payer is already named in the headline, so each line only needs the share.
  if (e.payers.length <= 1) {
    return e.splits.map(
      (s) => `・${name(s.user)}${weightOf(s.weight)} ${formatMoney(s.amount, e.currency)}`,
    );
  }

  // Several payers: payers first (in payer order), then everyone else who only owes.
  const share = new Map(e.splits.map((s) => [s.user.id, s]));
  const lines = e.payers.map((p) => {
    const s = share.get(p.user.id);
    const owes = s ? `，分 ${formatMoney(s.amount, e.currency)}` : "";
    return `・${name(p.user)}${weightOf(s?.weight ?? 1)} 付 ${formatMoney(p.amount, e.currency)}${owes}`;
  });
  const paid = new Set(e.payers.map((p) => p.user.id));
  for (const s of e.splits) {
    if (!paid.has(s.user.id)) {
      lines.push(`・${name(s.user)}${weightOf(s.weight)} 分 ${formatMoney(s.amount, e.currency)}`);
    }
  }
  return lines;
}

export function cardBody(e: ExpenseCardInput): string[] {
  return [cardHeadline(e), ...cardPeopleLines(e)];
}
