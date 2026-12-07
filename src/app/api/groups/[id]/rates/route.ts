import { and, asc, count, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import { db } from "@/db";
import { expenses, groupExchangeRates, groups } from "@/db/schema";
import { assertGroupMember, getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import { loadGroupRateContext } from "@/lib/fx";
import { currentLedger } from "@/lib/ledger";
import { withLegacyCurrency } from "@/lib/legacy-currency";
import { n } from "@/lib/money";
import {
  choicesFromExisting,
  MAX_RATE,
  OLD_RECORD_CHOICES,
  type OldRecordChoice,
  type OldRecordChoices,
} from "@/lib/rate-draft";
import {
  affectedCurrencyFor,
  applyRateLock,
  clearedIds,
  type ClearedPin,
  clearPins,
  EXISTING_CHOICES,
  type ExistingChoice,
  lockedIds,
  planRateLock,
  type RateLockPlan,
} from "@/lib/rate-lock";
import { logRateLock, logRatePinsCleared } from "@/lib/record-mutation";
import { requireId } from "@/lib/route-params";
import { SUPPORTED_CURRENCIES } from "@/lib/zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * Resolve the pins needed to freeze the records a (base, quote) rate change
 * would re-convert, BEFORE the change is written: each affected record gets
 * its current effective rate (existing group rate or per-day market rate).
 * Network/cache lookups happen here, outside the write transaction. Returns
 * `plan: null` when nothing needs locking (dormant pair), or an error
 * response when the group is missing or a market rate can't be resolved.
 */
async function planLockForPair(
  groupId: number,
  base: string,
  quote: string,
): Promise<{ plan: RateLockPlan | null; error?: NextResponse }> {
  const [group] = await db
    .select({ settlementCurrency: groups.settlementCurrency })
    .from(groups)
    .where(eq(groups.id, groupId));
  if (!group) {
    return { plan: null, error: NextResponse.json({ error: "group not found" }, { status: 404 }) };
  }

  const lockCurrency = affectedCurrencyFor({ base, quote }, group.settlementCurrency);
  if (!lockCurrency) return { plan: null };

  try {
    const rateCtx = await loadGroupRateContext(groupId);
    return { plan: await planRateLock(groupId, lockCurrency, group.settlementCurrency, rateCtx) };
  } catch {
    return {
      plan: null,
      error: NextResponse.json(
        { error: "無法取得既有紀錄的歷史匯率，請稍後再試" },
        { status: 502 },
      ),
    };
  }
}

/** How many records (expenses, settlements and refunds) the group has in each currency. */
async function recordCountsByCurrency(groupId: number): Promise<Record<string, number>> {
  const rows = await db
    .select({ currency: expenses.currency, n: count() })
    .from(expenses)
    .where(currentLedger(groupId))
    .groupBy(expenses.currency);
  return Object.fromEntries(rows.map((r) => [r.currency, r.n]));
}

async function loadGroupMode(groupId: number) {
  const [group] = await db
    .select({
      settlementCurrency: groups.settlementCurrency,
      settlementMode: groups.settlementMode,
    })
    .from(groups)
    .where(eq(groups.id, groupId));
  return group ?? null;
}

/**
 * The group's rates, its 結算方式 and `recordCounts` (records per currency, every currency the
 * group has records in). Each rate also carries `recordCount`, the records in the currency it
 * converts (its side that isn't the settlement currency; 0 for a dormant pair): under
 * 保留各幣別 a rate with records can't be deleted, and the page shows the count in its place.
 */
export const GET = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const groupId = requireId((await params).id, "group id");
  await assertGroupMember(auth.user.id, groupId);

  const group = await loadGroupMode(groupId);
  if (!group) return NextResponse.json({ error: "group not found" }, { status: 404 });

  const [rows, recordCounts] = await Promise.all([
    db
      .select()
      .from(groupExchangeRates)
      .where(eq(groupExchangeRates.groupId, groupId))
      .orderBy(asc(groupExchangeRates.base), asc(groupExchangeRates.quote)),
    recordCountsByCurrency(groupId),
  ]);

  return NextResponse.json(
    withLegacyCurrency({
      settlementCurrency: group.settlementCurrency,
      settlementMode: group.settlementMode,
      recordCounts,
      rates: rows.map((r) => {
        const affected = affectedCurrencyFor(r, group.settlementCurrency);
        return {
          id: r.id,
          base: r.base,
          quote: r.quote,
          rate: n(r.rate),
          updatedAt: r.updatedAt,
          recordCount: affected ? (recordCounts[affected] ?? 0) : 0,
        };
      }),
    }),
  );
});

