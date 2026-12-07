import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { listArchives } from "@/lib/archives";
import type { McpAuth } from "@/lib/auth/mcp";
import { idSchema } from "@/lib/zod";

import { openGroup } from "../context";
import { guarded, ok } from "../result";

const READ = { readOnlyHint: true, openWorldHint: false } as const;

/**
 * 封存的帳 (issue #210), read-only: archiving, merging and renaming stay in the app, where the
 * selection's balance is shown before anything moves.
 */
export function registerArchiveTools(server: McpServer, auth: McpAuth) {
  server.registerTool(
    "list_archives",
    {
      title: "List archives",
      description:
        "Use when the user asks about an earlier trip or period that is no longer in the current ledger. An archive (封存) holds records the group settled and moved out of the current ledger: they no longer count in get_balance, can't be changed, deleted or refunded, and convert at the rate frozen when they were archived, into the archive's own settlementCurrency. Lists each archive with archiveId, name, period (fromDay to toDay), record counts and expenseTotal (expenses minus refunds, in its settlementCurrency), most recent period first. Pass archiveId to list_records to read one archive's records. Archiving is done in the app, not here.",
      inputSchema: { groupId: idSchema },
      annotations: READ,
    },
    ({ groupId }) =>
      guarded(async () => {
        await openGroup(auth, groupId, "read");
        const archives = (await listArchives(groupId)).map((a) => ({
          archiveId: a.id,
          name: a.name,
          settlementCurrency: a.settlementCurrency,
          settlementMode: a.settlementMode,
          fromDay: a.fromDay,
          toDay: a.toDay,
          recordCount: a.recordCount,
          counts: a.counts,
          expenseTotal: a.expenseTotal,
          archivedAt: a.createdAt,
          archivedBy: a.createdByName,
        }));
        return ok(`${archives.length} archive(s)`, { archives });
      }),
  );
}
