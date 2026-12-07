import { and, eq } from "drizzle-orm";

import { db } from "@/db";
import { expensePayers, expenseReceipts, expenses, expenseSplits } from "@/db/schema";
import { NotFoundError } from "@/lib/auth/errors";
import { resolveRecordFx } from "@/lib/fx";
import { ensureGroupRate, type NewGroupRate } from "@/lib/group-rate-auto";
import { anyLedger } from "@/lib/ledger";
import { updateRecordNotice } from "@/lib/notify";
import { logCreated, logUpdated } from "@/lib/record-mutation";
import type { ExpenseInput } from "@/lib/zod";

import { syncRefundsOf } from "./refund";
import {
  assertUnchangedSince,
  assertUsersInGroup,
  replacePayersAndSplits,
  resolveUpdateFx,
} from "./shared";
import { apiOf, type RecordContext, type UpdateOptions } from "./types";

const payerRows = (id: number, input: ExpenseInput) =>
  input.payers.map((p) => ({
    expenseId: id,
    payerId: p.payerId,
    amount: p.amount.toFixed(2),
  }));

const splitRows = (id: number, input: ExpenseInput) =>
  input.splits.map((s) => ({
    expenseId: id,
    debtorId: s.debtorId,
    amount: s.amount.toFixed(2),
    shareType: input.shareType,
    splitValue: s.splitValue != null ? String(s.splitValue) : null,
  }));

const receiptRows = (id: number, fileIds: string[]) =>
  fileIds.map((fileId, i) => ({ expenseId: id, fileId, position: i }));

/**
 * Creates an expense from already-validated input; returns its id and the group rate the
 * write created under 保留各幣別 (`ensureGroupRate`), if any.
 */
export async function createExpense(
  groupId: number,
  input: ExpenseInput,
  ctx: RecordContext,
): Promise<{ id: number; newRate: NewGroupRate | null }> {
  await assertUsersInGroup(groupId, [
    ...input.payers.map((p) => p.payerId),
    ...input.splits.map((s) => s.debtorId),
  ]);
  const fx = await resolveRecordFx(groupId, input.currency, input.fxRate);

  const expense = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(expenses)
      .values({
        groupId,
        type: "expense",
        amount: input.amount.toFixed(2),
        currency: input.currency,
        description: input.description,
        note: input.note ?? null,
        spentAt: input.spentAt,
        createdBy: ctx.actor.userId,
        fxRate: fx.fxRate,
        fxQuote: fx.fxQuote,
      })
      .returning();

    const ops: Promise<unknown>[] = [
      tx.insert(expensePayers).values(payerRows(row.id, input)),
      tx.insert(expenseSplits).values(splitRows(row.id, input)),
    ];
    if (input.receiptFileIds && input.receiptFileIds.length > 0) {
      ops.push(tx.insert(expenseReceipts).values(receiptRows(row.id, input.receiptFileIds)));
    }
    await Promise.all(ops);
    return row;
  });

  // Before the card is posted, so its ≈ line already uses the group rate it creates.
  const newRate = await ensureGroupRate(groupId, input.currency, ctx.actor);
  await logCreated(apiOf(ctx), expense.id, ctx.actor);
  return { id: expense.id, newRate };
}

/**
 * Replaces an expense's fields, payers, splits and (when given) receipts. Returns the group
 * rate a currency change created under 保留各幣別, if any.
 */
export async function updateExpense(
  groupId: number,
  expenseId: number,
  input: ExpenseInput,
  ctx: RecordContext,
  opts: UpdateOptions = {},
): Promise<{ newRate: NewGroupRate | null }> {
  const [existing] = await db
    .select({ id: expenses.id, currency: expenses.currency, fxQuote: expenses.fxQuote })
    .from(expenses)
    .where(and(eq(expenses.id, expenseId), anyLedger(groupId), eq(expenses.type, "expense")));
  if (!existing) throw new NotFoundError("expense not found");

  await assertUsersInGroup(groupId, [
    ...input.payers.map((p) => p.payerId),
    ...input.splits.map((s) => s.debtorId),
  ]);
  const fx = await resolveUpdateFx(groupId, input, existing);

  // logUpdated snapshots the record either side of the write, logs the diff and
  // refreshes the group message. Anything that edits a record goes through it.
  await logUpdated(apiOf(ctx), expenseId, ctx.actor, async (tx) => {
    await assertUnchangedSince(tx, expenseId, opts.expectedUpdatedAt);
    await tx
      .update(expenses)
      .set({
        amount: input.amount.toFixed(2),
        currency: input.currency,
        ...(fx && { fxRate: fx.fxRate, fxQuote: fx.fxQuote }),
        description: input.description,
        ...(input.note !== undefined && { note: input.note }),
        spentAt: input.spentAt,
        // When receipts are explicitly managed, also clear the legacy single-file column so
        // the GET fallback cannot resurrect a "cleared" bot-uploaded receipt.
        ...(input.receiptFileIds !== undefined && { receiptFileId: null }),
        updatedAt: new Date(),
      })
      .where(eq(expenses.id, expenseId));

    await replacePayersAndSplits(
      tx,
      expenseId,
      payerRows(expenseId, input),
      splitRows(expenseId, input),
    );

    // Replace receipts when the client explicitly sends the field ([] = clear all).
    if (input.receiptFileIds !== undefined) {
      await tx.delete(expenseReceipts).where(eq(expenseReceipts.expenseId, expenseId));
      if (input.receiptFileIds.length > 0) {
        await tx.insert(expenseReceipts).values(receiptRows(expenseId, input.receiptFileIds));
      }
    }
  });

  // After the write, so a refused edit creates no rate.
  const newRate =
    input.currency !== existing.currency
      ? await ensureGroupRate(groupId, input.currency, ctx.actor)
      : null;
  // The card was redrawn inside logUpdated, before this rate existed, so its ≈ line used the
  // record's day's market rate. Draw it once more now that the balance uses the group rate.
  // Only an edit: a card that isn't there now isn't posted for this.
  if (newRate?.rate != null) {
    const api = apiOf(ctx);
    if (api) await updateRecordNotice(api, expenseId, { repost: false });
  }

  // A refund shared back in this expense's proportions follows the new split.
  await syncRefundsOf(expenseId, ctx);
  return { newRate };
}
