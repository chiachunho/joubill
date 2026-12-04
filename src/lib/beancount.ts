/**
 * Render Joubill records as beancount transactions, from the **personal-ledger
 * perspective** of one user (U), for the group's beancount export (issue #117).
 *
 * Three accounts, configurable per (user, group) (see docs/architecture/exports.md):
 * - expenses (`Expenses:Uncategorized`) — U's own share of consumption.
 * - cash (`Assets:Cash`)                — cash U actually moved.
 * - event (`Assets:Receivable:<group>`) — everything between U and the rest of the
 *   group, in one account. Its balance is U's net balance in the group, the same
 *   number the app's balance page shows.
 *
 * One event account rather than one receivable per person, on purpose: settle-up
 * suggestions minimise transfers, so they routinely have U pay someone U never owed
 * directly. Per-person receivables would then never return to zero even after U is
 * fully settled; a single account does.
 *
 * The transaction always balances in the record's own currency. When `fx` is
 * supplied, every posting also carries an `@ <rate> <quote>` price so it balances
 * in the group's settlement currency too.
 *
 * Pure (no DB, no fetch): the caller resolves rates and accounts.
 */

import { formatUtcMinute } from "@/lib/csv";
import { snapshotDay } from "@/lib/day";
import { BEANCOUNT_LEAF_RE } from "@/lib/zod";

export type BeancountParty = { userId: number; amount: number };

export type BeancountRecord = {
  /** The record id, written as `joubill_id` metadata so a re-import can be deduplicated. */
  id: number;
  type: "expense" | "settlement" | "refund";
  amount: number;
  currency: string;
  description: string | null;
  /** 備註, written as `note` metadata. Optional: older audit snapshots have none. */
  note?: string | null;
  /** `YYYY-MM-DD`; an audit snapshot from before the date column may hold an ISO timestamp. */
  spentAt: string;
  payers: BeancountParty[];
  splits: BeancountParty[];
};

/**
 * FX context for converting into the group settlement currency:
 * - `null` / `undefined` — no conversion (record is already in the settlement currency).
 * - `{ quote, rate }` — annotate every posting with `@ rate quote`.
 */
export type BeancountFx = { quote: string; rate: number } | null | undefined;

export type BeancountAccounts = {
  expenses: string;
  cash: string;
  event: string;
};

/** Defaults for the two accounts that don't depend on the group. */
export const DEFAULT_EXPENSES_ACCOUNT = "Expenses:Uncategorized";
export const DEFAULT_CASH_ACCOUNT = "Assets:Cash";
/** The event account is `<prefix>:<leaf from the group title>`. */
export const DEFAULT_EVENT_PREFIX = "Assets:Receivable";

/**
 * A valid account leaf from a group title: letters and digits only (any script,
 * since the settings form accepts e.g. `Assets:Flow:現金`), first letter upper-cased.
 * Falls back to `Group<id>` when nothing usable is left (a title of only emoji).
 */
export function eventAccountLeaf(title: string, groupId: number): string {
  const cleaned = title.replace(/[^\p{L}\p{N}]/gu, "");
  const leaf = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  return BEANCOUNT_LEAF_RE.test(leaf) ? leaf : `Group${groupId}`;
}

export function defaultEventAccount(title: string, groupId: number): string {
  return `${DEFAULT_EVENT_PREFIX}:${eventAccountLeaf(title, groupId)}`;
}

/** A saved config row (any column may be unset) resolved against the defaults. */
export function resolveBeancountAccounts(
  row: {
    expensesAccount?: string | null;
    cashAccount?: string | null;
    eventAccount?: string | null;
  } | null,
  group: { id: number; title: string },
): BeancountAccounts {
  return {
    expenses: row?.expensesAccount || DEFAULT_EXPENSES_ACCOUNT,
    cash: row?.cashAccount || DEFAULT_CASH_ACCOUNT,
    event: row?.eventAccount || defaultEventAccount(group.title, group.id),
  };
}

type Posting = { account: string; amount: number };

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function sumFor(parties: BeancountParty[], userId: number): number {
  return parties.reduce((s, p) => (p.userId === userId ? s + p.amount : s), 0);
}

/**
 * U's postings for a record, or `null` when the record doesn't touch U's ledger
 * (U neither paid nor shares an expense; a settlement between two other people,
 * or one from U to U left behind by an account merge).
 */
