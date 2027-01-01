import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { and, asc, desc, eq, exists, ilike, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { expensePayers, expenses, expenseSplits } from "@/db/schema";
import { getArchive, loadArchiveRef } from "@/lib/archives";
import type { McpAuth } from "@/lib/auth/mcp";
import { encodeExpenseCursor, EXPENSES_PAGE_SIZE, parseExpenseCursor } from "@/lib/expense-cursor";
import { anyLedger, ledgerOf } from "@/lib/ledger";
import { n } from "@/lib/money";
import type { Executor } from "@/lib/notify";
import { daySchema, idSchema } from "@/lib/zod";

import { openGroup } from "../context";
import { receiptLinks } from "../receipt-links";
import { guarded, ok, ToolError } from "../result";

const READ = { readOnlyHint: true, openWorldHint: false } as const;

type Labels = Map<number, string>;

/** Records with their payers and splits, shaped for an agent. */
export async function loadMcpRecords(
  groupId: number,
  ids: number[],
  labels: Labels,
  exec: Executor = db,
) {
  if (ids.length === 0) return [];
  const [rows, payers, splits, refunds] = await Promise.all([
    exec
      .select({
        id: expenses.id,
        type: expenses.type,
        amount: expenses.amount,
        currency: expenses.currency,
        description: expenses.description,
        note: expenses.note,
        spentAt: expenses.spentAt,
        refundOf: expenses.refundOfExpenseId,
        refundSplit: expenses.refundSplit,
        createdBy: expenses.createdBy,
        createdAt: expenses.createdAt,
        updatedAt: expenses.updatedAt,
        archiveId: expenses.archiveId,
      })
      .from(expenses)
      .where(and(anyLedger(groupId), inArray(expenses.id, ids))),
    // Entry order, not whatever order the heap returns: `update_record` rebuilds an equal split
    // from these rows, and which person gets the odd cent follows their order.
    exec
      .select()
      .from(expensePayers)
      .where(inArray(expensePayers.expenseId, ids))
      .orderBy(asc(expensePayers.id)),
    exec
      .select()
      .from(expenseSplits)
      .where(inArray(expenseSplits.expenseId, ids))
      .orderBy(asc(expenseSplits.id)),
    // Refunds recorded on any of these expenses (issue #178).
    exec
      .select({ id: expenses.id, parent: expenses.refundOfExpenseId })
      .from(expenses)
      .where(and(eq(expenses.type, "refund"), inArray(expenses.refundOfExpenseId, ids)))
      .orderBy(asc(expenses.id)),
  ]);
  const label = (id: number) => labels.get(id) ?? "?";
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids
    .map((id) => byId.get(id))
    .filter((r): r is NonNullable<typeof r> => r !== undefined)
    .map((r) => ({
      recordId: r.id,
      type: r.type,
      amount: n(r.amount),
      currency: r.currency,
      description: r.description,
      note: r.note,
      spentAt: r.spentAt,
      // A refund: the expense it came back on, and how it is shared back. Its payers are the
      // people it is shared back to (what each gets back); its one split is who received it.
      ...(r.type === "refund" && {
        refundOfRecordId: r.refundOf,
        refundSplit: r.refundSplit === "custom" ? "custom" : "ratio",
      }),
      // An expense: the refunds recorded on it.
      ...(r.type === "expense" && {
        refundRecordIds: refunds.filter((x) => x.parent === r.id).map((x) => x.id),
      }),
      // 封存 (issue #210): the archive it is in (read-only), or null in the current ledger.
      archiveId: r.archiveId,
      createdByMemberId: r.createdBy,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      payers: payers
        .filter((p) => p.expenseId === r.id)
        .map((p) => ({ memberId: p.payerId, label: label(p.payerId), amount: n(p.amount) })),
      splits: splits
        .filter((s) => s.expenseId === r.id)
        .map((s) => ({
          memberId: s.debtorId,
          label: label(s.debtorId),
          amount: n(s.amount),
          shareType: s.shareType,
          weight: s.splitValue != null ? n(s.splitValue) : null,
        })),
    }));
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export function registerRecordTools(server: McpServer, auth: McpAuth) {
  server.registerTool(
    "list_records",
    {
      title: "List records",
      description:
        "Use to search or review history: expenses, settlements and refunds (type 'refund': money that came back on an expense, e.g. a tax refund), newest first (by date, then entry order). Pass the previous nextCursor to get the next page (null = no more). Filters: from/to (YYYY-MM-DD in the group's time zone, inclusive), keyword in the description or note, mineOnly (only records the user paid or owes in). By default it lists the current ledger; pass archiveId (from list_archives) to list one archive's records instead, which are read-only.",
      inputSchema: {
        groupId: idSchema,
        cursor: z.string().max(64).optional(),
        limit: z.number().int().min(1).max(EXPENSES_PAGE_SIZE).optional(),
        from: daySchema.optional(),
        to: daySchema.optional(),
        keyword: z.string().trim().min(1).max(100).optional(),
        mineOnly: z.boolean().optional(),
        archiveId: idSchema.optional(),
      },
      annotations: READ,
    },
    (args) =>
      guarded(async () => {
        const { labels } = await openGroup(auth, args.groupId, "read");
        // An archive of another group is not found, rather than an empty list.
        if (args.archiveId != null) await getArchive(args.groupId, args.archiveId);
        const cursor = args.cursor != null ? parseExpenseCursor(args.cursor) : null;
        if (args.cursor != null && !cursor) throw new ToolError("bad_request", "invalid cursor");
        const limit = args.limit ?? EXPENSES_PAGE_SIZE;
        const me = auth.user.id;

        const fetched = await db
          .select({ id: expenses.id, spentAt: expenses.spentAt })
          .from(expenses)
          .where(
            and(
              ledgerOf(args.groupId, args.archiveId),
              cursor
                ? sql`(${expenses.spentAt}, ${expenses.id}) < (${cursor.spentAt}::date, ${cursor.id})`
                : undefined,
              args.from ? sql`${expenses.spentAt} >= ${args.from}::date` : undefined,
              args.to ? sql`${expenses.spentAt} <= ${args.to}::date` : undefined,
              args.keyword
                ? or(
                    ilike(expenses.description, `%${escapeLike(args.keyword)}%`),
                    ilike(expenses.note, `%${escapeLike(args.keyword)}%`),
                  )
                : undefined,
              args.mineOnly
                ? or(
                    exists(
                      db
                        .select({ one: sql`1` })
                        .from(expensePayers)
                        .where(
                          and(
                            eq(expensePayers.expenseId, expenses.id),
                            eq(expensePayers.payerId, me),
                          ),
                        ),
                    ),
                    exists(
                      db
                        .select({ one: sql`1` })
                        .from(expenseSplits)
                        .where(
                          and(
                            eq(expenseSplits.expenseId, expenses.id),
                            eq(expenseSplits.debtorId, me),
                          ),
                        ),
                    ),
                  )
                : undefined,
            ),
          )
          .orderBy(desc(expenses.spentAt), desc(expenses.id))
          .limit(limit + 1);

        const page = fetched.slice(0, limit);
        const last = page[page.length - 1];
        const nextCursor =
          fetched.length > limit && last
            ? encodeExpenseCursor({ spentAt: last.spentAt, id: last.id })
            : null;
        const records = await loadMcpRecords(
          args.groupId,
          page.map((r) => r.id),
          labels,
        );
        return ok(`${records.length} record(s)${nextCursor ? ", more available" : ""}`, {
          records,
          nextCursor,
        });
      }),
  );

  server.registerTool(
    "get_record",
    {
      title: "Get record",
      description:
        "One expense, settlement or refund with its payers and splits. A refund's payers are the people it is shared back to and its one split is who received it; refundOfRecordId is its expense. An expense lists refundRecordIds. Use before changing or deleting a record, to show the user what it is. An archived record (archiveId set, with archive giving its name) can't be changed, deleted or refunded. Its updatedAt is what update_record needs as expectedUpdatedAt. For an expense it also returns uploadUrl (and telegramUrl when present): give it to the user to add receipt photos you can't send whole.",
      inputSchema: { groupId: idSchema, recordId: idSchema },
      annotations: READ,
    },
    ({ groupId, recordId }) =>
      guarded(async () => {
        const { group, labels } = await openGroup(auth, groupId, "read");
        const [record] = await loadMcpRecords(groupId, [recordId], labels);
        if (!record) throw new ToolError("not_found", "record not found");
        const archive = record.archiveId != null ? await loadArchiveRef(recordId) : null;
        return ok(`record ${recordId}${archive ? `, archived in archive ${archive.id}` : ""}`, {
          record,
          ...(archive && {
            archive: {
              archiveId: archive.id,
              name: archive.name,
              settlementCurrency: archive.currency,
              frozenRate: archive.rate,
            },
          }),
          ...(record.type === "expense" && (await receiptLinks(group, recordId))),
        });
      }),
  );
}
