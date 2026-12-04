/**
 * The old name of 結算貨幣 on the wire (issue #201). 預設貨幣 / `defaultCurrency` was renamed
 * to 結算貨幣 / `settlementCurrency`; REST and MCP responses carry both names, and the bodies
 * that set it accept both, so a page left open across the deploy (and an MCP client that
 * reads the old field) keeps working. Everything here goes three months after that release,
 * which is why it lives in one file: removing the alias is deleting this module and its callers.
 */

/** Adds the deprecated `defaultCurrency` next to `settlementCurrency` in a response. */
export function withLegacyCurrency<T extends { settlementCurrency: string }>(
  value: T,
): T & { /** @deprecated Use `settlementCurrency`. */ defaultCurrency: string } {
  return { ...value, defaultCurrency: value.settlementCurrency };
}

/** The currency a request body sets: the new name wins when both are sent. */
export function requestedSettlementCurrency<C extends string>(body: {
  settlementCurrency?: C;
  defaultCurrency?: C;
}): C | undefined {
  return body.settlementCurrency ?? body.defaultCurrency;
}