export function recordPostings(
  record: BeancountRecord,
  userId: number,
  accounts: BeancountAccounts,
): Posting[] | null {
  if (record.type === "settlement") {
    const fromId = record.payers[0]?.userId;
    const toId = record.splits[0]?.userId;
    if (fromId === toId) return null;
    const amount = round2(record.amount);
    // U repays: the group owes U less (event up), cash goes out.
    if (userId === fromId) {
      return [
        { account: accounts.event, amount },
        { account: accounts.cash, amount: -amount },
      ];
    }
    // U is repaid: cash comes in, the group owes U less.
    if (userId === toId) {
      return [
        { account: accounts.cash, amount },
        { account: accounts.event, amount: -amount },
      ];
    }
    return null;
  }

  if (record.type === "refund") {
    // A refund's payers are what each person gets back (their cost goes down) and its
    // sole split is who the money landed with (cash comes in).
    const back = round2(sumFor(record.payers, userId));
    const received = round2(sumFor(record.splits, userId));
    if (back === 0 && received === 0) return null;
    const event = round2(back - received);
    const postings: Posting[] = [];
    if (back !== 0) postings.push({ account: accounts.expenses, amount: 0 - back });
    if (received !== 0) postings.push({ account: accounts.cash, amount: received });
    if (event !== 0) postings.push({ account: accounts.event, amount: event });
    return postings;
  }

  const paid = round2(sumFor(record.payers, userId));
  const owed = round2(sumFor(record.splits, userId));
  if (paid === 0 && owed === 0) return null;
  // The event leg is the difference of the two rounded legs, so the
  // transaction balances exactly and no rounding residual needs folding.
  const event = round2(paid - owed);
  const postings: Posting[] = [];
  if (owed !== 0) postings.push({ account: accounts.expenses, amount: owed });
  if (paid !== 0) postings.push({ account: accounts.cash, amount: -paid });
  if (event !== 0) postings.push({ account: accounts.event, amount: event });
  return postings;
}

/** Every amount flipped: the entry that cancels `postings` out. */
export function negatePostings(postings: Posting[]): Posting[] {
  // `0 - x` rather than `-x`, which would turn a zero into -0 and print "-0.00".
  return postings.map((p) => ({ account: p.account, amount: 0 - p.amount }));
}

/**
 * How a transaction is marked when it is part of a correction (issue #124):
 * `correction` becomes the `joubill_correction` metadata line, `reverse` cancels
 * the record's postings instead of repeating them.
 */
export type BeancountMark = { correction?: "edited" | "deleted"; reverse?: boolean };

function escapeString(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/[\r\n]+/g, " ")
    .trim();
}

/** The day a record is on, which is what the CSV export prints too. */
export function beancountDate(spentAt: string): string {
  return snapshotDay(spentAt);
}

/** Format an FX rate compactly (trim trailing zeros, no scientific notation). */
function formatRate(rate: number): string {
  let s = rate.toFixed(10);
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  return s;
}

/**
 * Render one record as a beancount transaction from `userId`'s perspective, or
 * `null` when it doesn't touch their ledger (see {@link recordPostings}).
 * `narration` overrides the record's description (the export names the two
 * people of a settlement, which has no description of its own).
 */
export function recordToBeancount(
  record: BeancountRecord,
  userId: number,
  accounts: BeancountAccounts,
  fx?: BeancountFx,
  narration?: string,
  mark?: BeancountMark,
): string | null {
  const found = recordPostings(record, userId, accounts);
  if (!found) return null;
  const postings = mark?.reverse ? negatePostings(found) : found;

  const text = narration ?? record.description ?? "";
  const lines = [
    `${beancountDate(record.spentAt)} * "${escapeString(text)}"`,
    `  joubill_id: "${record.id}"`,
  ];
  if (mark?.correction) lines.push(`  joubill_correction: "${mark.correction}"`);
  if (record.note) lines.push(`  note: "${escapeString(record.note)}"`);

  const showPrice = !!fx && fx.quote !== record.currency;
  const amountStrs = postings.map((p) => p.amount.toFixed(2));
  const accountWidth = Math.max(...postings.map((p) => p.account.length));
  const amountWidth = Math.max(...amountStrs.map((s) => s.length));
  postings.forEach((p, i) => {
    const price = showPrice ? ` @ ${formatRate(fx!.rate)} ${fx!.quote}` : "";
    lines.push(
      `  ${p.account.padEnd(accountWidth)}  ${amountStrs[i].padStart(amountWidth)} ${record.currency}${price}`,
    );
  });
  return lines.join("\n");
}

