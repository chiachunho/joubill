import { asc, eq } from "drizzle-orm";

import type { db } from "@/db";
import {
  deletedRecords,
  expensePayers,
  expenseReceipts,
  expenses,
  expenseSplits,
} from "@/db/schema";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Copies a record into `deleted_records`, inside the transaction about to delete it and with
 * its row already locked. A record that is already gone saves nothing.
 *
 * `withParent` marks a refund deleted along with its expense, so restoring the expense brings
 * it back, while one somebody deleted on its own stays deleted.
 */
export async function saveDeletedRecord(
  tx: Tx,
  recordId: number,
  { withParent }: { withParent: boolean },
): Promise<void> {
  const [row] = await tx.select().from(expenses).where(eq(expenses.id, recordId));
  if (!row) return;
  const payers = await tx
    .select({ payerId: expensePayers.payerId, amount: expensePayers.amount })
    .from(expensePayers)
    .where(eq(expensePayers.expenseId, recordId))
    .orderBy(asc(expensePayers.id));
  const splits = await tx
    .select({
      debtorId: expenseSplits.debtorId,
      amount: expenseSplits.amount,
      shareType: expenseSplits.shareType,
      splitValue: expenseSplits.splitValue,
    })
    .from(expenseSplits)
    .where(eq(expenseSplits.expenseId, recordId))
    .orderBy(asc(expenseSplits.id));
  const receipts = await tx
    .select({ fileId: expenseReceipts.fileId, position: expenseReceipts.position })
    .from(expenseReceipts)
    .where(eq(expenseReceipts.expenseId, recordId))
    .orderBy(asc(expenseReceipts.position), asc(expenseReceipts.id));

  const {
    id,
    groupId,
    type,
    refundOfExpenseId,
    noticeMessageId,
    // A database trigger fills it from `spent_date`.
    spentAtLegacy: _spentAtLegacy,
    // An archived record can't be deleted, so both are null.
    archiveId: _archiveId,
    archivedRate: _archivedRate,
    updatedAt: _updatedAt,
    createdAt,
    ...expense
  } = row;
  await tx.insert(deletedRecords).values({
    recordId: id,
    groupId,
    type,
    refundOfExpenseId,
    withParent,
    noticeMessageId,
    data: {
      expense: { ...expense, createdAt: createdAt.toISOString() },
      payers,
      splits,
      receipts,
    },
  });
}
