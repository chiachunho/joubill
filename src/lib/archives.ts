/**
 * 封存的帳 (issue #210): moving a set of records that nets to zero out of the group's current
 * ledger, freezing each at the rate it converted at that day, and the operations on archives
 * afterwards (list, rename, merge). There is deliberately no un-archive. Pure rules are in
 * `archive-plan.ts`; design in `docs/architecture/archives.md`.
 */

import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";

import { db } from "@/db";
import { expensePayers, expenses, expenseSplits, groups, ledgerArchives, users } from "@/db/schema";
import { defaultArchiveName } from "@/lib/archive-text";
import { BadRequestError, ConflictError, NotFoundError } from "@/lib/auth/errors";
import { type GroupRateContext, loadGroupRateContext, resolveRate } from "@/lib/fx";
import { archiveLedger, currentLedger } from "@/lib/ledger";
import { n } from "@/lib/money";
import { displayName } from "@/lib/profile";
import { type Actor, logArchiveEvent, type Tx } from "@/lib/record-mutation";
import type { SettlementMode } from "@/lib/settlement-mode";

import { type ArchiveCandidate, selectionPeriod, selectionProblem } from "./archive-plan";

type Exec = Tx | typeof db;

/** A record of the current ledger, as the selection page shows it. */
export type CandidateRecord = ArchiveCandidate & {
  description: string | null;
  amount: number;
  currency: string;
  /** Who paid (a settlement's sender, a refund's sharers), for the row's avatars. */
  payerIds: number[];
  /** Who owes (a settlement's receiver, a refund's recipient). */
  debtorIds: number[];
};

export type CandidatesResponse = {
  /** For the default archive name (`defaultArchiveName`). */
  groupTitle: string;
  settlementCurrency: string;
  settlementMode: SettlementMode;
  records: CandidateRecord[];
};

type RawRecord = {
  id: number;
  type: string;
  refundOf: number | null;
  description: string | null;
  amount: string;
  currency: string;
  spentAt: string;
  fxRate: string | null;
  fxQuote: string | null;
};

const rateKey = (r: RawRecord) => `${r.currency}|${r.spentAt}|${r.fxRate ?? ""}|${r.fxQuote ?? ""}`;

/** The group's current-ledger records (or just `ids`), with each person's legs. */
async function loadRaw(exec: Exec, groupId: number, ids?: number[]) {
  const where = ids
    ? and(currentLedger(groupId), inArray(expenses.id, ids))
    : currentLedger(groupId);
  const records: RawRecord[] = await exec
    .select({
      id: expenses.id,
      type: expenses.type,
      refundOf: expenses.refundOfExpenseId,
      description: expenses.description,
      amount: expenses.amount,
      currency: expenses.currency,
      spentAt: expenses.spentAt,
      fxRate: expenses.fxRate,
      fxQuote: expenses.fxQuote,
    })
    .from(expenses)
    .where(where)
    .orderBy(asc(expenses.spentAt), asc(expenses.id));
  const recordIds = records.map((r) => r.id);
  if (recordIds.length === 0) return { records, paid: [], owed: [] };
  const [paid, owed] = await Promise.all([
    exec
      .select({
        id: expensePayers.expenseId,
        userId: expensePayers.payerId,
        amount: expensePayers.amount,
      })
      .from(expensePayers)
      .where(inArray(expensePayers.expenseId, recordIds)),
    exec
      .select({
        id: expenseSplits.expenseId,
        userId: expenseSplits.debtorId,
        amount: expenseSplits.amount,
      })
      .from(expenseSplits)
      .where(inArray(expenseSplits.expenseId, recordIds)),
  ]);
  return { records, paid, owed };
}

/** Each distinct rate the records need, resolved the way the balance resolves it. */
async function resolveRates(
  records: RawRecord[],
  quote: string,
  ctx: GroupRateContext,
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const r of records) {
    const key = rateKey(r);
    if (!out.has(key)) out.set(key, await resolveRate(r, quote, r.spentAt, ctx));
  }
  return out;
}

