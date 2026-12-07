/**
 * The pure half of 封存 (issue #210): which records may be archived together. An archive must
 * net to zero for every person, or the current ledger left behind would no longer agree with
 * what everyone actually owes; and a refund moves with its expense, since the two only make
 * sense together. Used by the server, which decides, and by the selection page, which shows
 * the same numbers live as boxes are ticked, so the two can't disagree about what balances.
 */

import { DUST_CENTS } from "./settlement-core";

export type ArchiveCandidate = {
  id: number;
  type: string;
  /** For a refund, the expense it came back on; it is archived with it. */
  refundOf: number | null;
  spentAt: string;
  /** Each person's paid − owed on this record, in the settlement currency (not rounded). */
  nets: Array<{ userId: number; amount: number }>;
};

/** Each person's net over the picked records, in the settlement currency (not rounded). */
export function selectionNets(
  candidates: readonly ArchiveCandidate[],
  ids: ReadonlySet<number>,
): Map<number, number> {
  const out = new Map<number, number>();
  for (const c of candidates) {
    if (!ids.has(c.id)) continue;
    for (const leg of c.nets) out.set(leg.userId, (out.get(leg.userId) ?? 0) + leg.amount);
  }
  return out;
}

/**
 * Whether everyone nets to zero: within `DUST_CENTS`, the same tolerance settle-up treats as
 * square, so a ledger `/settle` calls settled can always be archived whole.
 */
export function isBalanced(nets: ReadonlyMap<number, number>): boolean {
  for (const amount of nets.values()) {
    if (Math.abs(Math.round(amount * 100)) > DUST_CENTS) return false;
  }
  return true;
}

/** Each record's unit: an expense with its refunds, or a record on its own. */
function unitKey(c: ArchiveCandidate): number {
  return c.refundOf ?? c.id;
}

/** The ids of `id`'s unit: ticking an expense ticks its refunds, and a refund its expense. */
export function unitOf(candidates: readonly ArchiveCandidate[], id: number): number[] {
  const self = candidates.find((c) => c.id === id);
  if (!self) return [];
  const key = unitKey(self);
  return candidates.filter((c) => unitKey(c) === key).map((c) => c.id);
}

/** True when a refund is picked without its expense or the other way round. */
export function splitsAUnit(
  candidates: readonly ArchiveCandidate[],
  ids: ReadonlySet<number>,
): boolean {
  const picked = new Map<number, boolean>();
  for (const c of candidates) {
    const key = unitKey(c);
    const was = picked.get(key);
    const is = ids.has(c.id);
    if (was !== undefined && was !== is) return true;
    picked.set(key, is);
  }
  return false;
}

/**
 * What the selection page starts with: the longest run of records, oldest first, after which
 * everyone was square. When the whole ledger is settled that is every record; when someone
 * added a record before anyone archived, it is everything before it. A unit (an expense and its
 * refunds) sits at its latest record, so a refund dated later never splits it. Empty when no
 * prefix balances.
 */
export function defaultSelection(candidates: readonly ArchiveCandidate[]): number[] {
  const units = new Map<number, { day: string; id: number; members: ArchiveCandidate[] }>();
  for (const c of candidates) {
    const key = unitKey(c);
    const u = units.get(key) ?? { day: c.spentAt, id: c.id, members: [] };
    if (c.spentAt > u.day || (c.spentAt === u.day && c.id > u.id)) {
      u.day = c.spentAt;
      u.id = c.id;
    }
    u.members.push(c);
    units.set(key, u);
  }
  const ordered = [...units.values()].sort((a, b) =>
    a.day === b.day ? a.id - b.id : a.day < b.day ? -1 : 1,
  );

  const running = new Map<number, number>();
  let best = 0;
  ordered.forEach((u, i) => {
    for (const c of u.members) {
      for (const leg of c.nets) {
        running.set(leg.userId, (running.get(leg.userId) ?? 0) + leg.amount);
      }
    }
    if (isBalanced(running)) best = i + 1;
  });
  return ordered.slice(0, best).flatMap((u) => u.members.map((c) => c.id));
}

/** The first and last day of the picked records (`YYYY-MM-DD`); null when none are picked. */
export function selectionPeriod(
  candidates: readonly ArchiveCandidate[],
  ids: ReadonlySet<number>,
): { from: string; to: string } | null {
  let from: string | null = null;
  let to: string | null = null;
  for (const c of candidates) {
    if (!ids.has(c.id)) continue;
    if (from === null || c.spentAt < from) from = c.spentAt;
    if (to === null || c.spentAt > to) to = c.spentAt;
  }
  return from && to ? { from, to } : null;
}

/** Why a selection can't be archived, or null when it can. */
export type SelectionProblem = "empty" | "splits_refund" | "not_balanced";

export function selectionProblem(
  candidates: readonly ArchiveCandidate[],
  ids: ReadonlySet<number>,
): SelectionProblem | null {
  if (!candidates.some((c) => ids.has(c.id))) return "empty";
  if (splitsAUnit(candidates, ids)) return "splits_refund";
  if (!isBalanced(selectionNets(candidates, ids))) return "not_balanced";
  return null;
}

/** An archive's name when none is given: its period, 「2026/03/01 – 2026/05/31」. */
export function defaultArchiveName(period: { from: string; to: string }): string {
  const fmt = (d: string) => d.replaceAll("-", "/");
  return period.from === period.to ? fmt(period.from) : `${fmt(period.from)} – ${fmt(period.to)}`;
}
