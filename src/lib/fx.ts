import { and, eq } from "drizzle-orm";

import { db } from "@/db";
import { exchangeRates, groupExchangeRates, groups } from "@/db/schema";

import { todayIn } from "./day";
import { FX_TIME_ZONE } from "./fx-shared";
import { n } from "./money";
import { DEFAULT_SETTLEMENT_MODE, type SettlementMode, usesRecordPins } from "./settlement-mode";

export { FX_TIME_ZONE } from "./fx-shared";

/**
 * Free, no-key currency API hosted on jsdelivr.
 * Source repo: https://github.com/fawazahmed0/exchange-api
 *
 *   - Latest:     <base>@latest/v1/currencies/<base>.json
 *   - Historical: <base>@YYYY-MM-DD/v1/currencies/<base>.json
 *
 * Response format: { date: "YYYY-MM-DD", "<base>": { "<quote>": number, ... } }
 * Currency codes are lowercase in both URL paths and response keys.
 */
const FX_API_BASE = "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api";

type FxResponse = {
  date: string;
  [base: string]: string | Record<string, number>;
};

/**
 * Extract the `base -> quote` rate from a fawazahmed0 API response.
 * Throws if the shape is unexpected or the quote currency is absent.
 * Pure (no network / db) so it can be unit-tested against fixture payloads.
 */
export function parseFxResponse(data: unknown, base: string, quote: string): number {
  const obj = data as FxResponse | null;
  const rates = obj?.[base.toLowerCase()];
  if (!rates || typeof rates !== "object") {
    throw new Error(`FX response missing rates for ${base}`);
  }
  const rate = (rates as Record<string, number>)[quote.toLowerCase()];
  if (typeof rate !== "number") {
    throw new Error(`FX rate not found: ${base}->${quote}`);
  }
  return rate;
}

/** Group custom-rate overrides keyed by `${base}->${quote}` (uppercase codes). */
export type RateOverrides = Map<string, number>;

export function overrideKey(base: string, quote: string): string {
  return `${base.toUpperCase()}->${quote.toUpperCase()}`;
}

/**
 * Build the override map from group_exchange_rates rows. Each explicit pair also
 * yields the inverse pair (1/rate) so users only set a rate once per currency;
 * explicit pairs always win over derived inverses.
 * Pure (no db) so it can be unit-tested.
 */
export function buildOverrideMap(
  rows: Array<{ base: string; quote: string; rate: string | number }>,
): RateOverrides {
  const map: RateOverrides = new Map();
  for (const r of rows) {
    const rate = n(r.rate);
    if (rate > 0) map.set(overrideKey(r.base, r.quote), rate);
  }
  for (const r of rows) {
    const rate = n(r.rate);
    const inv = overrideKey(r.quote, r.base);
    if (rate > 0 && !map.has(inv)) map.set(inv, 1 / rate);
  }
  return map;
}

/**
 * Everything a rate lookup needs to know about the group: its custom rates, the zone that
 * decides which day "now" is, and its 結算方式 (whether a record's own pinned rate applies).
 * They travel together so a caller cannot pass the rates and forget the zone or the mode,
 * which would quietly fall back to the wrong day or the wrong rate.
 */
export type GroupRateContext = {
  overrides: RateOverrides;
  timeZone: string;
  mode: SettlementMode;
  /**
   * Preview only (issue #208): currencies whose records' own rates a save is about to clear
   * (「改用」 for 自己填過匯率的), so the preview converts them as if they had none.
   */
  clearedPins?: ReadonlySet<string>;
  /**
   * Preview only (issue #208): records a save leaves converting as they do now (固定在 / 保留 in
   * 舊紀錄要用哪個匯率), by currency: `followers` for records without a rate of their own for the
   * quote, `pinned` for those with one. They resolve with `before`, the group's context today.
   */
  frozen?: {
    before: GroupRateContext;
    followers: ReadonlySet<string>;
    pinned: ReadonlySet<string>;
  };
};

