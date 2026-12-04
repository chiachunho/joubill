/**
 * The unsaved state of the 貨幣與匯率 page (issues #195 / #196): the custom-rate list as typed,
 * and the requests one 儲存 sends. Pure, so the decisions that fail silently (what counts as
 * a change, which records are locked) are unit-tested rather than left to the component.
 */

import type { RateRow } from "@/lib/api-types";

export type DraftRow = {
  /** Stable React key: the saved rate's id, or a counter for a row added on this page. */
  key: string;
  /** "" for an added row whose currency hasn't been picked yet. */
  base: string;
  /** What the rate field holds, as typed. */
  input: string;
  /** The saved rate this row shows, or null for a row added on this page. */
  saved: { base: string; rate: number } | null;
  /** Struck through, deleted on 儲存 unless 復原 is pressed first. Only a saved row can be. */
  removed: boolean;
  /** Today's market rate as the field shows it, once known: what an empty field stands for. */
  fallback?: string;
};

/**
 * A rate for display, such as a market rate offered as the field's fallback: 8 significant
 * digits, so a small rate (1 KRW ≈ 0.00054 GBP) keeps its precision instead of being cut at a
 * fixed number of decimals. 0.2200000000 → "0.22".
 */
export function fmtRate(rate: number): string {
  return String(parseFloat(rate.toPrecision(8)));
}

/** The largest rate `PUT /api/groups/[id]/rates` accepts. */
export const MAX_RATE = 1_000_000_000;

/** A positive number the server will accept, typed in the field, else null. */
export function parseRate(input: string): number | null {
  const trimmed = input.trim();
  if (trimmed === "") return null;
  const value = Number(trimmed);
  return Number.isFinite(value) && value > 0 && value <= MAX_RATE ? value : null;
}

/**
 * The rows for the list: the saved rates that convert into `currency`. A rate quoted in any
 * other currency is not shown; saving a new settlement currency deletes those (issue #195).
 */
export function rowsFromRates(rates: RateRow[], currency: string): DraftRow[] {
  return rates
    .filter((r) => r.quote === currency)
    .map((r) => ({
      key: `saved-${r.id}`,
      base: r.base,
      // The stored number exactly, not rounded for display: `planRateChanges` compares the
      // field with `saved.rate`, so a rounded copy would read as a change and be saved back.
      input: String(r.rate),
      saved: { base: r.base, rate: r.rate },
      removed: false,
    }));
}

/** A rate change 儲存 will send: a PUT for a changed or added rate, a DELETE for a removed one. */
export type RateChange =
  { kind: "put"; base: string; rate: number } | { kind: "delete"; base: string; savedRate: number };

/**
 * What 儲存 sends for these rows. An added row with no currency picked yet is nothing to send.
 * A saved row whose field reads the same number as before is unchanged, however it was typed.
 * `invalid` is set when a row would send a rate that isn't a positive number, which keeps
 * 儲存 disabled rather than sending something the server refuses.
 */
export function planRateChanges(rows: DraftRow[]): { changes: RateChange[]; invalid: boolean } {
  const changes: RateChange[] = [];
  let invalid = false;
  for (const row of rows) {
    if (row.removed) {
      if (row.saved) {
        changes.push({ kind: "delete", base: row.saved.base, savedRate: row.saved.rate });
      }
      continue;
    }
    if (row.base === "") continue;
    // An empty field is filled with today's market rate when it is left; 儲存 counts as leaving.
    const rate = parseRate(row.input.trim() === "" ? (row.fallback ?? "") : row.input);
    if (rate === null) {
      invalid = true;
      continue;
    }
    if (row.saved && row.saved.base === row.base && rate === row.saved.rate) continue;
    changes.push({ kind: "put", base: row.base, rate });
  }
  return { changes, invalid };
}

/** The currencies an added row may pick: not the settlement currency, and not one already listed. */
export function pickableCurrencies(
  all: readonly string[],
  rows: DraftRow[],
  settlementCurrency: string,
  ownBase: string,
): string[] {
  const taken = new Set(rows.map((r) => r.base).filter((b) => b !== "" && b !== ownBase));
  return all.filter((c) => c !== settlementCurrency && !taken.has(c));
}

/**
 * One line of the 「這些改動會碰到舊紀錄」 box: 「JPY 的 9 筆也改用 0.22」, or for a deleted rate
 * 「KRW 的 2 筆也改回市場匯率」.
 */
export function impactLabel(change: RateChange, count: number): string {
  return change.kind === "put"
    ? `${change.base} 的 ${count} 筆也改用 ${fmtRate(change.rate)}`
    : `${change.base} 的 ${count} 筆也改回市場匯率`;
}

/**
 * Whether a change locks the existing records at their current rate (`lockExisting: true` /
 * `?lock=1`). The box's checkbox reads "also apply to the old records", unticked by default,
 * so an unticked box keeps old records where they are. With no record affected there is
 * nothing to lock (and a lock would log an empty 鎖定了匯率 event); with a new settlement currency
 * being saved there is nothing to keep, since every record is re-converted into it anyway.
 */
export function locksExisting(opts: {
  applyToOld: boolean;
  affected: number;
  currencyChanging: boolean;
}): boolean {
  if (opts.currencyChanging || opts.affected === 0) return false;
  return !opts.applyToOld;
}

/**
 * The grey line under 結算貨幣 once another currency is picked, in place of the confirmation
 * dialog that used to ask (issue #195): what saving a new settlement currency does to the ledger.
 */
export function settlementCurrencyChangeHint(from: string, to: string): string {
  return `儲存後整本帳改換算成 ${to}：換成 ${from} 的自訂匯率會刪除，紀錄上自己填的匯率暫停使用（改回 ${from} 時恢復），都改用紀錄當天的市場匯率。`;
}

/**
 * What the settlement currency is for, under the 結算貨幣 select on 建立群組 and 貨幣與匯率: pick
 * the currency the group will settle up in, so it never needs changing (a change re-converts
 * the whole ledger at market rates and deletes the custom rates quoted in the old one).
 */
export const SETTLEMENT_CURRENCY_PURPOSE =
  "選大家最後要用來還錢的貨幣，例如出國玩、回國用台幣結清就選 TWD。餘額和「怎麼還」都用它計算；之後再改，整本帳會用市場匯率重新換算。";
