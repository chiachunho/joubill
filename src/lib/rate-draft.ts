/**
 * The unsaved state of the 貨幣與匯率 page (issues #195 / #196): the custom-rate list as typed,
 * and the requests one 儲存 sends. Pure, so the decisions that fail silently (what counts as
 * a change, which records are locked) are unit-tested rather than left to the component.
 */

import type { RateRow } from "@/lib/api-types";

/**
 * The older single value for what a group rate change does to the old records (issue #208), still
 * taken by `PUT` / `DELETE …/rates` as `existing` (the page sends `followers` / `pinned`, see
 * `OldRecordChoices`):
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
 * row not struck through, as the field shows it (typed, else its fallback). The list stays as
 * it was on the switch, so a rate is deleted only when its row is struck; the server deletes
 * every group rate not sent, and 「舊紀錄要用哪個匯率」 says what the old records then use.
 */
export function keptRates(rows: DraftRow[]): Array<{ base: string; rate: number }> {
  return rows.flatMap((r) => {
    if (r.removed || r.base === "") return [];
    const rate = parseRate(r.input.trim() === "" ? (r.fallback ?? "") : r.input);
    return rate === null ? [] : [{ base: r.base, rate }];
  });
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

/** A currency's old records (issue #208): those with no rate of their own, and those with one. */
export type OldRecordCounts = { auto: number; pinned: number };

/**
 * 「舊紀錄要用哪個匯率」 for one currency: what its records use now and what they would follow
 * after the save. `from` is the rate the records without a rate of their own use now (the group
 * rate; null = each one's own day's market rate); `to` the one they would follow after the save
 * (the new group rate; null = market). `switchBack`: the save also switches 保留各幣別 back to
 * 合併換算, where the records' own rates are paused now and the choice is whether they come back.
 */
export type OldRateQuestion = {
  base: string;
  from: number | null;
  to: number | null;
  switchBack: boolean;
};

/** One of the two groups of old records, and its choice: keep converting as now, or change. */
export const OLD_RECORD_CHOICES = ["keep", "change"] as const;
export type OldRecordChoice = (typeof OLD_RECORD_CHOICES)[number];
export type OldRecordChoices = { followers: OldRecordChoice; pinned: OldRecordChoice };

/** Nothing picked yet: both groups keep what they convert at now, so no balance moves. */
export const DEFAULT_OLD_RECORD_CHOICES: OldRecordChoices = { followers: "keep", pinned: "keep" };

/**
 * The older single `existing` value, still taken by `PUT` / `DELETE …/rates`: `keep` = nothing
 * changes, `auto` = only the followers follow, `all` = both groups follow (pins cleared).
 */
export function choicesFromExisting(existing: ExistingChoice): OldRecordChoices {
  return {
    followers: existing === "keep" ? "keep" : "change",
    pinned: existing === "all" ? "change" : "keep",
  };
}

/** Whether the rate the followers use stays the same (only on a switch back, with the rate kept). */
function sameRate(q: OldRateQuestion): boolean {
  return q.from === q.to;
}

/** Which of the two groups are asked about: a group with no records, or nothing to change, isn't. */
export function askedGroups(
  q: OldRateQuestion,
  c: OldRecordCounts,
): { followers: boolean; pinned: boolean } {
  return { followers: c.auto > 0 && !sameRate(q), pinned: c.pinned > 0 };
}

/**
 * The questions for a save under 合併換算: one per changed rate. `from` is the saved rate
 * (a new row has none: its records use the market rate now).
 */
export function questionsForChanges(changes: RateChange[], rows: DraftRow[]): OldRateQuestion[] {
  return changes.map((c) => {
    if (c.kind === "delete")
      return { base: c.base, from: c.savedRate, to: null, switchBack: false };
    const saved = rows.find((r) => r.base === c.base && r.saved?.base === c.base)?.saved;
    return { base: c.base, from: saved?.rate ?? null, to: c.rate, switchBack: false };
  });
}

/**
 * The questions for a switch from 保留各幣別 back to 合併換算 (issue #208): one per foreign
 * currency the group has records in. `from` is its saved rate (what every record uses now), `to`
 * the rate the list keeps for it (none when struck or missing: the market rate).
 */
export function questionsForSwitchBack(args: {
  rows: DraftRow[];
  recordCounts: Record<string, number>;
  settlementCurrency: string;
}): OldRateQuestion[] {
  const { rows, recordCounts, settlementCurrency } = args;
  return Object.entries(recordCounts)
    .filter(([c, n]) => c !== settlementCurrency && n > 0)
    .map(([base]) => base)
    .sort()
    .map((base) => {
      const row = rows.find((r) => r.base === base);
      const kept = row && !row.removed ? keptRates([row])[0]?.rate : undefined;
      return { base, from: row?.saved?.rate ?? null, to: kept ?? null, switchBack: true };
    });
}

/**
 * What the save sends for one question: the pick, narrowed to what it does, so an empty lock or
 * an empty clear (which would still log an event) is never asked for. A group nobody was asked
 * about follows the save's own rule: under 合併換算 the followers follow and the pinned stay; on
 * a switch back both follow (the pinned get their own rate back).
 */
export function oldRecordsToSend(
  q: OldRateQuestion,
  c: OldRecordCounts,
  picked: OldRecordChoices,
): OldRecordChoices {
  const asked = askedGroups(q, c);
  return {
    followers: asked.followers ? picked.followers : "change",
    pinned: asked.pinned ? picked.pinned : q.switchBack ? "change" : "keep",
  };
}

/** The heading of one currency's questions: 「JPY 0.21 → 0.22」, 「KRW 刪除自訂匯率 0.024」. */
export function questionLegend(q: OldRateQuestion): string {
  const { base, from, to } = q;
  if (from === null && to === null) return `${base} 當天市場匯率`;
  if (sameRate(q)) return `${base} ${fmtRate(from!)} 留著`;
  if (to === null) return `${base} 刪除自訂匯率 ${fmtRate(from!)}`;
  if (from === null) return `${base} 當天市場匯率 → ${fmtRate(to)}`;
  return `${base} ${fmtRate(from)} → ${fmtRate(to)}`;
}

/** The title of a group: 「跟著群組匯率的」 / 「用市場匯率的」 / 「自己填過匯率的」. */
export function groupTitle(q: OldRateQuestion, group: "followers" | "pinned"): string {
  if (group === "pinned")
    return q.switchBack ? "自己填過匯率的（保留各幣別時暫停）" : "自己填過匯率的";
  return q.from === null ? "用市場匯率的" : "跟著群組匯率的";
}

/**
 * One option of a group (issue #208): its label and the grey line saying what it does. Every
 * group defaults to keeping (「固定在」 / 「保留」), which keeps each record converting at what it uses now.
 */
export function oldRecordOptionText(
  q: OldRateQuestion,
  c: OldRecordCounts,
  group: "followers" | "pinned",
  choice: OldRecordChoice,
): { label: string; hint?: string } {
  const now = q.from === null ? "各自那天的市場匯率" : fmtRate(q.from);
  const target = q.to === null ? "當天市場匯率" : fmtRate(q.to);
  if (group === "followers") {
    if (choice === "keep") {
      return {
        label: `固定在${q.from === null ? "" : " "}${now}`,
        hint:
          q.from === null
            ? `每筆記下它那天的市場匯率，之後再改 ${q.base} 匯率也不會跟著變。`
            : `之後再改 ${q.base} 匯率，這 ${c.auto} 筆也不會跟著變。`,
      };
    }
    return {
      label: `改用${q.to === null ? "" : " "}${target}`,
      hint:
        q.to === null ? "每筆照它那天的市場匯率換算。" : `之後再改 ${q.base} 匯率，會繼續跟著變。`,
    };
  }
  if (!q.switchBack) {
    return choice === "keep"
      ? { label: "保留紀錄上的匯率" }
      : {
          label: `改用${q.to === null ? "" : " "}${target}`,
          hint: "紀錄上的匯率會清掉，動態紀錄查得到原本的數字。",
        };
  }
  if (choice === "change") {
    return { label: "恢復紀錄上的匯率", hint: "各筆換回自己填的匯率。" };
  }
  if (sameRate(q) && q.from !== null) {
    return {
      label: `繼續用 ${now}`,
      hint: "紀錄上原本填的匯率會清掉，動態紀錄查得到原本的數字。",
    };
  }
  return {
    label: `固定在${q.from === null ? "" : " "}${now}`,
    hint: `紀錄上原本填的匯率會換成${q.from === null ? "那天的市場匯率" : ` ${now}`}，動態紀錄查得到原本的數字。`,
  };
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
