import { buildOverrideMap } from "./fx";
import { currenciesNeedingRate, type SettlementMode } from "./settlement-mode";

/**
 * The pure half of a 結算貨幣 / 結算方式 change (issue #201, `group-settlement-settings.ts`):
 * which group rates survive, which currencies need today's market rate, and what the rates
 * are once the save is done. Makes no query and no request, so the rules are unit-tested here.
 */

export type RateRowLike = { base: string; quote: string; rate: number };

/**
 * Before any market rate is fetched:
 *   - `kept`: the stored rates that survive. A new settlement currency deletes every rate not
 *     quoted in it (issue #195); a switch from 保留各幣別 back to 合併換算 deletes them all
 *     (issue #208): records go back to their own day's market rate unless the save sends a rate
 *     for their currency (`drafted`, written on top).
 *   - `needMarket`: the foreign currencies in use that get today's market rate. Only under
 *     保留各幣別: after a new settlement currency every one of them (their rates are reset), on
 *     a mode switch only those with no rate. A currency with a typed rate never needs one.
 */
export function planRates(args: {
  stored: RateRowLike[];
  fromCurrency: string;
  toCurrency: string;
  /** Omitted = the same as `toMode` (no switch). */
  fromMode?: SettlementMode;
  toMode: SettlementMode;
  inUse: string[];
  drafted: ReadonlyMap<string, number>;
}): { kept: RateRowLike[]; needMarket: string[] } {
  const { toCurrency: sc, toMode, drafted } = args;
  const currencyChanges = sc !== args.fromCurrency;
  const backToMerged = args.fromMode === "per_currency" && toMode === "merged";
  const kept = backToMerged
    ? []
    : currencyChanges
      ? args.stored.filter((r) => r.quote === sc)
      : [...args.stored];
  const keptMap = buildOverrideMap(kept);
  const needMarket = currenciesNeedingRate(
    toMode,
    sc,
    args.inUse,
    (c) => drafted.has(c) || (!currencyChanges && keptMap.has(`${c}->${sc}`)),
  );
  return { kept, needMarket };
}

/**
 * The group's rates after the save: `kept` with each written rate replacing the same pair and
 * its explicit inverse (as `PUT …/rates` does).
 */
export function ratesAfter(
  kept: RateRowLike[],
  writes: Array<{ base: string; rate: number }>,
  settlementCurrency: string,
): RateRowLike[] {
  const sc = settlementCurrency;
  const map = new Map(kept.map((r) => [`${r.base}->${r.quote}`, r]));
  for (const w of writes) {
    map.delete(`${sc}->${w.base}`);
    map.set(`${w.base}->${sc}`, { base: w.base, quote: sc, rate: w.rate });
  }
  return Array.from(map.values());
}

/**
 * The 自訂匯率 list's own changes, sent with the save after the settings PATCH (`PUT` / `DELETE
 * …/rates`), as the preview applies them on top of the planned rates: `put` replaces a pair and
 * its explicit inverse, `remove` drops both directions. Only for the preview: the save writes
 * them itself, one request each.
 */
export type RateEdits = {
  put: Array<{ base: string; rate: number }>;
  remove: string[];
  /** Currencies whose records' own rates the save clears (older clients; the page sends `oldRecords`, issue #208). */
  clearPins?: string[];
};

export function applyRateEdits(
  rates: RateRowLike[],
  edits: RateEdits,
  settlementCurrency: string,
): RateRowLike[] {
  const sc = settlementCurrency;
  const removed = new Set(edits.remove);
  return ratesAfter(rates, edits.put, sc).filter(
    (r) => !(r.quote === sc && removed.has(r.base)) && !(r.base === sc && removed.has(r.quote)),
  );
}