/** Load a group's rate context (two small queries per request). */
export async function loadGroupRateContext(groupId: number): Promise<GroupRateContext> {
  const [overrides, [group]] = await Promise.all([
    loadGroupRateOverrides(groupId),
    db
      .select({ timeZone: groups.timezone, mode: groups.settlementMode })
      .from(groups)
      .where(eq(groups.id, groupId)),
  ]);
  return {
    overrides,
    timeZone: group?.timeZone ?? FX_TIME_ZONE,
    mode: group?.mode ?? DEFAULT_SETTLEMENT_MODE,
  };
}

/** Load a group's custom rates as a RateOverrides map (one query per request). */
export async function loadGroupRateOverrides(groupId: number): Promise<RateOverrides> {
  const rows = await db
    .select({
      base: groupExchangeRates.base,
      quote: groupExchangeRates.quote,
      rate: groupExchangeRates.rate,
    })
    .from(groupExchangeRates)
    .where(eq(groupExchangeRates.groupId, groupId));
  return buildOverrideMap(rows);
}

/**
 * Per-record pinned rate (expenses and settlements share the fx columns):
 * applies only when the stored fx_quote matches the target quote currency
 * (a pin for another quote, which a settlement-currency change no longer leaves behind since
 * issue #208 clears them, is ignored rather than
 * silently wrong). Pure so it can be unit-tested.
 */
export function pinnedRate(
  fx: { fxRate: string | number | null; fxQuote: string | null },
  quote: string,
): number | null {
  if (fx.fxRate == null || fx.fxQuote == null) return null;
  if (fx.fxQuote.toUpperCase() !== quote.toUpperCase()) return null;
  const rate = n(fx.fxRate);
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

/**
 * Pure form of the fx-column resolution: a pinned rate is only kept when the
 * record currency differs from the group default (a pin against the same
 * currency is meaningless); the quote is stamped from the group default so
 * clients can't pin against an arbitrary currency.
 */
export function fxColumnsFor(
  settlementCurrency: string,
  currency: string,
  fxRate: number | null | undefined,
): { fxRate: string | null; fxQuote: string | null } {
  if (fxRate == null || settlementCurrency === currency) return { fxRate: null, fxQuote: null };
  return { fxRate: String(fxRate), fxQuote: settlementCurrency };
}

/**
 * Resolve the fx columns to store on a new record from API input, looking up the group's
 * current settlement currency and 結算方式. Under 保留各幣別 a typed rate is not stored (issue
 * #201): every record converts at the group's one rate, and refusing it instead would fail a
 * save from a page left open from before the switch.
 */
export async function resolveRecordFx(
  groupId: number,
  currency: string,
  fxRate: number | null | undefined,
): Promise<{ fxRate: string | null; fxQuote: string | null }> {
  if (fxRate == null) return { fxRate: null, fxQuote: null };
  const [group] = await db
    .select({ settlementCurrency: groups.settlementCurrency, mode: groups.settlementMode })
    .from(groups)
    .where(eq(groups.id, groupId));
  if (!group || group.mode === "per_currency") return { fxRate: null, fxQuote: null };
  return fxColumnsFor(group.settlementCurrency, currency, fxRate);
}

/** The group's zone, which decides what day "now" is. The default when the group is gone. */
export async function groupTimeZone(groupId: number): Promise<string> {
  const [group] = await db
    .select({ timeZone: groups.timezone })
    .from(groups)
    .where(eq(groups.id, groupId));
  return group?.timeZone ?? FX_TIME_ZONE;
}

/** The day a bot-created record is on: today in the group's zone. */
export function spentAtForNow(timeZone: string, now: Date = new Date()): string {
  return todayIn(timeZone, now);
}

/**
 * Whether a fetched rate may be stored under the requested day. A past day is final
 * (the dated URL answers a weekend with the previous business day, which is exactly
 * what that day should keep). Today is cached only when the API's "latest" really is
 * today's: if it lags a day, caching it would freeze yesterday's rate as today's.
 * A day that hasn't happened yet is never cached. Pure so it can be unit-tested.
 */
export function cacheableRateDay(dateStr: string, today: string, apiDate: string): boolean {
  if (dateStr < today) return true;
  return dateStr === today && apiDate === today;
}

/**
 * Resolve a rate to convert `base` into `quote` on a given day (`YYYY-MM-DD`).
 *
 * Lookup strategy:
 *   1. Group custom rate from `ctx.overrides` (date-independent — the group agreed
 *      on one fixed rate), when provided.
 *   2. The cached rate for exactly that day (`exchange_rates`, global).
 *   3. Otherwise fetch that day from the API and cache it under the REQUESTED
 *      day. A weekend or holiday is answered with the previous business day's
 *      rate by the API; storing it under the day that was asked for keeps one
 *      permanent answer per (pair, day), so a record's converted amount can't
 *      change because some other record happened to populate a nearby day.
 *      See `cacheableRateDay` for when the fetched rate is not stored.
 */
export async function getRate(
  base: string,
  quote: string,
  day: string,
  ctx: GroupRateContext,
): Promise<number> {
  const b = base.toUpperCase();
  const q = quote.toUpperCase();
  if (b === q) return 1;

  const override = ctx.overrides.get(overrideKey(b, q));
  if (override != null) return override;

  const [cached] = await db
    .select({ rate: exchangeRates.rate })
    .from(exchangeRates)
    .where(
      and(eq(exchangeRates.base, b), eq(exchangeRates.quote, q), eq(exchangeRates.asOfDate, day)),
    )
    .limit(1);
  if (cached) return n(cached.rate);

  const today = todayIn(ctx.timeZone);
  const datePath = day >= today ? "latest" : day;
  const url = `${FX_API_BASE}@${datePath}/v1/currencies/${b.toLowerCase()}.json`;

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`FX fetch failed (${res.status}): ${url}`);
  }
  const data = (await res.json()) as FxResponse;
  const rate = parseFxResponse(data, b, q);

  if (cacheableRateDay(day, today, data.date)) {
    await db
      .insert(exchangeRates)
      .values({ base: b, quote: q, rate: rate.toString(), asOfDate: day })
      .onConflictDoNothing();
  }

  return rate;
}

