import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { eq, inArray, sql } from "drizzle-orm";

import { db } from "@/db";
import { groupExchangeRates, groupMembers, groups } from "@/db/schema";
import type { McpAuth } from "@/lib/auth/mcp";
import { buildOverrideMap, overrideKey } from "@/lib/fx";
import { withLegacyCurrency } from "@/lib/legacy-currency";
import { grantCovers } from "@/lib/mcp-grant";
import { enforceMcpRateLimit } from "@/lib/rate-limit";
import { computeGroupBalances, minimizeTransfers } from "@/lib/settlement";
import { idSchema, SUPPORTED_CURRENCIES } from "@/lib/zod";

import { openGroup } from "../context";
import { guarded, ok } from "../result";

const READ = { readOnlyHint: true, openWorldHint: false } as const;

/**
 * The two 結算方式 (issue #201), as every tool that returns settlementMode explains them. Only
 * fixed text: nothing a user typed.
 */
export const SETTLEMENT_MODE_TEXT =
  "settlementMode is 'merged' (合併換算, the default: each foreign-currency record converts at its own rate, the market rate on its day unless the group set one) or 'per_currency' (保留各幣別, for trips: each foreign currency has exactly one group rate, listed in get_group's groupRates, used for every record in it, past and future; there are no per-record rates; the first record in a new currency creates its rate at today's market rate, and write tools report it as newRates).";

/**
 * A group's rates into its settlement currency, as `get_group` lists them under 保留各幣別. Read
 * through the same map the balance converts with (`buildOverrideMap`), so a row stored the other
 * way round (base = the settlement currency), which `ensureGroupRate` counts as the currency's
 * rate, is listed as its inverse instead of going missing.
 */
async function loadGroupRates(groupId: number, settlementCurrency: string) {
  const rows = await db
    .select({
      base: groupExchangeRates.base,
      quote: groupExchangeRates.quote,
      rate: groupExchangeRates.rate,
    })
    .from(groupExchangeRates)
    .where(eq(groupExchangeRates.groupId, groupId));
  const overrides = buildOverrideMap(rows);
  const sc = settlementCurrency.toUpperCase();
  const currencies = new Set(rows.flatMap((r) => [r.base.toUpperCase(), r.quote.toUpperCase()]));
  currencies.delete(sc);
  return [...currencies].sort().flatMap((base) => {
    const rate = overrides.get(overrideKey(base, sc));
    return rate == null ? [] : [{ base, rate, quote: settlementCurrency }];
  });
}

export function registerGroupTools(server: McpServer, auth: McpAuth) {
  server.registerTool(
    "list_groups",
    {
      title: "List groups",
      description:
        "Start here. Lists the groups this connection may use, with groupId, settlement currency, settlementMode, member count and the user's own net balance (positive = others owe the user), in the group's settlement currency (the currency balances and repayments are reckoned in). Then call get_group for the members. " +
        SETTLEMENT_MODE_TEXT +
        " defaultCurrency is a deprecated copy of settlementCurrency (its old name), kept for older clients and removed three months after the rename ships, not before 2027-03: read settlementCurrency.",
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
            settlementMode: groups.settlementMode,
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
              settlementMode: g.settlementMode,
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
        "A group's members (memberId, display name, username, placeholder and active flags, isMe), the supported currencies, the group's settlement currency, settlementMode and its time zone. Call this before any write and use memberId to name people unambiguously; dates you send are read in this time zone. " +
        SETTLEMENT_MODE_TEXT +
        " Under 'per_currency', groupRates lists each foreign currency's rate (1 base = rate quote, quote being the settlement currency); before recording in a currency missing from it, tell the user a rate will be created at today's market rate. defaultCurrency is a deprecated copy of settlementCurrency (its old name), kept for older clients and removed three months after the rename ships, not before 2027-03: read settlementCurrency.",
      inputSchema: { groupId: idSchema },
      annotations: READ,
    },
    ({ groupId }) =>
      guarded(async () => {
        const { group, members, labels } = await openGroup(auth, groupId, "read");
        const perCurrency = group.settlementMode === "per_currency";
        return ok(`group ${group.id}: ${members.length} member(s)`, {
          ...withLegacyCurrency({
            groupId: group.id,
            title: group.title,
            settlementCurrency: group.settlementCurrency,
          }),
          settlementMode: group.settlementMode,
          ...(perCurrency && {
            groupRates: await loadGroupRates(group.id, group.settlementCurrency),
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
        "Use for 'who owes whom' questions. Net balance per member (positive = is owed) and the suggested minimum repayments, in the group's settlement currency. When settlementMode is 'per_currency' (保留各幣別), each balance also has byCurrency: what it is made of in each original currency, not converted (settlement currency first), which adds up to amount at the group's rates (a currency whose group rate could not be created yet converts at each record's day's market rate); the repayments are still in the settlement currency. Under 'merged' there is no byCurrency.",
      inputSchema: { groupId: idSchema },
      annotations: READ,
    },
    ({ groupId }) =>
      guarded(async () => {
        const { group, labels } = await openGroup(auth, groupId, "read");
        const balances = await computeGroupBalances(groupId, group.settlementCurrency);
        const label = (id: number) => labels.get(id) ?? "?";
        const perCurrency = group.settlementMode === "per_currency";
        return ok(`${balances.length} balance(s) in ${group.settlementCurrency}`, {
          currency: group.settlementCurrency,
          settlementMode: group.settlementMode,
          balances: balances.map((b) => ({
            memberId: b.userId,
            label: label(b.userId),
            amount: b.amount,
            ...(perCurrency && { byCurrency: b.byCurrency }),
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
