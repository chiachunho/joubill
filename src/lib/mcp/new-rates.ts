import type { NewGroupRate } from "@/lib/group-rate-auto";

/**
 * 保留各幣別 (issue #201): a write in a currency the group has no rate for creates one at
 * today's market rate (`ensureGroupRate`). The write tools report it as `newRates` — in a dry
 * run what would be created (`plannedGroupRate`), after the write what was — so the agent can
 * tell the user before they confirm. Only ids, codes and numbers go into the sentence.
 */

/** Appended to each write tool's description. */
export const NEW_RATES_TEXT =
  "In a group whose settlementMode is 'per_currency', a currency the group has no rate for gets one at today's market rate: the dry run lists it as newRates (rate null = no rate could be created yet, usually because the market rate could not be fetched) and the result reports what was created. Tell the user before they confirm.";

/** `{ newRates }` when there is one, else nothing: under 合併換算 results stay as they were. */
export function withNewRates(rates: Array<NewGroupRate | null>): { newRates?: NewGroupRate[] } {
  const list = rates.filter((r): r is NewGroupRate => r != null);
  return list.length ? { newRates: list } : {};
}

/** Appended to a result's first sentence; empty when no rate is involved. */
export function newRatesNote(rates: Array<NewGroupRate | null>, dryRun: boolean): string {
  return rates
    .filter((r): r is NewGroupRate => r != null)
    .map((r) =>
      r.rate != null
        ? `; ${dryRun ? "would create" : "created"} the group rate 1 ${r.base} = ${r.rate} ${r.quote} (today's market rate), used for every ${r.base} record in this group: tell the user`
        : // A dry run's null only comes from the fetch (`plannedGroupRate`); a write's can also
          // be a failed insert after it (`ensureGroupRate`), so it doesn't blame the fetch alone.
          `; ${r.base} has no group rate yet: ${dryRun ? "today's market rate could not be fetched" : "it could not be created (today's market rate could not be fetched or saved)"}, so ${r.base} records convert at each day's market rate until a later ${r.base} write creates the rate: tell the user`,
    )
    .join("");
}
