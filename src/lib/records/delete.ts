import { and, eq } from "drizzle-orm";

import { db } from "@/db";
import { expenses, type User } from "@/db/schema";
import { NotFoundError } from "@/lib/auth/errors";
import { anyLedger } from "@/lib/ledger";
import { logDeleted } from "@/lib/record-mutation";

import { assertNoRefundsLeft, deleteRefundsOf } from "./refund";
import { apiOf, type RecordContext } from "./types";

/**
 * Deletes an expense or settlement. Group membership is the only gate — the
 * ledger is shared, so anyone in it can fix a mistake. `logDeleted` snapshots
 * before the row (and its message id) disappear, writes the log entry and edits
 * the group message into its tombstone.
 */
export async function deleteRecord(
  groupId: number,
  recordId: number,
  type: "expense" | "settlement" | "refund",
  deleter: User,
  ctx: RecordContext,
): Promise<void> {
  const [row] = await db
    .select({ id: expenses.id })
    .from(expenses)
    .where(and(eq(expenses.id, recordId), anyLedger(groupId), eq(expenses.type, type)));
  if (!row) throw new NotFoundError(type === "expense" ? "expense not found" : "not found");

  // An expense's refunds go first, each with its own audit row and tombstone.
  if (type === "expense") await deleteRefundsOf(recordId, deleter, ctx);

  await logDeleted(apiOf(ctx), recordId, ctx.actor, deleter, async (tx) => {
    // A refund recorded since deleteRefundsOf ran: refuse (409) rather than fail on the key.
    if (type === "expense") await assertNoRefundsLeft(tx, recordId);
    // expense_payers, expense_splits and expense_receipts cascade via FK.
    await tx.delete(expenses).where(and(eq(expenses.id, recordId), anyLedger(groupId)));
  });
}
