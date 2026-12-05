/**
 * The unsaved state of the 貨幣與匯率 page (issues #195 / #196): the custom-rate list as typed,
 * and the requests one 儲存 sends. Pure, so the decisions that fail silently (what counts as
 * a change, which records are locked) are unit-tested rather than left to the component.
 */

import type { RateRow } from "@/lib/api-types";

/**
 * What to do with the records a group rate change reaches (issue #208), chosen per currency in
 * 「舊紀錄要用哪個匯率」 and sent as `existing`:
 * - `keep`: records without a rate of their own are pinned at their current rate (a lock), so
 *   only records made from now on use the new one;
 * - `auto`: they follow the new rate; records with a rate of their own are left alone;
 * - `all`: every record follows it: rates of their own are cleared too.
 */
export const EXISTING_CHOICES = ["keep", "auto", "all"] as const;
export type ExistingChoice = (typeof EXISTING_CHOICES)[number];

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
  /**
   * Added by switching to 保留各幣別 (issue #201): a currency in use with no rate yet. Its field
   * starts empty with today's market rate as the placeholder, and an empty one is left for the
   * save to fill at that rate.
   */
  auto?: boolean;
};

/**
 * The rows a switch to 保留各幣別 adds: one per currency the preview says will get today's
 * market rate (`newRates`), unless the list already has a row for it.
 */
export function autoRows(
  rows: DraftRow[],
  newRates: Array<{ base: string; quote: string; rate: number }>,
  settlementCurrency: string,
): DraftRow[] {
  const listed = new Set(rows.map((r) => r.base));
  return newRates
    .filter((r) => r.quote === settlementCurrency && !listed.has(r.base))
    .map((r) => ({
      key: `auto-${r.base}`,
      base: r.base,
      input: "",
      saved: null,
      removed: false,
      fallback: fmtRate(r.rate),
      auto: true,
    }));
}

/**
 * The `rates` a switch to 保留各幣別 sends with `PATCH …/settings`: every rate the list would
 * write, except an added row left empty, which the server fills at today's market rate itself.
 */
export function switchRates(
  rows: DraftRow[],
  changes: RateChange[],
): Array<{ base: string; rate: number }> {
  const leftEmpty = new Set(
    rows.filter((r) => r.auto && !r.removed && r.input.trim() === "").map((r) => r.base),
  );
  return changes.flatMap((c) =>
    c.kind === "put" && !leftEmpty.has(c.base) ? [{ base: c.base, rate: c.rate }] : [],
  );
}

/**
 * The rates a switch back to 合併換算 keeps (issue #208), sent as the PATCH's `rates`: every
 * row not struck through, as the field shows it (typed, else its fallback). The server deletes
 * every other group rate, so those currencies go back to each record's own day's market rate.
 */
export function keptRates(rows: DraftRow[]): Array<{ base: string; rate: number }> {
  return rows.flatMap((r) => {
    if (r.removed || r.base === "") return [];
    const rate = parseRate(r.input.trim() === "" ? (r.fallback ?? "") : r.input);
    return rate === null ? [] : [{ base: r.base, rate }];
  });
}

/**
 * The list as a switch of 結算方式 leaves it (issue #208). Back to 合併換算 every saved rate
 * starts struck through, to be kept only with 復原; back to the saved mode they all return.
 */
export function rowsForModeSwitch(rows: DraftRow[], backToMerged: boolean): DraftRow[] {
  return rows.map((r) => (r.saved ? { ...r, removed: backToMerged } : r));
}

/**
 * The rate each listed currency will use, as the field shows it (typed, else its fallback),
 * for the preview's `?`: 「過去的 JPY 紀錄都改用 0.2087 換算」.
 */
export function listedRates(rows: DraftRow[]): Array<{ base: string; rate: string }> {
  return rows.flatMap((r) => {
    if (r.removed || r.base === "") return [];
    const rate = parseRate(r.input.trim() === "" ? (r.fallback ?? "") : r.input);
    return rate === null ? [] : [{ base: r.base, rate: fmtRate(rate) }];
  });
}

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

/** A changed currency's old records (issue #208): those with no rate of their own, and those with one. */
export type OldRecordCounts = { auto: number; pinned: number };

/**
 * The choices 「舊紀錄要用哪個匯率」 offers for one currency, in order. All three only when it has
 * both kinds; with one kind 「沒填匯率的改用」 and 「全部改用」 are the same thing, so only
 * 「維持」 and 「全部改用」; with no old records, nothing is asked.
 */