/** Records with their nets in the settlement currency; null when a rate is missing. */
function toCandidates(
  raw: Awaited<ReturnType<typeof loadRaw>>,
  rates: Map<string, number>,
): CandidateRecord[] | null {
  const nets = new Map<number, Map<number, number>>();
  const add = (id: number, userId: number, amount: number) => {
    const m = nets.get(id) ?? new Map<number, number>();
    m.set(userId, (m.get(userId) ?? 0) + amount);
    nets.set(id, m);
  };
  const payers = new Map<number, number[]>();
  const debtors = new Map<number, number[]>();
  const push = (m: Map<number, number[]>, id: number, userId: number) =>
    m.set(id, [...(m.get(id) ?? []), userId]);
  for (const p of raw.paid) {
    add(p.id, p.userId, n(p.amount));
    if (n(p.amount) !== 0) push(payers, p.id, p.userId);
  }
  for (const o of raw.owed) {
    add(o.id, o.userId, -n(o.amount));
    if (n(o.amount) !== 0) push(debtors, o.id, o.userId);
  }

  const out: CandidateRecord[] = [];
  for (const r of raw.records) {
    const rate = rates.get(rateKey(r));
    if (rate === undefined) return null;
    out.push({
      id: r.id,
      type: r.type,
      refundOf: r.refundOf,
      spentAt: r.spentAt,
      description: r.description,
      amount: n(r.amount),
      currency: r.currency,
      payerIds: payers.get(r.id) ?? [],
      debtorIds: debtors.get(r.id) ?? [],
      nets: [...(nets.get(r.id) ?? new Map<number, number>())].map(([userId, amount]) => ({
        userId,
        amount: amount * rate,
      })),
    });
  }
  return out;
}

async function loadGroup(exec: Exec, groupId: number, lock = false) {
  const q = exec
    .select({
      title: groups.title,
      settlementCurrency: groups.settlementCurrency,
      mode: groups.settlementMode,
    })
    .from(groups)
    .where(eq(groups.id, groupId));
  const [g] = lock ? await q.for("update") : await q;
  if (!g) throw new NotFoundError("group not found");
  return g;
}

/** The current ledger's records for the selection page, with each person's net on each. */
export async function loadArchiveCandidates(groupId: number): Promise<CandidatesResponse> {
  const [group, raw, ctx] = await Promise.all([
    loadGroup(db, groupId),
    loadRaw(db, groupId),
    loadGroupRateContext(groupId),
  ]);
  const rates = await resolveRates(raw.records, group.settlementCurrency, ctx);
  return {
    groupTitle: group.title,
    settlementCurrency: group.settlementCurrency,
    settlementMode: group.mode,
    records: toCandidates(raw, rates)!,
  };
}

const PROBLEM_MESSAGE = {
  empty: "no records to archive",
  splits_refund: "a refund must be archived with its expense",
  not_balanced: "the records do not net to zero for everyone",
} as const;

/**
 * Archives `recordIds`. The rates are resolved first, outside the transaction (a market rate
 * may need fetching); inside it the group row is locked, which serialises archiving and
 * merging, and the records' rows are locked, which makes an edit already under way finish
 * first and any later one refuse (`lockUnarchived`). The selection is then checked again on
 * what the rows say now, so a record edited in between can't slip in unbalanced: that answers
 * 409, and the page reloads and asks again.
 */