/**
 * 保留各幣別 applies a rate to every record, so neither locking old records nor clearing their
 * own rates (paused there) means anything: only the default, `auto`, is taken.
 */
function lockRefused(): NextResponse {
  return NextResponse.json(
    { error: "lockExisting is not available with settlementMode per_currency" },
    { status: 400 },
  );
}

/**
 * What to do with the old records (issue #208), one choice per group: `followers` (records
 * without a rate of their own: `keep` pins them at their current rate, `change` lets them follow)
 * and `pinned` (records with one: `keep` leaves it, `change` clears it). When neither is sent,
 * the older `existing`, else `lockExisting` / `?lock=1` (true = `keep`), else `auto`.
 */
function oldRecordChoices(args: {
  followers: OldRecordChoice | undefined;
  pinned: OldRecordChoice | undefined;
  existing: ExistingChoice | undefined;
  lock: boolean | undefined;
}): OldRecordChoices {
  if (args.followers || args.pinned) {
    return { followers: args.followers ?? "change", pinned: args.pinned ?? "keep" };
  }
  return choicesFromExisting(args.existing ?? (args.lock ? "keep" : "auto"));
}

/** The only choice 保留各幣別 takes: every record follows its one rate. */
function followsOnly(c: OldRecordChoices): boolean {
  return c.followers === "change" && c.pinned === "keep";
}

/**
 * Clear the old records' own rates for a `all` choice, inside the rate change's transaction.
 * A pair that doesn't touch the settlement currency (dormant) reaches no record.
 */
async function clearPinsForPair(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  groupId: number,
  pair: { base: string; quote: string },
  settlementCurrency: string,
): Promise<ClearedPin[]> {
  const currency = affectedCurrencyFor(pair, settlementCurrency);
  return currency ? clearPins(tx, groupId, currency, settlementCurrency) : [];
}

async function logCleared(
  groupId: number,
  userId: number,
  pair: { base: string; quote: string },
  settlementCurrency: string,
  rate: number | null,
  cleared: ClearedPin[],
): Promise<void> {
  const currency = affectedCurrencyFor(pair, settlementCurrency);
  if (!currency) return;
  await logRatePinsCleared(
    groupId,
    { userId, source: "app" },
    {
      kind: "ratePinsCleared",
      cause: "rate_changed",
      base: currency,
      quote: settlementCurrency,
      // Stated as currency → settlement currency, like a rate lock, whichever way the request named it.
      rate: rate === null ? null : pair.base === currency ? rate : 1 / rate,
      cleared: cleared.map(({ id, currency: c, rate: r, quote: q }) => ({
        id,
        currency: c,
        rate: r,
        quote: q,
      })),
      ...clearedIds(cleared),
    },
  );
}

const putSchema = z
  .object({
    base: z.enum(SUPPORTED_CURRENCIES),
    quote: z.enum(SUPPORTED_CURRENCIES),
    rate: z.number().positive().max(MAX_RATE),
    /** Pin existing expenses at their current effective rate before saving,
     *  so the new group rate only affects future records. */
    lockExisting: z.boolean().optional(),
    /** What happens to the old records (issue #208); wins over `lockExisting`. */
    existing: z.enum(EXISTING_CHOICES).optional(),
    /** Per group of old records (issue #208); win over `existing`. */
    followers: z.enum(OLD_RECORD_CHOICES).optional(),
    pinned: z.enum(OLD_RECORD_CHOICES).optional(),
  })
  .refine((d) => d.base !== d.quote, { message: "base and quote must differ" });

