import { eq } from "drizzle-orm";

import { db } from "@/db";
import { expensePayers, expenses, expenseSplits, groups } from "@/db/schema";
import { findUsersNotInGroup } from "@/lib/auth";
import { BadRequestError, ConflictError, NotFoundError } from "@/lib/auth/errors";
import { fxColumnsFor } from "@/lib/fx";
import { sameInstant } from "@/lib/instant";
import type { Tx } from "@/lib/record-mutation";
import type { SettlementMode } from "@/lib/settlement-mode";

/** Throws a 400 naming every user that is not a member of the group. */
export async function assertUsersInGroup(groupId: number, userIds: number[]): Promise<void> {
  const missing = await findUsersNotInGroup(groupId, Array.from(new Set(userIds)));
  if (missing.length > 0) throw new BadRequestError(`users not in group: ${missing.join(",")}`);
}

/**
 * Whether an edit that leaves the rate field blank must keep the stored pin.
 *
 * A blank rate means "automatic", which a dormant pin (stamped for a different
 * settlement currency) doesn't interfere with, so it is kept and can revive if the
 * default reverts, instead of being wiped by an unrelated edit.
 *
 * Under 保留各幣別 every pin is dormant (the form has no rate field there), so an edit that
 * keeps the currency keeps the pin too, and switching back to 合併換算 brings it back. A rate
 * sent anyway (a page left open from before the switch, an MCP client echoing `get_record`)
 * does not replace it: under 保留各幣別 a typed rate is never stored (`updateFxColumns`).
 */
export function keepsDormantPin(args: {
  inputFxRate: number | null | undefined;
  inputCurrency: string;
  existing: { currency: string; fxQuote: string | null };
  settlementCurrency: string;
  settlementMode?: SettlementMode;
}): boolean {
  if (args.settlementMode === "per_currency") {
    return args.existing.fxQuote != null && args.inputCurrency === args.existing.currency;
  }
  return (
    args.inputFxRate == null &&
    args.existing.fxQuote != null &&
    args.existing.fxQuote !== args.settlementCurrency &&
    args.inputCurrency === args.existing.currency
  );
}

/**
 * The fx columns an edit writes (`null` = leave the stored pin alone). Pure half of
 * `resolveUpdateFx`. Under 保留各幣別 a typed rate is ignored rather than refused: every record
 * converts at the group's rate there, and an old page that still sends one must keep saving.
 */
export function updateFxColumns(args: {
  inputFxRate: number | null | undefined;
  inputCurrency: string;
  existing: { currency: string; fxQuote: string | null };
  settlementCurrency: string;
  settlementMode: SettlementMode;
}): { fxRate: string | null; fxQuote: string | null } | null {
  if (keepsDormantPin(args)) return null;
  const rate = args.settlementMode === "per_currency" ? null : args.inputFxRate;
  return fxColumnsFor(args.settlementCurrency, args.inputCurrency, rate);
}

/** The fx columns an edit writes (`null` = leave the stored pin alone). */
export async function resolveUpdateFx(
  groupId: number,
  input: { currency: string; fxRate?: number | null },
  existing: { currency: string; fxQuote: string | null },
): Promise<{ fxRate: string | null; fxQuote: string | null } | null> {
  const [group] = await db
    .select({ settlementCurrency: groups.settlementCurrency, mode: groups.settlementMode })
    .from(groups)
    .where(eq(groups.id, groupId));
  if (!group) throw new NotFoundError("group not found");
  return updateFxColumns({
    inputFxRate: input.fxRate,
    inputCurrency: input.currency,
    existing,
    settlementCurrency: group.settlementCurrency,
    settlementMode: group.mode,
  });
}

/**
 * Inside a `logUpdated` callback (the row is already locked): refuses the write when the
 * record was changed after `expected`, so an edit made from an old read can't overwrite a
 * newer one.
 */
export async function assertUnchangedSince(
  tx: Tx,
  recordId: number,
  expected: Date | undefined,
): Promise<void> {
  if (!expected) return;
  const [row] = await tx
    .select({ updatedAt: expenses.updatedAt })
    .from(expenses)
    .where(eq(expenses.id, recordId));
  if (!row || !sameInstant(row.updatedAt, expected)) {
    throw new ConflictError("the record was changed after it was read");
  }
}

/** Replaces a record's payers and splits wholesale. */
export async function replacePayersAndSplits(
  tx: Tx,
  recordId: number,
  payers: (typeof expensePayers.$inferInsert)[],
  splits: (typeof expenseSplits.$inferInsert)[],
): Promise<void> {
  await Promise.all([
    tx.delete(expensePayers).where(eq(expensePayers.expenseId, recordId)),
    tx.delete(expenseSplits).where(eq(expenseSplits.expenseId, recordId)),
  ]);
  await Promise.all([
    tx.insert(expensePayers).values(payers),
    tx.insert(expenseSplits).values(splits),
  ]);
}
