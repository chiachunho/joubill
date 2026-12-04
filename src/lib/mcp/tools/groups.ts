import { eq, inArray, sql } from "drizzle-orm";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { db } from "@/db";
import { groupMembers, groups } from "@/db/schema";
import { grantCovers } from "@/lib/mcp-grant";
import type { McpAuth } from "@/lib/auth/mcp";
import { enforceMcpRateLimit } from "@/lib/rate-limit";
import { idSchema, SUPPORTED_CURRENCIES } from "@/lib/zod";
import { computeGroupBalances, minimizeTransfers } from "@/lib/settlement";

import { openGroup } from "../context";
import { guarded, ok } from "../result";
import { withLegacyCurrency } from "@/lib/legacy-currency";

const READ = { readOnlyHint: true, openWorldHint: false } as const;

export function registerGroupTools(server: McpServer, auth: McpAuth) {
  server.registerTool(
    "list_groups",
    {
      title: "List groups",
      description:
        "Start here. Lists the groups this connection may use, with groupId, settlement currency, member count and the user's own net balance (positive = others owe the user), in the group's settlement currency (the currency balances and repayments are reckoned in). Then call get_group for the members. defaultCurrency is a deprecated copy of settlementCurrency (its old name), kept for older clients and removed three months after the rename ships, not before 2027-03: read settlementCurrency.",
      inputSchema: {},
      annotations: READ,
    },
    () =>
      guarded(async () => {
        await enforceMcpRateLimit(auth.grant.connectionId, "read");
        const mine = await db
          .select({
            id: groups.id,
            title: groups.title,
            settlementCurrency: groups.settlementCurrency,
          })
          .from(groupMembers)
          .innerJoin(groups, eq(groups.id, groupMembers.groupId))
          .where(eq(groupMembers.userId, auth.user.id));
        const allowed = mine.filter((g) => grantCovers(auth.grant, g.id));
        const ids = allowed.map((g) => g.id);
        const counts = ids.length
          ? await db
              .select({ groupId: groupMembers.groupId, n: sql<number>`count(*)::int` })
              .from(groupMembers)
              .where(inArray(groupMembers.groupId, ids))
              .groupBy(groupMembers.groupId)
          : [];
        const countOf = new Map(counts.map((c) => [c.groupId, c.n]));
        // Each balance is its own set of queries (and possibly a rate lookup); run them together.
        const out = await Promise.all(
          allowed.map(async (g) => {
            const balances = await computeGroupBalances(g.id, g.settlementCurrency);
            return withLegacyCurrency({
              groupId: g.id,
              title: g.title,
              settlementCurrency: g.settlementCurrency,
              memberCount: countOf.get(g.id) ?? 0,
              myNet: balances.find((b) => b.userId === auth.user.id)?.amount ?? 0,
            });
          }),
        );
        return ok(`${out.length} group(s)`, { groups: out });
      }),
  );

  server.registerTool(
    "get_group",
    {
      title: "Get group",
      description:
        "A group's members (memberId, display name, username, placeholder and active flags, isMe), the supported currencies, the group's settlement currency and its time zone. Call this before any write and use memberId to name people unambiguously; dates you send are read in this time zone. defaultCurrency is a deprecated copy of settlementCurrency (its old name), kept for older clients and removed three months after the rename ships, not before 2027-03: read settlementCurrency.",
      inputSchema: { groupId: idSchema },
      annotations: READ,
    },
    ({ groupId }) =>
      guarded(async () => {
        const { group, members, labels } = await openGroup(auth, groupId, "read");
        return ok(`group ${group.id}: ${members.length} member(s)`, {
          ...withLegacyCurrency({
            groupId: group.id,
            title: group.title,
            settlementCurrency: group.settlementCurrency,
          }),
          timeZone: group.timezone,
          supportedCurrencies: [...SUPPORTED_CURRENCIES],
          members: members.map((m) => ({
            memberId: m.id,
            label: labels.get(m.id) ?? "?",
            displayName: m.displayName,
            firstName: m.firstName,
            lastName: m.lastName,
            username: m.username,
            placeholder: m.placeholder,
            active: m.active,
            isMe: m.id === auth.user.id,
          })),
        });
      }),
  );

  server.registerTool(
    "get_balance",
    {
      title: "Get balance",
      description:
        "Use for 'who owes whom' questions. Net balance per member (positive = is owed) and the suggested minimum repayments, in the group's settlement currency.",
      inputSchema: { groupId: idSchema },
      annotations: READ,
    },
    ({ groupId }) =>
      guarded(async () => {
        const { group, labels } = await openGroup(auth, groupId, "read");
        const balances = await computeGroupBalances(groupId, group.settlementCurrency);
        const label = (id: number) => labels.get(id) ?? "?";
        return ok(`${balances.length} balance(s) in ${group.settlementCurrency}`, {
          currency: group.settlementCurrency,
          balances: balances.map((b) => ({
            memberId: b.userId,
            label: label(b.userId),
            amount: b.amount,
          })),
          suggestedTransfers: minimizeTransfers(balances).map((t) => ({
            fromMemberId: t.fromUserId,
            fromLabel: label(t.fromUserId),
            toMemberId: t.toUserId,
            toLabel: label(t.toUserId),
            amount: t.amount,
          })),
        });
      }),
  );
}
