import { and, count, desc, eq, inArray, sql } from "drizzle-orm";
import { NextResponse } from "next/server";

import { db } from "@/db";
import { expensePayers, expenseReceipts, expenses, expenseSplits, users } from "@/db/schema";
import { archiveCurrency } from "@/lib/archives";
import { assertGroupMember, getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import { encodeExpenseCursor, EXPENSES_PAGE_SIZE, parseExpenseCursor } from "@/lib/expense-cursor";
import { isFilterActive, parseFilterParams } from "@/lib/expense-filter";
import { filterConditions, loadExpenseSummary, loadFilterGroup } from "@/lib/expense-filter-db";
import { ledgerOf } from "@/lib/ledger";
import { n } from "@/lib/money";
import { resolveReceiptFileIds } from "@/lib/receipts";
import { createExpense } from "@/lib/records";
import { requireId } from "@/lib/route-params";
import { expenseInputSchema } from "@/lib/zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export const GET = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const groupId = requireId((await params).id, "group id");
  await assertGroupMember(auth.user.id, groupId);

  const searchParams = new URL(req.url).searchParams;
  const rawCursor = searchParams.get("cursor");
  const cursor = rawCursor != null ? parseExpenseCursor(rawCursor) : null;
  if (rawCursor != null && !cursor) {
    return NextResponse.json({ error: "invalid cursor" }, { status: 400 });
  }
  const parsedFilter = parseFilterParams(searchParams);
  if (!parsedFilter.ok) {
    return NextResponse.json({ error: parsedFilter.error }, { status: 400 });
  }
  const query = parsedFilter.query;
  // `archive=<id>` reads one archive (封存, issue #210) instead of the current ledger; its
  // totals are in the archive's own settlement currency, at the rates frozen in it.
  const rawArchive = searchParams.get("archive");
  const archiveId = rawArchive != null ? requireId(rawArchive, "archive id") : null;
  const archiveQuote = archiveId != null ? await archiveCurrency(groupId, archiveId) : null;
  const filtered = query.involvesMe || isFilterActive(query.filter);
  // The group's today (for 本月 / 上個月) and currency (for the totals) only matter filtered.
  const loaded = filtered ? await loadFilterGroup(groupId) : null;
  const group = loaded && {
    ...loaded,
    settlementCurrency: archiveQuote ?? loaded.settlementCurrency,
  };
  const conditions = group
    ? filterConditions(query, { groupId, userId: auth.user.id, today: group.today, archiveId })
    : [ledgerOf(groupId, archiveId)];

  // The total covers every record in the group (expenses and settlements, as the
  // list does), filtered or not, and is only needed once, so later pages skip the count;
  // so does the filtered summary.
  const totalQuery = cursor
    ? null
    : db.select({ value: count() }).from(expenses).where(ledgerOf(groupId, archiveId));
  // The line under the list is for the panel's filter; 只看我的 alone gets none.
  const summaryQuery =
    cursor || !group || !isFilterActive(query.filter)
      ? null
      : // A failed summary costs the line, not the list (a missing rate only costs its totals).
        loadExpenseSummary(
          query,
          { groupId, userId: auth.user.id, today: group.today, archiveId },
          group.settlementCurrency,
        ).catch((err: unknown) => {
          console.error("[expenses] summary", err);
          return null;
        });

  const pageQuery = db
    .select({
      id: expenses.id,
      type: expenses.type,
      amount: expenses.amount,
      currency: expenses.currency,
      description: expenses.description,
      // The list only marks a record that has a 備註; the text itself is read on its page.
      hasNote: sql<boolean>`${expenses.note} is not null`,
      spentAt: expenses.spentAt,
      createdBy: expenses.createdBy,
      legacyReceiptFileId: expenses.receiptFileId,
      fxRate: expenses.fxRate,
      fxQuote: expenses.fxQuote,
    })
    .from(expenses)
    .where(
      and(
        ...conditions,
        cursor
          ? sql`(${expenses.spentAt}, ${expenses.id}) < (${cursor.spentAt}::date, ${cursor.id})`
          : undefined,
      ),
    )
    .orderBy(desc(expenses.spentAt), desc(expenses.id))
    .limit(EXPENSES_PAGE_SIZE + 1);

  // Together, so a failure in either is handled here rather than left dangling.
  const [totalRows, fetched, summary] = await Promise.all([totalQuery, pageQuery, summaryQuery]);
  const total = totalRows ? totalRows[0].value : null;

  // One extra row says whether another page exists.
  const expenseRows = fetched.slice(0, EXPENSES_PAGE_SIZE);
  if (expenseRows.length === 0) {
    return NextResponse.json({ expenses: [], nextCursor: null, total, summary });
  }
  const last = expenseRows[expenseRows.length - 1];
  const nextCursor =
    fetched.length > EXPENSES_PAGE_SIZE
      ? encodeExpenseCursor({ spentAt: last.spentAt, id: last.id })
      : null;

  const expenseIds = expenseRows.map((e) => e.id);

  const [payerRows, splitRows, receiptRows] = await Promise.all([
    db
      .select({
        expenseId: expensePayers.expenseId,
        payerId: expensePayers.payerId,
        amount: expensePayers.amount,
        payerDisplayName: users.displayName,
        payerFirstName: users.firstName,
        payerLastName: users.lastName,
        payerUsername: users.username,
      })
      .from(expensePayers)
      .innerJoin(users, eq(users.id, expensePayers.payerId))
      .where(inArray(expensePayers.expenseId, expenseIds)),
    db
      .select({
        expenseId: expenseSplits.expenseId,
        debtorId: expenseSplits.debtorId,
        amount: expenseSplits.amount,
        debtorDisplayName: users.displayName,
        debtorFirstName: users.firstName,
        debtorLastName: users.lastName,
        debtorUsername: users.username,
      })
      .from(expenseSplits)
      .innerJoin(users, eq(users.id, expenseSplits.debtorId))
      .where(inArray(expenseSplits.expenseId, expenseIds)),
    db
      .select({ expenseId: expenseReceipts.expenseId, fileId: expenseReceipts.fileId })
      .from(expenseReceipts)
      .where(inArray(expenseReceipts.expenseId, expenseIds))
      .orderBy(expenseReceipts.expenseId, expenseReceipts.position),
  ]);

  const payersByExpense = new Map<number, typeof payerRows>();
  for (const p of payerRows) {
    const list = payersByExpense.get(p.expenseId) ?? [];
    list.push(p);
    payersByExpense.set(p.expenseId, list);
  }

  const splitsByExpense = new Map<number, typeof splitRows>();
  for (const s of splitRows) {
    const list = splitsByExpense.get(s.expenseId) ?? [];
    list.push(s);
    splitsByExpense.set(s.expenseId, list);
  }

  const receiptsByExpense = new Map<number, string[]>();
  for (const r of receiptRows) {
    const list = receiptsByExpense.get(r.expenseId) ?? [];
    list.push(r.fileId);
    receiptsByExpense.set(r.expenseId, list);
  }

  return NextResponse.json({
    nextCursor,
    total,
    summary,
    expenses: expenseRows.map((e) => ({
      id: e.id,
      type: e.type,
      amount: n(e.amount),
      currency: e.currency,
      description: e.description,
      hasNote: e.hasNote,
      spentAt: e.spentAt,
      fxRate: e.fxRate != null ? n(e.fxRate) : null,
      fxQuote: e.fxQuote,
      receiptFileIds: resolveReceiptFileIds(
        receiptsByExpense.get(e.id) ?? [],
        e.legacyReceiptFileId,
      ),
      payers: (payersByExpense.get(e.id) ?? []).map((p) => ({
        userId: p.payerId,
        displayName: p.payerDisplayName,
        firstName: p.payerFirstName,
        lastName: p.payerLastName,
        username: p.payerUsername,
        amount: n(p.amount),
      })),
      splits: (splitsByExpense.get(e.id) ?? []).map((s) => ({
        debtorId: s.debtorId,
        displayName: s.debtorDisplayName,
        firstName: s.debtorFirstName,
        lastName: s.debtorLastName,
        username: s.debtorUsername,
        amount: n(s.amount),
      })),
    })),
  });
});

export const POST = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const groupId = requireId((await params).id, "group id");
  await assertGroupMember(auth.user.id, groupId);

  const parsed = expenseInputSchema.safeParse(await req.json());
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.message }, { status: 400 });
  }

  const { id } = await createExpense(groupId, parsed.data, {
    actor: { userId: auth.user.id, source: "app" },
  });
  return NextResponse.json({ id }, { status: 201 });
});
