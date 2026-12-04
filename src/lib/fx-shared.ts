/**
 * Pure FX helpers shared between server code and client components.
 * Must stay free of db / server-only imports.
 */

import { DEFAULT_TIME_ZONE } from "./timezone";

/**
 * Which currency's records a (base, quote) group rate actually affects:
 * conversion always targets the group settlement currency, so the affected side
 * is the non-default one. Returns null when the pair doesn't touch the
 * settlement currency at all (the rate is dormant — nothing is converted by it).
 */
export function affectedCurrencyFor(
  pair: { base: string; quote: string },
  settlementCurrency: string,
): string | null {
  if (pair.quote === settlementCurrency) return pair.base;
  if (pair.base === settlementCurrency) return pair.quote;
  return null;
}

/**
 * The zone a NEW group starts with. A group's own zone is `groups.timezone`; nothing
 * outside group creation should reach for this constant.
 */
export const FX_TIME_ZONE = DEFAULT_TIME_ZONE;
