/**
 * 結算方式 (issue #201): how a group turns records in several currencies into one balance.
 *
 *   - `merged` (合併換算): every record is converted at its own rate — a per-record pin, else
 *     the group's custom rate, else the market rate on the record's day. The behaviour every
 *     group had before; groups made by the bot and every existing group stay on it.
 *   - `per_currency` (保留各幣別): each foreign currency has exactly one group rate
 *     (`group_exchange_rates`) that applies to all its records, past and future. Per-record
 *     pins are ignored but kept, so switching back to `merged` brings them back. A missing rate
 *     is created at today's market rate the first time a currency is used (`ensureGroupRate`).
 *
 * Pure — no db — so the client and the tests can import it.
 */

export const SETTLEMENT_MODES = ["merged", "per_currency"] as const;
export type SettlementMode = (typeof SETTLEMENT_MODES)[number];

export const DEFAULT_SETTLEMENT_MODE: SettlementMode = "merged";

/** The options' names, fixed by issue #201 and never followed by a currency code. */
export const SETTLEMENT_MODE_LABEL: Record<SettlementMode, string> = {
  merged: "合併換算",
  per_currency: "保留各幣別",
};

export function isSettlementMode(value: unknown): value is SettlementMode {
  return value === "merged" || value === "per_currency";
}

/** Whether a mode lets a record's own pinned rate (`fx_rate` / `fx_quote`) apply. */
export function usesRecordPins(mode: SettlementMode): boolean {
  return mode === "merged";
}

/**
 * The foreign currencies that have no group rate into `settlementCurrency` yet, in the order
 * given (duplicates dropped). Under `per_currency` each one needs a rate; under `merged`
 * nothing does. `hasRate` says whether the group already converts that currency, in either
 * direction (an explicit inverse row counts, as it does for `getRate`).
 */
export function currenciesNeedingRate(
  mode: SettlementMode,
  settlementCurrency: string,
  currencies: Iterable<string>,
  hasRate: (currency: string) => boolean,
): string[] {
  if (mode !== "per_currency") return [];
  const out: string[] = [];
  for (const c of currencies) {
    const code = c.toUpperCase();
    if (code === settlementCurrency.toUpperCase() || out.includes(code) || hasRate(code)) continue;
    out.push(code);
  }
  return out;
}

/** One person's balance in one of the currencies their records were in (not converted). */
export type CurrencyAmount = { currency: string; amount: number };

/** One leg of a record, already signed: paid is positive, owed is negative. */
export type BalanceLeg = {
  userId: number;
  currency: string;
  /** In `currency`. */
  amount: number;
  /** `currency` → the settlement currency. */
  rate: number;
};

/** A balance in the settlement currency plus what it is made of, per original currency. */
export type GroupBalance = {
  userId: number;
  /** In the settlement currency, rounded to cents. */
  amount: number;
  /**
   * The same legs summed in their own currency, rounded to cents, without the ones that came
   * to zero. The settlement currency first, then alphabetical.
   */
  byCurrency: CurrencyAmount[];
};

const EPSILON = 0.005;
const cents = (x: number) => Math.round(x * 100) / 100;

/**
 * Sum signed legs into per-person balances. A person whose converted total is under a cent is
 * left out, as `computeGroupBalances` always did, whatever their per-currency figures are.
 */
export function foldBalances(legs: BalanceLeg[], settlementCurrency: string): GroupBalance[] {
  const totals = new Map<number, number>();
  const byCur = new Map<number, Map<string, number>>();
  for (const leg of legs) {
    totals.set(leg.userId, (totals.get(leg.userId) ?? 0) + leg.amount * leg.rate);
    const m = byCur.get(leg.userId) ?? new Map<string, number>();
    m.set(leg.currency, (m.get(leg.currency) ?? 0) + leg.amount);
    byCur.set(leg.userId, m);
  }
  const sc = settlementCurrency.toUpperCase();
  return Array.from(totals.entries())
    .map(([userId, total]) => ({
      userId,
      amount: cents(total),
      byCurrency: Array.from(byCur.get(userId) ?? [])
        .map(([currency, amount]) => ({ currency, amount: cents(amount) }))
        .filter((c) => Math.abs(c.amount) >= EPSILON)
        .sort(
          (a, b) =>
            Number(b.currency === sc) - Number(a.currency === sc) ||
            a.currency.localeCompare(b.currency),
        ),
    }))
    .filter((b) => Math.abs(b.amount) >= EPSILON);
}

/** One person's balance before and after a settings change (0 when they had none). */
export type BalanceChange = { userId: number; before: number; after: number };

/**
 * Pair two balance lists by person for the "儲存後，餘額會這樣變" preview. Everyone on
 * either side is listed, ordered by user id; a person missing from one side is at 0 there.
 */
export function pairBalances(
  before: Array<{ userId: number; amount: number }>,
  after: Array<{ userId: number; amount: number }>,
): BalanceChange[] {
  const map = new Map<number, BalanceChange>();
  for (const b of before) map.set(b.userId, { userId: b.userId, before: b.amount, after: 0 });
  for (const a of after) {
    const row = map.get(a.userId) ?? { userId: a.userId, before: 0, after: 0 };
    row.after = a.amount;
    map.set(a.userId, row);
  }
  return Array.from(map.values()).sort((x, y) => x.userId - y.userId);
}

/** What each 結算方式 tile says (issue #201): the rate rule (plain) and when it fits (muted). */
export const SETTLEMENT_MODE_TILE: Record<SettlementMode, { rate: string; fit: string }> = {
  merged: { rate: "每筆紀錄可用不同匯率", fit: "適合日常分帳" },
  per_currency: { rate: "每筆紀錄都用同一個匯率", fit: "適合出國旅行" },
};

/**
 * The foreign currency the tiles' fixed example uses beside the settlement currency: JPY, or
 * USD when the settlement currency is JPY itself. The example never reads real data.
 */
export function exampleForeignCurrency(settlementCurrency: string): string {
  return settlementCurrency.toUpperCase() === "JPY" ? "USD" : "JPY";
}

/** The help-site section each `?` links to (`src/app/help/multi-currency/page.mdx`). */
export const SETTLEMENT_MODE_HELP_PATH = "/help/multi-currency#結算方式";
export const SETTLEMENT_SWITCH_HELP_PATH = "/help/multi-currency#切換結算方式";

/** The `?` beside 結算方式, one paragraph each. */
export const SETTLEMENT_MODE_HELP: readonly string[] = [
  "合併換算：外幣紀錄換成結算貨幣再一起算，每筆可以用不同匯率（預設是那天的市場匯率，也可以自己填）。適合日常分帳。",
  "保留各幣別：同一個外幣的每筆紀錄，都用下面同一個匯率換回結算貨幣，過去的也一樣；餘額分幣別列出。適合出國旅行。",
  "隨時可以切換，存之前會先看到每個人的餘額怎麼變。",
];

/**
 * One line of a balance's make-up under 保留各幣別: 「1,220 TWD + 5,500 JPY」. A negative part
 * after the first is joined with 「-」 rather than reading 「+ -5,500」; the first keeps its own
 * sign. All half-width, so the joiners match the leading minus (full-width ＋ / － render
 * wider). `format` gets the absolute value.
 */
export function byCurrencyLine(
  parts: CurrencyAmount[],
  format: (amount: number) => string,
): string {
  return parts
    .map((p, i) => {
      const text = `${format(Math.abs(p.amount))} ${p.currency}`;
      if (i === 0) return p.amount < 0 ? `-${text}` : text;
      return `${p.amount < 0 ? "-" : "+"} ${text}`;
    })
    .join(" ");
}