export async function createArchive(
  groupId: number,
  input: { recordIds: number[]; name?: string },
  actor: Actor,
): Promise<{ id: number; name: string; recordIds: number[] }> {
  const ids = [...new Set(input.recordIds)];
  const [group, ctx, before] = await Promise.all([
    loadGroup(db, groupId),
    loadGroupRateContext(groupId),
    loadRaw(db, groupId, ids),
  ]);
  if (before.records.length !== ids.length) {
    throw new ConflictError("some records are no longer in the current ledger");
  }
  const rates = await resolveRates(before.records, group.settlementCurrency, ctx);

  const result = await db.transaction(async (tx) => {
    const locked = await loadGroup(tx, groupId, true);
    if (locked.settlementCurrency !== group.settlementCurrency) {
      throw new ConflictError("the settlement currency changed");
    }
    await tx
      .select({ id: expenses.id })
      .from(expenses)
      .where(and(currentLedger(groupId), inArray(expenses.id, ids)))
      .for("update");
    // The picked records plus any refund recorded on them meanwhile, so one can't be left
    // behind in the current ledger pointing at an archived expense.
    const refunds = await tx
      .select({ id: expenses.id })
      .from(expenses)
      .where(and(currentLedger(groupId), inArray(expenses.refundOfExpenseId, ids)));
    const all = [...new Set([...ids, ...refunds.map((r) => r.id)])];
    const raw = await loadRaw(tx, groupId, all);
    if (raw.records.length !== all.length) {
      throw new ConflictError("some records are no longer in the current ledger");
    }
    const candidates = toCandidates(raw, rates);
    if (!candidates) throw new ConflictError("records changed while archiving");
    const picked = new Set(ids);
    const problem = selectionProblem(candidates, picked);
    if (problem) {
      // A refund added while the page was open shows up as a split unit: the page is stale.
      throw problem === "splits_refund" && refunds.some((r) => !picked.has(r.id))
        ? new ConflictError("a refund was recorded on a picked expense")
        : new ConflictError(PROBLEM_MESSAGE[problem]);
    }

    const period = selectionPeriod(candidates, picked)!;
    const name = input.name?.trim() || defaultArchiveName(group.title, period);
    const [archive] = await tx
      .insert(ledgerArchives)
      .values({
        groupId,
        name,
        settlementCurrency: group.settlementCurrency,
        settlementMode: locked.mode,
        fromDay: period.from,
        toDay: period.to,
        createdBy: actor.userId,
      })
      .returning({ id: ledgerArchives.id });

    const byRate = new Map<string, number[]>();
    for (const r of raw.records) {
      const key = rates.get(rateKey(r))!.toFixed(10);
      byRate.set(key, [...(byRate.get(key) ?? []), r.id]);
    }
    for (const [rate, recordIds] of byRate) {
      await tx
        .update(expenses)
        .set({ archiveId: archive.id, archivedRate: rate })
        .where(and(currentLedger(groupId), inArray(expenses.id, recordIds)));
    }
    return { id: archive.id, name, recordIds: raw.records.map((r) => r.id) };
  });

  await logArchiveEvent(groupId, actor, {
    kind: "ledgerArchived",
    archiveId: result.id,
    name: result.name,
    recordIds: result.recordIds,
  });
  return result;
}

export type ArchiveSummary = {
  id: number;
  name: string;
  settlementCurrency: string;
  settlementMode: SettlementMode;
  fromDay: string;
  toDay: string;
  recordCount: number;
  /** How many of each kind, for the summary's 「支出 41 · 還款 5 · 退稅 2」. */
  counts: { expense: number; settlement: number; refund: number };
  /** Expenses minus refunds, at the frozen rates, in `settlementCurrency`. */
  expenseTotal: number;
  createdAt: string;
  createdByName: string;
};

const SUMMARY = {
  id: ledgerArchives.id,
  name: ledgerArchives.name,
  settlementCurrency: ledgerArchives.settlementCurrency,
  settlementMode: ledgerArchives.settlementMode,
  fromDay: ledgerArchives.fromDay,
  toDay: ledgerArchives.toDay,
  createdAt: ledgerArchives.createdAt,
  creatorDisplayName: users.displayName,
  creatorFirstName: users.firstName,
  creatorLastName: users.lastName,
  creatorUsername: users.username,
};

