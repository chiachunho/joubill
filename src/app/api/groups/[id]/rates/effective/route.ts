import { and, count, eq, inArray, isNotNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import { db } from "@/db";
import { expenses, groups } from "@/db/schema";
import { assertGroupMember, getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import { todayIn } from "@/lib/day";
import { getRate, loadGroupRateContext, overrideKey } from "@/lib/fx";
import { currentLedger } from "@/lib/ledger";
import { noApplicablePin } from "@/lib/rate-lock";
import { requireId } from "@/lib/route-params";
import { daySchema, SUPPORTED_CURRENCIES } from "@/lib/zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

const querySchema = z.object({
  base: z.enum(SUPPORTED_CURRENCIES),
  /** Omitted = the group's settlement currency. The 貨幣與匯率 page passes the one it is about
   *  to save, so a rate typed for a new settlement currency gets that currency's market rate. */
  quote: z.enum(SUPPORTED_CURRENCIES).optional(),
  date: daySchema.optional(),
});

/**
 * Effective rate to convert `base` into the group's settlement currency (or `quote`):
 * the group custom rate when one is set, otherwise the market rate as of
 * `date` (default today). `marketRate` is always included as a reference: the
 * market's own rate, never the group's custom one (null when the FX API is
 * unreachable and the cache is empty).
 *
 * With `?counts=1`, the response also includes `affectedExpenses` /
 * `affectedSettlements` — the group's existing records in `base` that a group
 * custom rate would re-convert (those without an applicable pinned rate).
 * `pinnedRecords` counts the ones that do have their own rate for that quote (issue #208): the
 * settings page asks about them separately. Both are counted the same way under 保留各幣別, where
 * the own rates are paused: the page asks about them on a switch back to 合併換算.
 * Used by the settings page to warn before saving or deleting a group rate;
 * the expense form omits it to skip the two COUNT queries.
 */
export const GET = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const groupId = requireId((await params).id, "group id");
  await assertGroupMember(auth.user.id, groupId);

  const url = new URL(req.url);
  const parsed = querySchema.safeParse({
    base: url.searchParams.get("base"),
    quote: url.searchParams.get("quote") ?? undefined,
    date: url.searchParams.get("date") ?? undefined,
  });
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid base/quote/date" }, { status: 400 });
  }
  const { base, date, quote: quoteParam } = parsed.data;
  const wantCounts = url.searchParams.get("counts") === "1";

  const [group] = await db
    .select({ settlementCurrency: groups.settlementCurrency })
    .from(groups)
    .where(eq(groups.id, groupId));
  if (!group) return NextResponse.json({ error: "group not found" }, { status: 404 });

  const quote = quoteParam ?? group.settlementCurrency;
  if (base === quote) {
    return NextResponse.json({
      base,
      quote,
      rate: 1,
      source: "same",
      marketRate: 1,
      ...(wantCounts && { affectedExpenses: 0, affectedSettlements: 0, pinnedRecords: 0 }),
    });
  }

  let counts: {
    affectedExpenses: number;
    affectedSettlements: number;
    pinnedRecords: number;
  } | null = null;
  if (wantCounts) {
    const [[affected], [affectedSettled], [pinned]] = await Promise.all([
      db
        .select({ count: count() })
        .from(expenses)
        .where(
          and(
            currentLedger(groupId),
            // Refunds are converted like the expenses they came back on.
            inArray(expenses.type, ["expense", "refund"]),
            eq(expenses.currency, base),
            noApplicablePin(expenses, quote),
          ),
        ),
      db
        .select({ count: count() })
        .from(expenses)
        .where(
          and(
            currentLedger(groupId),
            eq(expenses.type, "settlement"),
            eq(expenses.currency, base),
            noApplicablePin(expenses, quote),
          ),
        ),
      db
        .select({ count: count() })
        .from(expenses)
        .where(
          and(
            currentLedger(groupId),
            eq(expenses.currency, base),
            eq(expenses.fxQuote, quote),
            isNotNull(expenses.fxRate),
          ),
        ),
    ]);
    counts = {
      affectedExpenses: affected.count,
      affectedSettlements: affectedSettled.count,
      pinnedRecords: pinned.count,
    };
  }

  const rateCtx = await loadGroupRateContext(groupId);
  const override = rateCtx.overrides.get(overrideKey(base, quote)) ?? null;

  let marketRate: number | null = null;
  try {
    // Without the group's overrides: `getRate` would otherwise answer with the custom rate.
    marketRate = await getRate(base, quote, date ?? todayIn(rateCtx.timeZone), {
      ...rateCtx,
      overrides: new Map(),
    });
  } catch {
    // FX API unreachable and no cached rate — leave marketRate null.
  }

  const rate = override ?? marketRate;
  return NextResponse.json({
    base,
    quote,
    rate,
    source: override != null ? "group" : marketRate != null ? "market" : null,
    marketRate,
    ...counts,
  });
});