export const PUT = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const groupId = requireId((await params).id, "group id");
  await assertGroupMember(auth.user.id, groupId);

  const body = putSchema.safeParse(await req.json());
  if (!body.success) {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }
  const { base, quote, rate } = body.data;
  const choices = oldRecordChoices({
    followers: body.data.followers,
    pinned: body.data.pinned,
    existing: body.data.existing,
    lock: body.data.lockExisting,
  });

  const group = await loadGroupMode(groupId);
  if (!group) return NextResponse.json({ error: "group not found" }, { status: 404 });
  if (!followsOnly(choices) && group.settlementMode === "per_currency") return lockRefused();

  let plan: RateLockPlan | null = null;
  let cleared: ClearedPin[] = [];
  if (choices.followers === "keep") {
    const result = await planLockForPair(groupId, base, quote);
    if (result.error) return result.error;
    plan = result.plan;
  }

  const row = await db.transaction(async (tx) => {
    // Cleared first, so the lock below can't pin a record only to have its pin cleared.
    if (choices.pinned === "change") {
      cleared = await clearPinsForPair(tx, groupId, { base, quote }, group.settlementCurrency);
    }
    // What was actually locked: the plan re-checked against the records as they are now.
    if (plan) plan = await applyRateLock(tx, groupId, plan);
    // One agreed rate per currency pair: an explicit inverse row would shadow
    // the derived inverse of the new rate and let the two directions drift
    // apart, so replace it.
    await tx
      .delete(groupExchangeRates)
      .where(
        and(
          eq(groupExchangeRates.groupId, groupId),
          eq(groupExchangeRates.base, quote),
          eq(groupExchangeRates.quote, base),
        ),
      );
    const [saved] = await tx
      .insert(groupExchangeRates)
      .values({
        groupId,
        base,
        quote,
        rate: String(rate),
        createdBy: auth.user.id,
      })
      .onConflictDoUpdate({
        target: [groupExchangeRates.groupId, groupExchangeRates.base, groupExchangeRates.quote],
        set: { rate: String(rate), createdBy: auth.user.id, updatedAt: new Date() },
      })
      .returning();
    return saved;
  });

  // One row for a change that rewrote many records: the user performed a single
  // group-level action, and fanning it out would bury the day's real edits.
  // The affected ids ride along so a single record's history can still explain
  // why its converted amount moved. Nothing locked (every record moved on meanwhile) logs nothing.
  if (plan && plan.lockedExpenses + plan.lockedSettlements > 0) {
    await logRateLock(
      groupId,
      { userId: auth.user.id, source: "app" },
      {
        kind: "rateLock",
        base: plan.base,
        quote: plan.quote,
        // The plan is always stated as affected-currency → group default, while
        // the request may name the pair the other way round. Logging the
        // request's number under the plan's pair would print an inverted rate.
        rate: base === plan.base ? rate : 1 / rate,
        ...lockedIds(plan),
      },
    );
  }

  await logCleared(groupId, auth.user.id, { base, quote }, group.settlementCurrency, rate, cleared);

  return NextResponse.json({
    id: row.id,
    base: row.base,
    quote: row.quote,
    rate: n(row.rate),
    updatedAt: row.updatedAt,
    lockedExpenses: plan?.lockedExpenses ?? 0,
    lockedSettlements: plan?.lockedSettlements ?? 0,
    clearedExpenses: clearedIds(cleared).expenseIds.length,
    clearedSettlements: clearedIds(cleared).settlementIds.length,
  });
});

const deleteSchema = z.object({
  base: z.enum(SUPPORTED_CURRENCIES),
  quote: z.enum(SUPPORTED_CURRENCIES),
});

/**
 * Remove a group custom rate. With `?followers=keep` (or the older `existing=keep` / `lock=1`),
 * affected records are first pinned at the rate being deleted (their current effective rate),
 * so the delete only changes how FUTURE records convert; otherwise old records fall back to
 * market rates. `?pinned=change` (or `existing=all`) also clears the records' own rates.
 */
