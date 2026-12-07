/**
 * Split an amount equally into n shares (cent-precise).
 * The first `remainder` shares get one extra cent so the sum matches exactly.
 *
 * splitEqual(10, 3) -> [3.34, 3.33, 3.33]
 */
export function splitEqual(amount: number, n: number): number[] {
  if (n <= 0) throw new Error("splitEqual: n must be positive");
  const cents = Math.round(amount * 100);
  const base = Math.floor(cents / n);
  const remainder = cents - base * n;
  return Array.from({ length: n }, (_, i) => (i < remainder ? base + 1 : base) / 100);
}

/**
 * An amount as people read it, without a currency: thousands separators, no decimals when
 * it is a whole number, otherwise 2 dp (5200 -> "5,200", 1800.5 -> "1,800.50"). Every
 * currency is treated the same: amounts are stored and split in cents whatever the
 * currency, so ¥333.34 is a real share and must not be shown as ¥333.
 */
export function fmtGrouped(amount: number): string {
  const cents = Math.round(amount * 100);
  // -0.004 rounds to zero cents: show "0", never "-0".
  const value = cents === 0 ? 0 : cents / 100;
  return value.toLocaleString("en-US", {
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

/**
 * The symbol each supported currency is shown with, in front of the amount. Fixed here
 * rather than taken from `Intl`, whose symbols change with the locale (zh-TW prints TWD as
 * "$" and USD as "US$", en-US the other way round) and which has none for SGD. `$` alone
 * is never used: in Taiwan it reads as NT$, and `/add` takes a bare `$` to mean the group's
 * settlement currency. CN¥ keeps CNY apart from JPY's ¥.
 *
 * Keyed by `SUPPORTED_CURRENCIES` (money.test.ts indexes it with each one, so a currency added
 * there without a symbol fails the typecheck). Kept free of imports, since `zod.ts` sits
 * upstream of this module.
 *
 * `/add` reads these same symbols back (`parseAdd.ts` builds its prefix list from this
 * table), so a symbol shown here can always be typed back in.
 */
export const CURRENCY_SYMBOLS = {
  TWD: "NT$",
  USD: "US$",
  JPY: "¥",
  EUR: "€",
  CNY: "CN¥",
  HKD: "HK$",
  GBP: "£",
  KRW: "₩",
  SGD: "S$",
  AUD: "A$",
} as const;

/** The symbol for `currency`; an unknown code is written out with a space instead. */
export function currencySymbol(currency: string): string {
  return (CURRENCY_SYMBOLS as Record<string, string>)[currency] ?? `${currency} `;
}

/**
 * An amount with its currency, the way every screen and message shows one: the symbol
 * first, a minus before the symbol ("NT$1,200", "-US$33.50"). `signed` also writes a + on
 * a positive amount, for a net or a change; zero never gets a sign.
 */
export function formatMoney(
  amount: number,
  currency: string,
  opts: { signed?: boolean } = {},
): string {
  const cents = Math.round(amount * 100);
  const sign = cents < 0 ? "-" : cents > 0 && opts.signed ? "+" : "";
  return `${sign}${currencySymbol(currency)}${fmtGrouped(Math.abs(amount))}`;
}

/** Convert a Drizzle numeric column (returned as string) to a JS number. */
export function n(value: string | number): number {
  return typeof value === "string" ? parseFloat(value) : value;
}
