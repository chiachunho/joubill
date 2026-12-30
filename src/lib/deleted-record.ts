import { planMerge } from "@/lib/member-merge";
import { n } from "@/lib/money";

/**
 * What `deleted_records.data` holds: a record's own columns and its rows in the child tables,
 * as they were (numerics as the strings Postgres gave). Pure; the reads and writes are in
 * `deleted-records-db.ts` and `records/restore.ts`.
 *
 * The keys are the schema's, and `expense` carries every column the row had apart from those
 * `deleted_records` keeps itself. A column added later is therefore kept without a change here,
 * and gets its default on a record deleted before it existed. One stored as a `Date` is the
 * exception: JSON turns it into text, so restoring has to parse it, as for `createdAt`.
 */
export type DeletedRecordData = {
  expense: {
    refundSplit: string | null;
    amount: string;
    currency: string;
    description: string | null;
    note: string | null;
    spentAt: string;
    createdBy: number;
    receiptFileId: string | null;
    fxRate: string | null;
    fxQuote: string | null;
    /** ISO instant. */
    createdAt: string;
  };
  payers: Array<{ payerId: number; amount: string }>;
  splits: Array<{
    debtorId: number;
    amount: string;
    shareType: string;
    splitValue: string | null;
  }>;
  receipts: Array<{ fileId: string; position: number }>;
};

/**
 * `data` with `fromId` folded into `toId`: the same merge a live record gets (`planMerge`), so a
 * record deleted before two people became one comes back as if it had been there.
 */
export function repointDeletedRecord(
  data: DeletedRecordData,
  fromId: number,
  toId: number,
): DeletedRecordData {
  const plan = planMerge({
    fromId,
    toId,
    // A row's position stands in for its id.
    payers: data.payers.map((p, id) => ({
      id,
      expenseId: 0,
      payerId: p.payerId,
      amount: n(p.amount),
    })),
    splits: data.splits.map((s, id) => ({
      id,
      expenseId: 0,
      debtorId: s.debtorId,
      amount: n(s.amount),
      shareType: s.shareType,
      splitValue: s.splitValue == null ? null : n(s.splitValue),
    })),
  });

  const payers = data.payers.flatMap((p, id) => {
    if (plan.payerMerge.some((m) => m.deleteId === id)) return [];
    const merged = plan.payerMerge.find((m) => m.keepId === id);
    if (merged) return [{ ...p, amount: merged.amount.toFixed(2) }];
    return [plan.payerRepoint.includes(id) ? { ...p, payerId: toId } : p];
  });
  const splits = data.splits.flatMap((s, id) => {
    if (plan.splitDelete.includes(id)) return [];
    const u = plan.splitUpdates.find((x) => x.id === id);
    if (!u) return [s];
    return [
      {
        debtorId: u.debtorId ?? s.debtorId,
        amount: u.amount?.toFixed(2) ?? s.amount,
        shareType: u.shareType ?? s.shareType,
        splitValue:
          u.splitValue === undefined
            ? s.splitValue
            : u.splitValue === null
              ? null
              : String(u.splitValue),
      },
    ];
  });
  return {
    ...data,
    expense: {
      ...data.expense,
      createdBy: data.expense.createdBy === fromId ? toId : data.expense.createdBy,
    },
    payers,
    splits,
  };
}

/** Why a record can't be restored, in the words every surface shows. */
export const RESTORE_REFUSED = {
  already: "已經復原了",
  gone: "這筆紀錄找不到，無法復原",
  parentDeleted: "要先復原原本的支出",
  parentArchived: "原本的支出已封存，無法復原",
} as const;

/** 「大文已不在群組裡，這筆無法復原」 */
export function membersLeftText(names: string[]): string {
  return `${names.join("、")}已不在群組裡，這筆無法復原`;
}