async function summarise(
  rows: Array<{
    id: number;
    name: string;
    settlementCurrency: string;
    settlementMode: SettlementMode;
    fromDay: string;
    toDay: string;
    createdAt: Date;
    creatorDisplayName: string | null;
    creatorFirstName: string | null;
    creatorLastName: string | null;
    creatorUsername: string | null;
  }>,
): Promise<ArchiveSummary[]> {
  if (rows.length === 0) return [];
  const totals = await db
    .select({
      archiveId: expenses.archiveId,
      count: sql<number>`count(*)::int`,
      expenses: sql<number>`count(*) filter (where ${expenses.type} = 'expense')::int`,
      settlements: sql<number>`count(*) filter (where ${expenses.type} = 'settlement')::int`,
      refunds: sql<number>`count(*) filter (where ${expenses.type} = 'refund')::int`,
      total: sql<string>`coalesce(sum(case ${expenses.type}
        when 'expense' then ${expenses.amount} * ${expenses.archivedRate}
        when 'refund' then -${expenses.amount} * ${expenses.archivedRate}
        else 0 end), 0)`,
    })
    .from(expenses)
    .where(
      inArray(
        expenses.archiveId,
        rows.map((r) => r.id),
      ),
    )
    .groupBy(expenses.archiveId);
  const byId = new Map(totals.map((t) => [t.archiveId, t]));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    settlementCurrency: r.settlementCurrency,
    settlementMode: r.settlementMode,
    fromDay: r.fromDay,
    toDay: r.toDay,
    recordCount: byId.get(r.id)?.count ?? 0,
    counts: {
      expense: byId.get(r.id)?.expenses ?? 0,
      settlement: byId.get(r.id)?.settlements ?? 0,
      refund: byId.get(r.id)?.refunds ?? 0,
    },
    expenseTotal: Math.round(n(byId.get(r.id)?.total ?? "0") * 100) / 100,
    createdAt: r.createdAt.toISOString(),
    createdByName: displayName({
      displayName: r.creatorDisplayName,
      firstName: r.creatorFirstName,
      lastName: r.creatorLastName,
      username: r.creatorUsername,
    }),
  }));
}

/** The group's archives, the most recent period first. */
export async function listArchives(groupId: number): Promise<ArchiveSummary[]> {
  const rows = await db
    .select(SUMMARY)
    .from(ledgerArchives)
    .innerJoin(users, eq(users.id, ledgerArchives.createdBy))
    .where(eq(ledgerArchives.groupId, groupId))
    .orderBy(desc(ledgerArchives.toDay), desc(ledgerArchives.id));
  return summarise(rows);
}

/** How many records the group's current ledger holds, for 「目前的帳 · N 筆」 in the pickers. */
export async function countCurrentRecords(groupId: number): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(expenses)
    .where(currentLedger(groupId));
  return row?.count ?? 0;
}

/** One archive of the group; 404 when it isn't one (or is another group's). */
export async function getArchive(groupId: number, archiveId: number): Promise<ArchiveSummary> {
  const rows = await db
    .select(SUMMARY)
    .from(ledgerArchives)
    .innerJoin(users, eq(users.id, ledgerArchives.createdBy))
    .where(and(eq(ledgerArchives.groupId, groupId), eq(ledgerArchives.id, archiveId)));
  const [summary] = await summarise(rows);
  if (!summary) throw new NotFoundError("archive not found");
  return summary;
}

/** The archive's settlement currency and period, for reading its records at their frozen rates. */
export async function archiveBasics(
  groupId: number,
  archiveId: number,
): Promise<{ currency: string; fromDay: string; toDay: string }> {
  const [row] = await db
    .select({
      currency: ledgerArchives.settlementCurrency,
      fromDay: ledgerArchives.fromDay,
      toDay: ledgerArchives.toDay,
    })
    .from(ledgerArchives)
    .where(and(eq(ledgerArchives.groupId, groupId), eq(ledgerArchives.id, archiveId)));
  if (!row) throw new NotFoundError("archive not found");
  return row;
}

/** The archive's settlement currency, for reading its records at their frozen rates. */
export async function archiveCurrency(groupId: number, archiveId: number): Promise<string> {
  return (await archiveBasics(groupId, archiveId)).currency;
}

export async function renameArchive(
  groupId: number,
  archiveId: number,
  name: string,
  actor: Actor,
): Promise<void> {
  const [row] = await db
    .select({ name: ledgerArchives.name })
    .from(ledgerArchives)
    .where(and(eq(ledgerArchives.groupId, groupId), eq(ledgerArchives.id, archiveId)));
  if (!row) throw new NotFoundError("archive not found");
  if (row.name === name) return;
  await db.update(ledgerArchives).set({ name }).where(eq(ledgerArchives.id, archiveId));
  await logArchiveEvent(groupId, actor, {
    kind: "archiveRenamed",
    archiveId,
    from: row.name,
    to: name,
  });
}

