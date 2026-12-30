import { and, asc, count, desc, eq, inArray, TransactionRollbackError } from "drizzle-orm";

import { db } from "@/db";
import {
  deletedRecords,
  expensePayers,
  expenseReceipts,
  expenses,
  expenseSplits,
  groupMembers,
  groups,
  recordAuditLog,
  users,
} from "@/db/schema";
import { ArchivedRecordError, ConflictError, NotFoundError } from "@/lib/auth/errors";
import { membersLeftText, RESTORE_REFUSED } from "@/lib/deleted-record";
import { ensureGroupRate, type NewGroupRate, plannedGroupRate } from "@/lib/group-rate-auto";
import { FORMER_MEMBER, labelUser } from "@/lib/label";
import { anyLedger } from "@/lib/ledger";
import { n } from "@/lib/money";
import type { RecordSnapshot } from "@/lib/record-audit";
import { logRestored, type Tx } from "@/lib/record-mutation";
import { type RecordKind, recordKind } from "@/lib/record-notice";
import { ratioShares } from "@/lib/refund";

import { loadParent, lockParent } from "./refund";
import { apiOf, type RecordContext } from "./types";

/**
 * Bringing a deleted record back, under the id it had (`deleted_records`, written by
 * `logDeleted`). Any member may, with no time limit, like any other change to the ledger.
 *
 * The record returns as it was, except where the group moved on without it:
 *
 * - its rate, when it was typed for a 結算貨幣 the group no longer uses, is dropped, as changing
 *   the 結算貨幣 drops everyone else's;
 * - a 'ratio' refund is shared back by its expense's split as it is now;
 * - someone on it who has left the group makes the restore refuse, naming them: a record can't
 *   put a balance on a person nobody can settle with.
 */

type DeletedRow = typeof deletedRecords.$inferSelect;

/** What the 變更紀錄 page offers: the kind, and how many refunds come back with it. */
export type Restorable = { type: RecordKind; refunds: number };

/** Null when the record isn't deleted, or was deleted before records were kept. */
export async function loadRestorable(
  groupId: number,
  recordId: number,
): Promise<Restorable | null> {
  const [row] = await db
    .select({ type: deletedRecords.type })
    .from(deletedRecords)
    .where(and(eq(deletedRecords.recordId, recordId), eq(deletedRecords.groupId, groupId)));
  if (!row) return null;
  const type = recordKind(row.type);
  if (type !== "expense") return { type, refunds: 0 };
  const [refunds] = await db
    .select({ count: count() })
    .from(deletedRecords)
    .where(comesWith(recordId));
  return { type, refunds: refunds.count };
}

/** The group a deleted (or by now restored) record belongs to; null when there is no such record. */
export async function restorableGroupId(recordId: number): Promise<number | null> {
  const [deleted] = await db
    .select({ groupId: deletedRecords.groupId })
    .from(deletedRecords)
    .where(eq(deletedRecords.recordId, recordId));
  if (deleted) return deleted.groupId;
  const [live] = await db
    .select({ groupId: expenses.groupId })
    .from(expenses)
    .where(eq(expenses.id, recordId));
  return live?.groupId ?? null;
}

/** The refunds deleted along with this expense, and so restored along with it. */
function comesWith(expenseId: number) {
  return and(eq(deletedRecords.refundOfExpenseId, expenseId), eq(deletedRecords.withParent, true));
}

export type RestoredRecord = {
  type: RecordKind;
  /** The refunds that came back with an expense. */
  refundIds: number[];
  /** The group rates it brought back into use (保留各幣別, `ensureGroupRate`). */
  newRates: NewGroupRate[];
};

export async function restoreRecord(
  groupId: number,
  recordId: number,
  ctx: RecordContext,
): Promise<RestoredRecord> {
  const rows = await db.transaction((tx) => restoreRows(tx, groupId, recordId));

  const newRates: NewGroupRate[] = [];
  for (const currency of currenciesOf(rows)) {
    const rate = await ensureGroupRate(groupId, currency, ctx.actor);
    if (rate) newRates.push(rate);
  }
  for (const row of rows) {
    await logRestored(
      apiOf(ctx),
      row.recordId,
      ctx.actor,
      row.recordId === recordId ? {} : { cause: "parent_restored" },
    );
  }
  return { type: recordKind(rows[0].type), refundIds: refundIdsIn(rows), newRates };
}

/**
 * What restoring would give, for a dry run: the restore itself, read with `read` and rolled
 * back, so it refuses exactly what the real one would. Writes nothing.
 */
export async function previewRestore<T>(
  groupId: number,
  recordId: number,
  read: (tx: Tx) => Promise<T>,
): Promise<{ record: T; refundIds: number[]; newRates: NewGroupRate[] }> {
  let done: { record: T; rows: DeletedRow[] } | undefined;
  try {
    await db.transaction(async (tx) => {
      const rows = await restoreRows(tx, groupId, recordId);
      done = { record: await read(tx), rows };
      tx.rollback();
    });
  } catch (err) {
    if (!(err instanceof TransactionRollbackError)) throw err;
  }
  const { record, rows } = done!;
  const planned = await Promise.all(currenciesOf(rows).map((c) => plannedGroupRate(groupId, c)));
  return {
    record,
    refundIds: refundIdsIn(rows),
    newRates: planned.filter((r): r is NewGroupRate => r != null),
  };
}

const currenciesOf = (rows: DeletedRow[]) => [...new Set(rows.map((r) => r.data.expense.currency))];
/** The record asked for comes first, then its refunds. */
const refundIdsIn = (rows: DeletedRow[]) => rows.slice(1).map((r) => r.recordId);