/**
 * The market's own rate for `base` → `quote` on `day` (default: today in `timeZone`), never a
 * group's custom one. Throws when the API is unreachable and nothing is cached.
 */
export function marketRate(
  base: string,
  quote: string,
  timeZone: string,
  day: string = todayIn(timeZone),
): Promise<number> {
  return getRate(base, quote, day, {
    overrides: new Map(),
    timeZone,
    mode: DEFAULT_SETTLEMENT_MODE,
  });
}

/**
 * The full rate-resolution priority chain for one record (expense or
 * settlement leg): archived rate > per-record pinned rate > group custom rate (overrides) >
 * cached market rate as of the record's own date. All balance/stats
 * conversions must go through this so the priority order lives in one place.
 *
 * Under 保留各幣別 (`ctx.mode === "per_currency"`) the pin is skipped: every record in a
 * currency converts at the group's one rate for it. The pin stays in the row; a switch back to
 * 合併換算 restores it or replaces it, as 「舊紀錄要用哪個匯率」 says (issue #208). A currency
 * whose group rate could not be created yet (market API down) falls through to that day's
 * market rate, like any rate-less pair.
 */
export async function resolveRate(
  record: {
    currency: string;
    fxRate: string | number | null;
    fxQuote: string | null;
    archivedRate?: string | number | null;
  },
  quote: string,
  day: string,
  ctx: GroupRateContext,
): Promise<number> {
  // An archived record (封存, issue #210) converts at the rate frozen when it was archived,
  // into the archive's settlement currency; nothing about the group today moves it. `quote`
  // is that currency whenever an archive is read.
  if (record.archivedRate != null) return n(record.archivedRate);
  const frozen = ctx.frozen;
  if (frozen) {
    const group = pinnedRate(record, quote) != null ? frozen.pinned : frozen.followers;
    if (group.has(record.currency)) return resolveRate(record, quote, day, frozen.before);
  }
  const pin =
    usesRecordPins(ctx.mode) && !ctx.clearedPins?.has(record.currency)
      ? pinnedRate(record, quote)
      : null;
  return pin ?? getRate(record.currency, quote, day, ctx);
}