export type BeancountExportRange =
  | { kind: "new"; since: Date | null }
  | { kind: "all" }
  | { kind: "custom"; from: string; to: string };

export type BeancountExportInput = {
  groupTitle: string;
  settlementCurrency: string;
  userId: number;
  accounts: BeancountAccounts;
  range: BeancountExportRange;
  /** Oldest first. `rate` converts to the group default; `narration` as for {@link recordToBeancount}. */
  records: { record: BeancountRecord; rate: number; narration?: string }[];
  /**
   * Corrections to records an earlier export already covered (issue #124), one group
   * per record: the reversal of the exported version, then the current one.
   */
  corrections?: CorrectionGroup[];
  now: Date;
};

export type CorrectionEntry = {
  record: BeancountRecord;
  rate: number;
  narration?: string;
  correction: "edited" | "deleted";
  reverse: boolean;
};
export type CorrectionGroup = CorrectionEntry[];

function rangeLabel(range: BeancountExportRange): string {
  if (range.kind === "all") return "全部";
  if (range.kind === "custom") {
    return `消費日期 ${range.from} ~ ${range.to}`;
  }
  return range.since ? `${formatUtcMinute(range.since)} UTC 之後新增的紀錄` : "全部（第一次匯出）";
}

/**
 * The whole export file: a comment header, the `open` directives, then one
 * transaction per record that touches U's ledger. Returns the counts too, so
 * the page's preview and the file can't disagree about what is in it.
 *
 * `open` is written live only for the event account and only when the file
 * starts the ledger (everything, or a first export), since a second `open` of the
 * same account is an error in beancount. Expenses and Cash are almost always
 * opened already in the user's own ledger, so they are commented out.
 */
export function groupToBeancount(input: BeancountExportInput): {
  text: string;
  included: number;
  /** Records an earlier export covered that this file corrects. */
  corrected: number;
  skipped: number;
} {
  const entries: string[] = [];
  let firstDate: string | null = null;
  for (const { record, rate, narration } of input.records) {
    const fx =
      record.currency === input.settlementCurrency
        ? null
        : { quote: input.settlementCurrency, rate };
    const entry = recordToBeancount(record, input.userId, input.accounts, fx, narration);
    if (!entry) continue;
    entries.push(entry);
    firstDate ??= beancountDate(record.spentAt);
  }
  const included = entries.length;
  const skipped = input.records.length - included;

  const fixes: string[] = [];
  let corrected = 0;
  for (const group of input.corrections ?? []) {
    const rendered = group.flatMap((e) => {
      const fx =
        e.record.currency === input.settlementCurrency
          ? null
          : { quote: input.settlementCurrency, rate: e.rate };
      const out = recordToBeancount(e.record, input.userId, input.accounts, fx, e.narration, {
        correction: e.correction,
        reverse: e.reverse,
      });
      return out ? [out] : [];
    });
    if (rendered.length === 0) continue;
    fixes.push(...rendered);
    corrected += 1;
  }

  const startsLedger =
    input.range.kind === "all" || (input.range.kind === "new" && input.range.since === null);
  const openDate = firstDate ?? beancountDate(input.now.toISOString());
  const lines = [
    `; 揪帳 · ${escapeString(input.groupTitle)}`,
    `; 匯出時間 ${formatUtcMinute(input.now)} UTC · 結算貨幣 ${input.settlementCurrency}`,
    `; 範圍：${rangeLabel(input.range)}`,
    `; ${included} 筆${corrected > 0 ? `，修正 ${corrected} 筆` : ""}${skipped > 0 ? `，略過 ${skipped} 筆跟你無關的紀錄` : ""}`,
    "",
    `; ${openDate} open ${input.accounts.expenses}`,
    `; ${openDate} open ${input.accounts.cash}`,
    `${startsLedger ? "" : "; "}${openDate} open ${input.accounts.event}`,
  ];
  for (const entry of [...entries, ...fixes]) lines.push("", entry);
  return { text: lines.join("\n") + "\n", included, corrected, skipped };
}