/** Moves the record, and the refunds that went with it, back into the ledger. */
async function restoreRows(tx: Tx, groupId: number, recordId: number): Promise<DeletedRow[]> {
  // The lock settles two members restoring at once: the second finds the row gone.
  const [target] = await tx
    .select()
    .from(deletedRecords)
    .where(and(eq(deletedRecords.recordId, recordId), eq(deletedRecords.groupId, groupId)))
    .for("update");
  if (!target) {
    const [live] = await tx
      .select({ id: expenses.id })
      .from(expenses)
      .where(and(eq(expenses.id, recordId), anyLedger(groupId)));
    throw live
      ? new ConflictError(RESTORE_REFUSED.already)
      : new NotFoundError(RESTORE_REFUSED.gone);
  }
  const refunds =
    target.type === "expense"
      ? await tx
          .select()
          .from(deletedRecords)
          .where(comesWith(recordId))
          .orderBy(asc(deletedRecords.recordId))
          .for("update")
      : [];
  if (target.type === "refund") await requireParent(tx, groupId, target.refundOfExpenseId!);

  const [group] = await tx
    .select({ settlementCurrency: groups.settlementCurrency })
    .from(groups)
    .where(eq(groups.id, groupId));

  const all = [target, ...refunds];
  // The expense first: its refunds point at it.
  for (const row of all) await insertRecord(tx, row, group.settlementCurrency);
  await tx.delete(deletedRecords).where(
    inArray(
      deletedRecords.recordId,
      all.map((r) => r.recordId),
    ),
  );
  return all;
}

/** A refund needs its expense in the current ledger, locked so it can't go meanwhile. */
async function requireParent(tx: Tx, groupId: number, expenseId: number): Promise<void> {
  try {
    await lockParent(tx, groupId, expenseId);
  } catch (err) {
    if (err instanceof ArchivedRecordError) {
      throw new ConflictError(RESTORE_REFUSED.parentArchived);
    }
    if (err instanceof NotFoundError) throw new ConflictError(RESTORE_REFUSED.parentDeleted);
    throw err;
  }
}

/** Puts one record's rows back. */
async function insertRecord(tx: Tx, row: DeletedRow, settlementCurrency: string): Promise<void> {
  const { expense, splits, receipts } = row.data;
  const expenseId = row.recordId;

  let payers = row.data.payers;
  if (row.type === "refund" && expense.refundSplit !== "custom") {
    const parent = await loadParent(tx, row.groupId, row.refundOfExpenseId!);
    const shares = ratioShares(n(expense.amount), parent?.splits ?? []);
    if (shares.length > 0) {
      payers = shares.map((s) => ({ payerId: s.userId, amount: s.amount.toFixed(2) }));
    }
  }
  // Before the legs go in: a removed member without an account has no `users` row to point at.
  await assertStillMembers(tx, row, [
    ...payers.map((p) => p.payerId),
    ...splits.map((s) => s.debtorId),
  ]);

  const stalePin = expense.fxQuote != null && expense.fxQuote !== settlementCurrency;
  await tx.insert(expenses).values({
    ...expense,
    id: expenseId,
    groupId: row.groupId,
    type: row.type,
    refundOfExpenseId: row.refundOfExpenseId,
    noticeMessageId: row.noticeMessageId,
    ...(stalePin && { fxRate: null, fxQuote: null }),
    createdAt: new Date(expense.createdAt),
    updatedAt: new Date(),
  });
  if (payers.length > 0) {
    await tx.insert(expensePayers).values(payers.map((p) => ({ ...p, expenseId })));
  }
  if (splits.length > 0) {
    await tx.insert(expenseSplits).values(splits.map((s) => ({ ...s, expenseId })));
  }
  if (receipts.length > 0) {
    await tx.insert(expenseReceipts).values(receipts.map((r) => ({ ...r, expenseId })));
  }
}

/** Refuses (409), naming them, when anyone in `userIds` has left the group. */
async function assertStillMembers(tx: Tx, row: DeletedRow, userIds: number[]): Promise<void> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return;
  const present = await tx
    .select({ userId: groupMembers.userId })
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, row.groupId), inArray(groupMembers.userId, ids)));
  const members = new Set(present.map((m) => m.userId));
  const missing = ids.filter((id) => !members.has(id));
  if (missing.length === 0) return;

  const profiles = await tx
    .select({
      userId: users.id,
      displayName: users.displayName,
      firstName: users.firstName,
      lastName: users.lastName,
      username: users.username,
    })
    .from(users)
    .where(inArray(users.id, missing));
  const names = new Map(profiles.map((p) => [p.userId, labelUser(p)]));
  if (names.size < missing.length) {
    // A member without an account is erased when removed; the log still has the name.
    const [log] = await tx
      .select({ before: recordAuditLog.before })
      .from(recordAuditLog)
      .where(and(eq(recordAuditLog.recordId, row.recordId), eq(recordAuditLog.action, "deleted")))
      .orderBy(desc(recordAuditLog.id))
      .limit(1);
    const before = log?.before as RecordSnapshot | null | undefined;
    for (const { user } of [...(before?.payers ?? []), ...(before?.splits ?? [])]) {
      if (!names.has(user.userId)) names.set(user.userId, labelUser(user));
    }
  }
  throw new ConflictError(membersLeftText(missing.map((id) => names.get(id) ?? FORMER_MEMBER)));
}