export const DELETE = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const groupId = requireId((await params).id, "group id");
  await assertGroupMember(auth.user.id, groupId);

  const url = new URL(req.url);
  const parsed = deleteSchema.safeParse({
    base: url.searchParams.get("base"),
    quote: url.searchParams.get("quote"),
  });
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid base/quote" }, { status: 400 });
  }
  const { base, quote } = parsed.data;
  const param = <T extends string>(name: string, values: readonly [T, ...T[]]) => {
    const parsed = z.enum(values).safeParse(url.searchParams.get(name));
    return { ok: !url.searchParams.has(name) || parsed.success, value: parsed.data };
  };
  const existingParam = param("existing", EXISTING_CHOICES);
  const followersParam = param("followers", OLD_RECORD_CHOICES);
  const pinnedParam = param("pinned", OLD_RECORD_CHOICES);
  if (!existingParam.ok || !followersParam.ok || !pinnedParam.ok) {
    return NextResponse.json({ error: "invalid existing, followers or pinned" }, { status: 400 });
  }
  const choices = oldRecordChoices({
    followers: followersParam.value,
    pinned: pinnedParam.value,
    existing: existingParam.value,
    lock: url.searchParams.get("lock") === "1",
  });
  const lock = choices.followers === "keep";

  // 保留各幣別: every record in a currency converts at its one group rate, so the rate of a
  // currency the group has records in can't go (its field can be changed instead).
  const group = await loadGroupMode(groupId);
  if (!group) return NextResponse.json({ error: "group not found" }, { status: 404 });
  if (group.settlementMode === "per_currency") {
    if (!followsOnly(choices)) return lockRefused();
  }
  // Checked again inside the delete's transaction, below, so a record written meanwhile counts.
  const guardedCurrency =
    group.settlementMode === "per_currency"
      ? affectedCurrencyFor({ base, quote }, group.settlementCurrency)
      : null;

  // Planning runs while the rate still exists, so locked records get frozen
  // at the rate being deleted — that's the point.
  let plan: RateLockPlan | null = null;
  let cleared: ClearedPin[] = [];
  if (lock) {
    const result = await planLockForPair(groupId, base, quote);
    if (result.error) return result.error;
    plan = result.plan;
  }

  const refused = await db.transaction(async (tx) => {
    if (guardedCurrency) {
      const [used] = await tx
        .select({ n: count() })
        .from(expenses)
        .where(and(currentLedger(groupId), eq(expenses.currency, guardedCurrency)));
      if ((used?.n ?? 0) > 0) return true;
    }
    if (choices.pinned === "change") {
      cleared = await clearPinsForPair(tx, groupId, { base, quote }, group.settlementCurrency);
    }
    if (plan) plan = await applyRateLock(tx, groupId, plan);
    await tx
      .delete(groupExchangeRates)
      .where(
        and(
          eq(groupExchangeRates.groupId, groupId),
          eq(groupExchangeRates.base, base),
          eq(groupExchangeRates.quote, quote),
        ),
      );
    return false;
  });
  if (refused) {
    return NextResponse.json(
      { error: `${guardedCurrency} has records; its rate can be changed but not deleted` },
      { status: 409 },
    );
  }

  if (plan && plan.lockedExpenses + plan.lockedSettlements > 0) {
    // rate null: the agreed rate is gone, and the pins now hold what it was.
    await logRateLock(
      groupId,
      { userId: auth.user.id, source: "app" },
      { kind: "rateLock", base: plan.base, quote: plan.quote, rate: null, ...lockedIds(plan) },
    );
  }

  await logCleared(groupId, auth.user.id, { base, quote }, group.settlementCurrency, null, cleared);

  return NextResponse.json({
    ok: true,
    lockedExpenses: plan?.lockedExpenses ?? 0,
    lockedSettlements: plan?.lockedSettlements ?? 0,
    clearedExpenses: clearedIds(cleared).expenseIds.length,
    clearedSettlements: clearedIds(cleared).settlementIds.length,
  });
});
