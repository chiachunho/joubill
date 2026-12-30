import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { expenses } from "@/db/schema";
import { ArchivedRecordError, ConflictError, HttpError } from "@/lib/auth/errors";
import type { McpAuth } from "@/lib/auth/mcp";
import { type NewGroupRate, plannedGroupRate } from "@/lib/group-rate-auto";
import { anyLedger } from "@/lib/ledger";
import { parseMcpAmount } from "@/lib/mcp-amount";
import { carryOverPayers, carryOverSplit, sameInstantIso } from "@/lib/mcp-edit";
import { buildExpenseInput, type McpPayer } from "@/lib/mcp-split";
import {
  deleteRecord,
  previewRestore,
  restoreRecord,
  updateExpense,
  updateRefund,
  updateSettlement,
} from "@/lib/records";
import { ratioShares } from "@/lib/refund";
import {
  daySchema,
  idSchema,
  NOTE_MAX,
  refundInputSchema,
  settlementInputSchema,
  SUPPORTED_CURRENCIES,
} from "@/lib/zod";

import { openGroup } from "../context";
import { NEW_RATES_TEXT, newRatesNote, withNewRates } from "../new-rates";
import { fail, guarded, ok, ToolError } from "../result";
import { loadMcpRecords } from "./records";
import {
  makeResolver,
  mcpActor,
  memberRef,
  resolveCurrency,
  splitSchema,
  toMcpSplit,
} from "./write";

const EDIT = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;
const DELETE = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
} as const;

type Stored = Awaited<ReturnType<typeof loadMcpRecords>>[number];

/** Loads the record or answers not_found, so every edit starts from what is stored now. */
async function loadOne(groupId: number, recordId: number, labels: Map<number, string>) {
  const [record] = await loadMcpRecords(groupId, [recordId], labels);
  if (!record) throw new ToolError("not_found", "record not found");
  return record;
}

/**
 * The record to change or delete: an archived one (issue #210) answers `archived` here, so a
 * dry run doesn't preview a write the real call would refuse. The records layer checks again
 * after its row lock.
 */
async function loadWritable(groupId: number, recordId: number, labels: Map<number, string>) {
  const record = await loadOne(groupId, recordId, labels);
  if (record.archiveId != null) throw new ArchivedRecordError();
  return record;
}

/** A 409 from the records layer, with the record as it is now so the agent can reconcile. */
async function asConflict(
  err: unknown,
  groupId: number,
  recordId: number,
  labels: Map<number, string>,
): Promise<never> {
  if (err instanceof HttpError && err.status === 409 && !(err instanceof ArchivedRecordError)) {
    throw new ToolError("conflict", err.message, {
      current: await loadOne(groupId, recordId, labels).catch(() => null),
    });
  }
  throw err;
}