/**
 * Folds archive `fromId` into `intoId`: its records move over, the period widens to cover both,
 * and `fromId` is gone. Irreversible, like archiving. Only archives in the same settlement
 * currency merge, because each record's frozen rate converts into its own archive's currency.
 */
export async function mergeArchives(
  groupId: number,
  intoId: number,
  fromId: number,
  actor: Actor,
): Promise<{ name: string; fromName: string; recordIds: number[] }> {
  if (intoId === fromId) throw new BadRequestError("cannot merge an archive into itself");
  const result = await db.transaction(async (tx) => {
    await loadGroup(tx, groupId, true);
    const rows = await tx
      .select({
        id: ledgerArchives.id,
        name: ledgerArchives.name,
        currency: ledgerArchives.settlementCurrency,
        fromDay: ledgerArchives.fromDay,
        toDay: ledgerArchives.toDay,
      })
      .from(ledgerArchives)
      .where(
        and(eq(ledgerArchives.groupId, groupId), inArray(ledgerArchives.id, [intoId, fromId])),
      );
    const into = rows.find((r) => r.id === intoId);
    const from = rows.find((r) => r.id === fromId);
    if (!into || !from) throw new NotFoundError("archive not found");
    if (into.currency !== from.currency) {
      throw new BadRequestError("archives in different settlement currencies cannot be merged");
    }
    const moved = await tx
      .update(expenses)
      .set({ archiveId: intoId })
      .where(archiveLedger(groupId, fromId))
      .returning({ id: expenses.id });
    await tx
      .update(ledgerArchives)
      .set({
        fromDay: from.fromDay < into.fromDay ? from.fromDay : into.fromDay,
        toDay: from.toDay > into.toDay ? from.toDay : into.toDay,
      })
      .where(eq(ledgerArchives.id, intoId));
    await tx.delete(ledgerArchives).where(eq(ledgerArchives.id, fromId));
    return { name: into.name, fromName: from.name, recordIds: moved.map((m) => m.id) };
  });

  await logArchiveEvent(groupId, actor, {
    kind: "archivesMerged",
    archiveId: intoId,
    name: result.name,
    fromName: result.fromName,
    recordIds: result.recordIds,
  });
  return result;
}

/** The archive's newest record ids, for refreshing their chat cards after a rename. */
export async function newestArchivedIds(
  groupId: number,
  archiveId: number,
  limit: number,
): Promise<number[]> {
  const rows = await db
    .select({ id: expenses.id })
    .from(expenses)
    .where(archiveLedger(groupId, archiveId))
    .orderBy(desc(expenses.id))
    .limit(limit);
  return rows.map((r) => r.id);
}

/** Whether the record is archived, for paths that read a record before any write. */
export async function isArchived(recordId: number): Promise<boolean> {
  const [row] = await db
    .select({ archived: sql<boolean>`${expenses.archiveId} is not null` })
    .from(expenses)
    .where(eq(expenses.id, recordId));
  return row?.archived ?? false;
}

/** The archive a record is in, as the record's detail endpoint returns it. */
export type ArchiveRef = {
  id: number;
  name: string;
  /** The archive's settlement currency, which `rate` converts into. */
  currency: string;
  /** The record's frozen rate into `currency` (1 for a record already in it). */
  rate: number;
};

/** The archive a record is in, for its edit form's read-only note; null in the current ledger. */
export async function loadArchiveRef(recordId: number): Promise<ArchiveRef | null> {
  const [row] = await db
    .select({
      id: ledgerArchives.id,
      name: ledgerArchives.name,
      currency: ledgerArchives.settlementCurrency,
      rate: expenses.archivedRate,
    })
    .from(expenses)
    .innerJoin(ledgerArchives, eq(ledgerArchives.id, expenses.archiveId))
    .where(eq(expenses.id, recordId));
  if (!row) return null;
  return { id: row.id, name: row.name, currency: row.currency, rate: n(row.rate ?? "1") };
}