export function existingOptions(c: OldRecordCounts): ExistingChoice[] {
  if (c.auto > 0 && c.pinned > 0) return ["keep", "auto", "all"];
  if (c.auto + c.pinned > 0) return ["keep", "all"];
  return [];
}

/** The option shown as picked: `auto` reads as 「全部改用」 where the two are the same. */
export function shownChoice(choice: ExistingChoice, c: OldRecordCounts): ExistingChoice {
  return existingOptions(c).includes(choice) ? choice : choice === "auto" ? "all" : "keep";
}

/**
 * What a change sends as `existing`. `auto` whenever nothing is asked: every record is being
 * re-converted anyway (a new 結算貨幣 or 結算方式, or 保留各幣別, where the server takes only
 * `auto`), or the counts aren't known. Otherwise the pick, narrowed to what it does: 「維持」 with
 * no record to pin, or 「全部改用」 with no rate to clear, is plain `auto` (an empty lock would
 * still log a 鎖定了匯率 event).
 */
export function existingToSend(opts: {
  choice: ExistingChoice;
  counts: OldRecordCounts | undefined;
  rewritesAll: boolean;
}): ExistingChoice {
  const { counts, rewritesAll } = opts;
  if (rewritesAll || !counts) return "auto";
  // What the box shows as picked, so a pick made before the counts changed sends what it reads.
  const choice = shownChoice(opts.choice, counts);
  if (choice === "keep") return counts.auto > 0 ? "keep" : "auto";
  if (choice === "all") return counts.pinned > 0 ? "all" : "auto";
  return "auto";
}

/**
 * One option of 「舊紀錄要用哪個匯率」: its label and the grey line saying what it does
 * (issue #208). The box never says 鎖定; each option names its result.
 */
export function existingOptionText(
  change: RateChange,
  c: OldRecordCounts,
  choice: ExistingChoice,
): { label: string; hint: string } {
  const target = change.kind === "put" ? ` ${fmtRate(change.rate)}` : "當天市場匯率";
  const total = c.auto + c.pinned;
  switch (choice) {
    case "keep":
      return {
        label: "維持現在的匯率",
        hint:
          c.auto === 0
            ? `${c.pinned} 筆都是自己填的匯率，照舊。`
            : `沒填匯率的 ${c.auto} 筆固定在現在的匯率，之後再改 ${change.base} 匯率也不會跟著變。`,
      };
    case "auto":
      return {
        label: `沒填匯率的 ${c.auto} 筆改用${target}`,
        hint: `自己填過匯率的 ${c.pinned} 筆照舊。`,
      };
    case "all":
      return {
        label: `全部 ${total} 筆改用${target}`,
        hint:
          c.pinned > 0
            ? `${c.pinned} 筆自己填的匯率會清掉，動態紀錄查得到原本的數字。`
            : change.kind === "put"
              ? `之後再改 ${change.base} 匯率，也會跟著變。`
              : "每筆照它那天的市場匯率換算。",
      };
  }
}

/** The heading of one currency's options: 「JPY 改成 0.22」 or 「JPY 刪除自訂匯率」. */
export function existingLegend(change: RateChange): string {
  return change.kind === "put"
    ? `${change.base} 改成 ${fmtRate(change.rate)}`
    : `${change.base} 刪除自訂匯率`;
}

/**
 * The grey line under 結算貨幣 once another currency is picked, in place of the confirmation
 * dialog that used to ask (issue #195): what saving a new settlement currency does to the ledger.
 */
export function settlementCurrencyChangeHint(
  from: string,
  to: string,
  mode: "merged" | "per_currency" = "merged",
  /** Records with a rate of their own, which the save clears (issue #208); unknown = none said. */
  pinned = 0,
): string {
  const cleared =
    pinned > 0 ? `${pinned} 筆紀錄自己填的匯率會清除，動態紀錄查得到原本的數字；` : "";
  // Under 保留各幣別 the save resets every foreign currency in use to one group rate at today's
  // market rate (`planSettlementChange`), instead of leaving records on per-day market rates.
  if (mode === "per_currency") {
    return `儲存後整本帳改換算成 ${to}：換成 ${from} 的自訂匯率會刪除，${cleared}用過的外幣都改用今天的市場匯率當新的匯率（存了之後可以在下面改）。`;
  }
  return `儲存後整本帳改換算成 ${to}：換成 ${from} 的自訂匯率會刪除，${cleared}都改用紀錄當天的市場匯率。`;
}

/**
 * What the settlement currency is for, beside the 結算貨幣 select on 建立群組 and 貨幣與匯率
 * (issue #201): short, because what a change does is written next to it when it happens.
 */
export const SETTLEMENT_CURRENCY_PURPOSE = "大家最後用來還錢的貨幣";