export function registerEditTools(server: McpServer, auth: McpAuth) {
  server.registerTool(
    "update_record",
    {
      title: "Update record",
      description:
        "Change an existing expense, settlement or refund. Only the fields you send change; everything else is kept (an unchanged split follows a new amount). Read the record with get_record first and send its updatedAt as expectedUpdatedAt: if someone changed the record since, nothing is written and you get conflict with the current record, so ask the user before retrying. Call with dryRun: true first and confirm with the user. Expense fields: amount ('1,200', '150+200'), currency, description, note, spentAt (YYYY-MM-DD in the group's time zone), paidBy or payers, split. Settlement fields: amount, currency, spentAt, note, from, to. Refund fields: amount, currency, spentAt (the day it arrived), description, note, receivedBy, refundSplit, shares (a custom refund keeps its people and rescales when only the amount changes). People are memberId (preferred) or an exact name; a miss or tie writes nothing and returns the candidates. If the amount changes on a record with several payers or a per-person split, send payers / split too. When currency changes: " +
        NEW_RATES_TEXT,
      inputSchema: {
        groupId: idSchema,
        recordId: idSchema,
        expectedUpdatedAt: z
          .string()
          .trim()
          .min(10)
          .max(40)
          .describe("The updatedAt of the record as you last read it (get_record)."),
        amount: z
          .union([z.number().positive().max(10_000_000), z.string().min(1).max(60)])
          .optional(),
        currency: z.enum(SUPPORTED_CURRENCIES).optional(),
        description: z.string().trim().max(500).optional().describe("Empty text clears it."),
        note: z
          .string()
          .trim()
          .max(NOTE_MAX)
          .optional()
          .describe("備註, on expenses and settlements. Empty text clears it."),
        spentAt: daySchema.optional().describe("YYYY-MM-DD in the group's time zone."),
        paidBy: memberRef.optional().describe("Expense only: a single payer."),
        payers: z
          .array(z.object({ member: memberRef, amount: z.number().positive() }))
          .min(1)
          .max(20)
          .optional()
          .describe("Expense only: several payers adding up to the total."),
        split: splitSchema.optional().describe("Expense only: who owes what."),
        from: memberRef.optional().describe("Settlement only: who paid."),
        to: memberRef.optional().describe("Settlement only: who received."),
        receivedBy: memberRef.optional().describe("Refund only: who the money landed with."),
        refundSplit: z
          .enum(["ratio", "custom"])
          .optional()
          .describe(
            "Refund only: 'ratio' shares it back in its expense's split proportions; 'custom' uses shares.",
          ),
        shares: z
          .array(z.object({ member: memberRef, amount: z.number().nonnegative() }))
          .max(50)
          .optional()
          .describe("Refund only, with refundSplit 'custom': what each person gets back."),
        dryRun: z.boolean().optional().describe("Preview only: nothing is written."),
      },
      annotations: EDIT,
    },
    (args) =>
      guarded(async () => {
        const { group, members, labels } = await openGroup(auth, args.groupId, "write", {
          countAs: args.dryRun ? "read" : "write",
        });
        // A value that isn't a timestamp is a bad request, not a stale read.
        const expected = new Date(args.expectedUpdatedAt);
        if (Number.isNaN(expected.getTime())) {
          throw new ToolError("bad_request", "expectedUpdatedAt is not a timestamp");
        }
        const cur = await loadWritable(args.groupId, args.recordId, labels);
        if (!sameInstantIso(cur.updatedAt, args.expectedUpdatedAt)) {
          throw new ToolError("conflict", "the record was changed after it was read", {
            current: cur,
          });
        }
        const find = makeResolver(members, auth.user.id);

        const parsed = args.amount !== undefined ? parseMcpAmount(args.amount) : null;
        if (parsed && !parsed.ok) throw new ToolError("bad_request", parsed.message);
        const amount = parsed?.ok ? parsed.amount : cur.amount;
        const amountChanged = Math.round(amount * 100) !== Math.round(cur.amount * 100);
        const currency = resolveCurrency(
          args.currency,
          parsed?.ok ? parsed.currency : null,
          cur.currency,
        );
        const spentAt = args.spentAt ?? cur.spentAt;

        // A pinned rate belongs to the currency it was pinned for.
        const [fxRow] = await db
          .select({ fxRate: expenses.fxRate, fxQuote: expenses.fxQuote })
          .from(expenses)
          .where(and(eq(expenses.id, args.recordId), anyLedger(args.groupId)));
        const fxRate =
          fxRow?.fxRate != null &&
          fxRow.fxQuote === group.settlementCurrency &&
          currency === cur.currency
            ? Number(fxRow.fxRate)
            : null;

        const note = args.note !== undefined ? args.note || null : cur.note;

        const label = (id: number) => labels.get(id) ?? "?";
        const actor = mcpActor(auth);
        // 保留各幣別: a new currency may bring a group rate with it (`ensureGroupRate`).
        const dryRunResult = async (after: Record<string, unknown>) => {
          const planned =
            currency !== cur.currency ? [await plannedGroupRate(args.groupId, currency)] : [];
          return ok(`dry run: nothing written${newRatesNote(planned, true)}`, {
            status: "dry_run",
            before: cur,
            after,
            ...withNewRates(planned),
          });
        };
        let newRate: NewGroupRate | null = null;

        if (cur.type === "refund") {
          // A refund (issue #178): its payers are the people it is shared back to, its one
          // split is who received it.
          if (
            args.paidBy !== undefined ||
            args.payers ||
            args.split ||
            args.from !== undefined ||
            args.to !== undefined
          ) {
            throw new ToolError(
              "bad_request",
              "this record is a refund: use receivedBy, refundSplit and shares instead of paidBy, payers, split, from or to",
            );
          }
          if (args.shares && args.refundSplit === "ratio") {
            throw new ToolError("bad_request", "shares go with refundSplit 'custom'");
          }
          const receivedBy =
            args.receivedBy !== undefined ? find(args.receivedBy).id : cur.splits[0]?.memberId;
          if (receivedBy == null) throw new ToolError("bad_request", "send receivedBy");
          const storedSplit = "refundSplit" in cur ? cur.refundSplit : "ratio";
          const split = args.refundSplit ?? (args.shares ? "custom" : storedSplit);
          // Custom amounts as sent. Otherwise the stored amounts: kept as they are, or rescaled
          // to a new amount the way an unchanged expense split follows a new total (and, when
          // switching from 'ratio', starting from what the ratio gives now).
          const stored = cur.payers.map((x) => ({ userId: x.memberId, amount: x.amount }));
          let shares: { userId: number; amount: number }[] | undefined;
          if (split === "custom") {
            if (args.shares) {
              shares = args.shares.map((x) => ({ userId: find(x.member).id, amount: x.amount }));
            } else if (storedSplit === "custom" && !amountChanged) {
              shares = stored;
            } else {
              shares = ratioShares(amount, stored);
            }
          }
          const description =
            args.description !== undefined ? args.description || null : cur.description;
          const input = refundInputSchema.safeParse({
            amount,
            currency,
            fxRate,
            description,
            note,
            receivedBy,
            refundedAt: spentAt,
            split,
            ...(shares && { shares }),
          });
          if (!input.success) throw new ToolError("bad_request", input.error.issues[0].message);
          const after = {
            amount,
            currency,
            description: description ?? "(the expense's description followed by 退稅)",
            note,
            spentAt,
            receivedBy: { memberId: receivedBy, label: label(receivedBy) },
            refundSplit: split,
            ...(shares && {
              sharesBack: shares
                .filter((x) => x.amount > 0)
                .map((x) => ({ memberId: x.userId, label: label(x.userId), amount: x.amount })),
            }),
          };
          if (args.dryRun) return dryRunResult(after);
          try {
            ({ newRate } = await updateRefund(
              args.groupId,
              args.recordId,
              input.data,
              { actor },
              { expectedUpdatedAt: expected },
            ));
          } catch (err) {
            await asConflict(err, args.groupId, args.recordId, labels);
          }
        } else if (cur.type === "settlement") {
          if (
            args.paidBy !== undefined ||
            args.payers ||
            args.split ||
            args.description !== undefined
          ) {
            throw new ToolError(
              "bad_request",
              "this record is a settlement: use from / to instead of paidBy, payers, split or description",
            );
          }
          const fromId = args.from !== undefined ? find(args.from).id : cur.payers[0].memberId;
          const toId = args.to !== undefined ? find(args.to).id : cur.splits[0].memberId;
          if (fromId === toId) throw new ToolError("bad_request", "from and to must differ");
          const input = settlementInputSchema.safeParse({
            fromUserId: fromId,
            toUserId: toId,
            amount,
            currency,
            fxRate,
            settledAt: spentAt,
            note,
          });
          if (!input.success) throw new ToolError("bad_request", input.error.issues[0].message);
          const after = {
            from: { memberId: fromId, label: label(fromId) },
            to: { memberId: toId, label: label(toId) },
            amount,
            currency,
            spentAt,
            note,
          };
          if (args.dryRun) return dryRunResult(after);
          try {
            ({ newRate } = await updateSettlement(
              args.groupId,
              args.recordId,
              input.data,
              { actor },
              {
                expectedUpdatedAt: expected,
              },
            ));
          } catch (err) {
            await asConflict(err, args.groupId, args.recordId, labels);
          }
        } else {
          if (args.from !== undefined || args.to !== undefined) {
            throw new ToolError(
              "bad_request",
              "this record is an expense: use paidBy / payers instead of from / to",
            );
          }
          if (
            args.receivedBy !== undefined ||
            args.refundSplit !== undefined ||
            args.shares !== undefined
          ) {
            throw new ToolError(
              "bad_request",
              "receivedBy, refundSplit and shares are for refunds; to record one use add_refund",
            );
          }
          if (args.payers && args.paidBy !== undefined) {
            throw new ToolError("bad_request", "use paidBy or payers, not both");
          }
          let payers: McpPayer[];
          if (args.payers) {
            payers = args.payers.map((p) => ({ userId: find(p.member).id, amount: p.amount }));
          } else if (args.paidBy !== undefined) {
            payers = [{ userId: find(args.paidBy).id }];
          } else {
            const kept = carryOverPayers(cur.payers, amountChanged);
            if (!kept.ok) throw new ToolError("bad_request", kept.message);
            payers = kept.value;
          }
          let split;
          if (args.split) {
            split = toMcpSplit(args.split, find, members);
          } else {
            const kept = carryOverSplit(cur.splits, amountChanged);
            if (!kept.ok) throw new ToolError("bad_request", kept.message);
            split = kept.value;
          }
          const description =
            args.description !== undefined ? args.description || null : cur.description;
          const built = buildExpenseInput({
            amount,
            currency,
            description,
            spentAt,
            payers,
            split,
            fxRate,
          });
          if (!built.ok) throw new ToolError("bad_request", built.message);
          const after = {
            amount: built.input.amount,
            currency,
            description: built.input.description,
            note,
            spentAt,
            shareType: built.input.shareType,
            payers: built.input.payers.map((p) => ({
              memberId: p.payerId,
              label: label(p.payerId),
              amount: p.amount,
            })),
            splits: built.input.splits.map((s) => ({
              memberId: s.debtorId,
              label: label(s.debtorId),
              amount: s.amount,
            })),
          };
          if (args.dryRun) return dryRunResult(after);
          try {
            ({ newRate } = await updateExpense(
              args.groupId,
              args.recordId,
              { ...built.input, note },
              { actor },
              {
                expectedUpdatedAt: expected,
              },
            ));
          } catch (err) {
            await asConflict(err, args.groupId, args.recordId, labels);
          }
        }

        const record: Stored = await loadOne(args.groupId, args.recordId, labels);
        return ok(`updated record ${args.recordId}${newRatesNote([newRate], false)}`, {
          status: "updated",
          recordId: args.recordId,
          record,
          ...withNewRates([newRate]),
        });
      }),
  );

  server.registerTool(
    "delete_record",
    {
      title: "Delete record",
      description:
        "Delete an expense, settlement or refund. Deleting an expense also deletes its refunds (the dry run lists them as alsoDeletesRefunds). The group chat shows who deleted it. If the user regrets a delete, call restore_record with the same recordId instead of recording it again. Only do it when the user clearly asked: call with dryRun: true first, show the user the record that would go and wait for their explicit confirmation. Use get_record or list_records to find the recordId.",
      inputSchema: {
        groupId: idSchema,
        recordId: idSchema,
        dryRun: z.boolean().optional().describe("Preview only: shows the record, deletes nothing."),
      },
      annotations: DELETE,
    },
    (args) =>
      guarded(async () => {
        const { labels } = await openGroup(auth, args.groupId, "write", {
          countAs: args.dryRun ? "read" : "write",
        });
        const record = await loadWritable(args.groupId, args.recordId, labels);
        // An expense's refunds go with it (issue #178): say so before anything is deleted.
        const alsoDeletes =
          "refundRecordIds" in record && record.refundRecordIds?.length
            ? { alsoDeletesRefunds: record.refundRecordIds }
            : {};
        if (args.dryRun) {
          return ok("dry run: nothing deleted", {
            status: "dry_run",
            wouldDelete: record,
            ...alsoDeletes,
          });
        }
        await deleteRecord(
          args.groupId,
          args.recordId,
          record.type === "settlement" || record.type === "refund" ? record.type : "expense",
          auth.user,
          { actor: mcpActor(auth) },
        );
        return ok(`deleted record ${args.recordId}`, {
          status: "deleted",
          recordId: args.recordId,
          deleted: record,
        });
      }),
  );

  server.registerTool(
    "restore_record",
    {
      title: "Restore record",
      description:
        "Bring back a deleted expense, settlement or refund as it was, under the same recordId, with its payers, split and receipts. Use it when the user regrets a delete, instead of recording it again. recordId is the one delete_record returned; list_records doesn't show deleted records, so if you don't know it, tell the user to restore the record in the app, from its entry in the group's activity log (動態紀錄). Any member may, with no time limit. An expense brings back the refunds deleted with it (the dry run lists them as alsoRestoresRefunds); a refund deleted with its expense needs the expense restored first. Refused with conflict when it is already restored or someone on it has left the group: the message says which. Call with dryRun: true first, show the user the record and confirm. " +
        NEW_RATES_TEXT,
      inputSchema: {
        groupId: idSchema,
        recordId: idSchema,
        dryRun: z
          .boolean()
          .optional()
          .describe("Preview only: shows the record, restores nothing."),
      },
      annotations: EDIT,
    },
    ({ groupId, recordId, dryRun }) =>
      guarded(async () => {
        const { labels } = await openGroup(auth, groupId, "write", {
          countAs: dryRun ? "read" : "write",
        });
        try {
          if (dryRun) {
            const preview = await previewRestore(groupId, recordId, (tx) =>
              loadMcpRecords(groupId, [recordId], labels, tx),
            );
            // The rolled-back row's updatedAt is no version of anything: update_record would
            // answer conflict to it.
            const { updatedAt: _, ...wouldRestore } = preview.record[0];
            return ok(`dry run: nothing restored${newRatesNote(preview.newRates, true)}`, {
              status: "dry_run",
              wouldRestore,
              ...(preview.refundIds.length > 0 && { alsoRestoresRefunds: preview.refundIds }),
              ...withNewRates(preview.newRates),
            });
          }
          const { refundIds, newRates } = await restoreRecord(groupId, recordId, {
            actor: mcpActor(auth),
          });
          return ok(`restored record ${recordId}${newRatesNote(newRates, false)}`, {
            status: "restored",
            recordId,
            record: await loadOne(groupId, recordId, labels),
            ...(refundIds.length > 0 && { alsoRestoredRefunds: refundIds }),
            ...withNewRates(newRates),
          });
        } catch (err) {
          // Not the usual conflict advice (read again and retry): the reason is what to act on.
          if (!(err instanceof ConflictError)) throw err;
          return fail("conflict", `${err.message}. Nothing was restored: tell the user why.`);
        }
      }),
  );
}
