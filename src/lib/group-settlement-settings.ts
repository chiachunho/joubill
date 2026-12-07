import { and, count, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";

import { db } from "@/db";
import { expenses, groupExchangeRates, groups } from "@/db/schema";
import { ConflictError, HttpError, NotFoundError } from "@/lib/auth/errors";
import { currentLedger } from "@/lib/ledger";

import { buildOverrideMap, type GroupRateContext, loadGroupRateContext, marketRate } from "./fx";
import type { OldRecordChoice } from "./rate-draft";
import {
  applyPinOverwrite,
  applyRateLock,
  clearedIds,
  type ClearedPin,
  clearPins,
  lockedIds,
  planRateLock,
  type RateLockPlan,
} from "./rate-lock";
import {
  type Actor,
  logRateLock,
  logRatePinsCleared,
  logSettlementCurrencyChanged,
  logSettlementModeChanged,
} from "./record-mutation";
import { computeGroupBalances } from "./settlement";
import { type BalanceChange, pairBalances, type SettlementMode } from "./settlement-mode";
import { applyRateEdits, planRates, type RateEdits, ratesAfter } from "./settlement-plan";

/**
 * 結算貨幣 and 結算方式 changes (issue #201), planned once and used twice: by
 * `PATCH /api/groups/[id]/settings` to write them, and by `POST …/settings/preview` to show
 * each member's balance before and after. Both go through `planSettlementChange`, and the
 * preview's "after" is `computeGroupBalances` with the rate context the save would leave, so
 * the two can't disagree.
 *
 * Rules (保留各幣別 = `per_currency`):
 *   - A new settlement currency deletes every group rate not quoted in it (issue #195), and
 *     clears every record's own rate (issue #208): a rate into the old currency can't convert
 *     into the new one, and keeping it to revive later let a rate lock overwrite it. Each old
 *     rate is logged (`rate_pins_cleared`), so the number can still be looked up.
 *     Under 保留各幣別 each foreign currency the group has records in then gets a new rate at
 *     today's market rate, in the same transaction.
 *   - Switching to 保留各幣別 keeps the group's rates and adds one, at today's market rate,
 *     for each foreign currency in use that has none. `draftRates` (what the person typed on
 *     the page) win over the market rate, for any currency.
 *   - Switching back to 合併換算 deletes the group's rates (issue #208), except the ones the save
 *     sends in `draftRates`. Per currency, `oldRecords` says what its old records then use
 *     (「舊紀錄要用哪個匯率」): records without a rate of their own (`followers`) `keep` the rate
 *     they use now (pinned at it, unless the rate is kept as it is) or `change` to the rate kept
 *     for them, else each day's market rate; records whose own rate is paused (`pinned`) `keep`
 *     the rate they use now (their own rate replaced by it, or cleared when the group rate stays
 *     as it is) or `change`, getting their own rate back. A currency not listed changes both.
 *   - A market rate that can't be fetched is left out (`unavailable`): that currency converts
 *     at each record's own day's market rate until `ensureGroupRate` succeeds on a later write.
 */

export type SettlementDraft = {
  settlementCurrency?: string;
  settlementMode?: SettlementMode;
  /**
   * Rates into the (new) settlement currency: with 保留各幣別, or with a switch back to 合併換算
   * (the rates to keep, every other one is deleted).
   */
  draftRates?: Array<{ base: string; rate: number }>;
  /**
   * Preview only: the 自訂匯率 list's puts and deletions, which the page sends after the PATCH.
   * They change no plan; the preview's "after" applies them on top (`applyRateEdits`), so a
   * switch back to 合併換算 that also deletes rates shows the balances the save will leave.
   */
  rateEdits?: RateEdits;
  /**
   * 「舊紀錄要用哪個匯率」 per currency (issue #208). Taken only under 合併換算 with the
   * 結算貨幣 unchanged: the PATCH applies it on a switch back from 保留各幣別; the preview also
   * uses it for the list's own changes (which `PUT` / `DELETE …/rates` then apply).
   */
  oldRecords?: OldRecordsDraft;
};

export type OldRecordsDraft = Array<{
  base: string;
  followers: OldRecordChoice;
  pinned: OldRecordChoice;
}>;

type GroupState = { settlementCurrency: string; settlementMode: SettlementMode; timeZone: string };

export type SettlementPlan = {
  from: GroupState;
  to: GroupState;
  /** Rates to write, quoted in `to.settlementCurrency`; `market` = filled at today's rate. */
  writes: Array<{ base: string; rate: number; source: "draft" | "market" }>;
  /** Foreign currencies in use whose market rate could not be fetched. */
  unavailable: string[];
  /** The group's rates as they will be after the save, as rows. */
  finalRates: Array<{ base: string; quote: string; rate: number }>;
  /** The group's rates before the save, as rows. */
  storedRates: Array<{ base: string; quote: string; rate: number }>;
  /** `draft.oldRecords`, checked. */
  oldRecords: OldRecordsDraft;
};

/** Thrown for a draft that can't be saved; the routes answer it with 400. */
export class InvalidDraftError extends Error {}

/** The distinct currencies the group has records in. */
async function currenciesInUse(groupId: number): Promise<string[]> {
  const rows = await db
    .selectDistinct({ currency: expenses.currency })
    .from(expenses)
    .where(currentLedger(groupId));
  return rows.map((r) => r.currency).sort();
}

/**
 * Work out what saving `draft` would do, fetching the market rates it needs (outside any
 * transaction). Returns null when the group is gone.
 */
export async function planSettlementChange(
  groupId: number,
  draft: SettlementDraft,
): Promise<SettlementPlan | null> {
  const [group] = await db
    .select({
      settlementCurrency: groups.settlementCurrency,
      settlementMode: groups.settlementMode,
      timeZone: groups.timezone,
    })
    .from(groups)
    .where(eq(groups.id, groupId));
  if (!group) return null;

  const to: GroupState = {
    settlementCurrency: draft.settlementCurrency ?? group.settlementCurrency,
    settlementMode: draft.settlementMode ?? group.settlementMode,
    timeZone: group.timeZone,
  };
  const sc = to.settlementCurrency;

  const backToMerged = group.settlementMode === "per_currency" && to.settlementMode === "merged";
  if (draft.draftRates?.length) {
    if (to.settlementMode !== "per_currency" && !backToMerged) {
      throw new InvalidDraftError(
        "rates are only taken with settlementMode per_currency or a switch back to merged",
      );
    }
    if (draft.draftRates.some((r) => r.base === sc)) {
      throw new InvalidDraftError("a rate's base must differ from the settlement currency");
    }
  }
  if (draft.oldRecords?.length) {
    if (to.settlementMode !== "merged" || sc !== group.settlementCurrency) {
      throw new InvalidDraftError(
        "oldRecords are only taken under settlementMode merged with the settlement currency unchanged",
      );
    }
    if (draft.oldRecords.some((r) => r.base === sc)) {
      throw new InvalidDraftError(
        "oldRecords must name a currency other than the settlement currency",
      );
    }
  }

  const stored = await db
    .select({
      base: groupExchangeRates.base,
      quote: groupExchangeRates.quote,
      rate: groupExchangeRates.rate,
    })
    .from(groupExchangeRates)
    .where(eq(groupExchangeRates.groupId, groupId));
  const drafted = new Map((draft.draftRates ?? []).map((r) => [r.base, r.rate]));
  const { kept, needMarket } = planRates({
    stored: stored.map((r) => ({ ...r, rate: Number(r.rate) })),
    fromCurrency: group.settlementCurrency,
    toCurrency: sc,
    fromMode: group.settlementMode,
    toMode: to.settlementMode,
    inUse: to.settlementMode === "per_currency" ? await currenciesInUse(groupId) : [],
    drafted,
  });

  const writes: SettlementPlan["writes"] = [];
  for (const [base, rate] of drafted) writes.push({ base, rate, source: "draft" });
  const unavailable: string[] = [];
  const fetched = await Promise.all(
    needMarket.map((base) =>
      marketRate(base, sc, group.timeZone).then(
        (rate) => ({ base, rate }),
        () => ({ base, rate: null }),
      ),
    ),
  );
  for (const f of fetched) {
    if (f.rate == null) unavailable.push(f.base);
    else writes.push({ base: f.base, rate: f.rate, source: "market" });
  }

  return {
    from: {
      settlementCurrency: group.settlementCurrency,
      settlementMode: group.settlementMode,
      timeZone: group.timeZone,
    },
    to,
    writes,
    unavailable,
    finalRates: ratesAfter(kept, writes, sc),
    storedRates: stored.map((r) => ({ ...r, rate: Number(r.rate) })),
    oldRecords: draft.oldRecords ?? [],
  };
}

/** The rate `base` converts into `quote` at in `rates`, if one is there. */
function rateIn(rates: SettlementPlan["finalRates"], base: string, quote: string): number | null {
  return rates.find((r) => r.base === base && r.quote === quote)?.rate ?? null;
}

/**
 * What a switch back to 合併換算 does to one currency's old records (issue #208), worked out
 * before the transaction (a lock fetches market rates): the records to pin at the rate they use
 * now, and whether the paused own rates are cleared (the group rate stays as it is) or
 * overwritten with it.
 */
type OldRecordsWork = {
  base: string;
  /** The rate the records use now: the group rate, or null for each day's market rate. */
  from: number | null;
  followers: RateLockPlan | null;
  pinned: RateLockPlan | null;
  clearPinned: boolean;
};

async function planOldRecords(groupId: number, plan: SettlementPlan): Promise<OldRecordsWork[]> {
  const backToMerged =
    plan.from.settlementMode === "per_currency" && plan.to.settlementMode === "merged";
  if (!backToMerged || plan.oldRecords.length === 0) return [];
  const sc = plan.to.settlementCurrency;
  const before = await loadGroupRateContext(groupId);
  const work: OldRecordsWork[] = [];
  for (const o of plan.oldRecords) {
    const from = rateIn(plan.storedRates, o.base, sc);
    const to = rateIn(plan.finalRates, o.base, sc);
    const same = from !== null && from === to;
    work.push({
      base: o.base,
      from,
      followers:
        o.followers === "keep" && !same
          ? await planRateLock(groupId, o.base, sc, before, "unpinned")
          : null,
      pinned:
        o.pinned === "keep" && !same
          ? await planRateLock(groupId, o.base, sc, before, "pinned")
          : null,
      clearPinned: o.pinned === "keep" && same,
    });
  }
  return work;
}

/**
 * Write a plan: the currency, the mode and the rates in one transaction, then log the mode
 * change. A plan that changes nothing writes nothing.
 */
export async function applySettlementChange(
  groupId: number,
  plan: SettlementPlan,
  actor: Actor,
): Promise<void> {
  const { from, to } = plan;
  const currencyChanges = to.settlementCurrency !== from.settlementCurrency;
  const modeChanges = to.settlementMode !== from.settlementMode;
  if (!currencyChanges && !modeChanges && plan.writes.length === 0) return;
  const sc = to.settlementCurrency;
  let oldWork: OldRecordsWork[];
  try {
    oldWork = await planOldRecords(groupId, plan);
  } catch {
    // A record's day has no cached market rate and the FX API is unreachable.
    throw new HttpError(502, "無法取得既有紀錄的歷史匯率，請稍後再試");
  }

  let cleared: Array<{ id: number; type: string; currency: string; rate: number; quote: string }> =
    [];
  /** Per currency, what a switch back actually wrote to its old records. */
  const oldDone: Array<{
    base: string;
    from: number | null;
    locked: RateLockPlan[];
    replaced: ClearedPin[];
  }> = [];
  await db.transaction(async (tx) => {
    // The plan was made from what the group was before the lock. If someone saved in between,
    // its rates and its "from" are stale: refuse rather than overwrite their change.
    const [now] = await tx
      .select({ currency: groups.settlementCurrency, mode: groups.settlementMode })
      .from(groups)
      .where(eq(groups.id, groupId))
      .for("update");
    if (!now) throw new NotFoundError("group not found");
    if (now.currency !== from.settlementCurrency || now.mode !== from.settlementMode) {
      throw new ConflictError("the group's settings changed while saving; reload and try again");
    }
    // The old records' locks were planned at the rates the group had then: a rate changed
    // meanwhile would pin them at a rate they no longer use.
    if (oldWork.length > 0) {
      const nowRates = await tx
        .select({ base: groupExchangeRates.base, rate: groupExchangeRates.rate })
        .from(groupExchangeRates)
        .where(
          and(
            eq(groupExchangeRates.groupId, groupId),
            eq(groupExchangeRates.quote, sc),
            inArray(
              groupExchangeRates.base,
              oldWork.map((w) => w.base),
            ),
          ),
        );
      for (const w of oldWork) {
        const r = nowRates.find((x) => x.base === w.base);
        if ((r ? Number(r.rate) : null) !== w.from) {
          throw new ConflictError(
            "the group's settings changed while saving; reload and try again",
          );
        }
      }
    }
    await tx
      .update(groups)
      .set({ settlementCurrency: sc, settlementMode: to.settlementMode, updatedAt: new Date() })
      .where(eq(groups.id, groupId));
    if (currencyChanges) {
      // Every record's own rate goes with the old currency (issue #208).
      const pinned = await tx
        .select({
          id: expenses.id,
          type: expenses.type,
          currency: expenses.currency,
          fxRate: expenses.fxRate,
          fxQuote: expenses.fxQuote,
        })
        .from(expenses)
        .where(and(currentLedger(groupId), isNotNull(expenses.fxRate)))
        .for("update");
      if (pinned.length > 0) {
        await tx
          .update(expenses)
          .set({ fxRate: null, fxQuote: null, updatedAt: new Date() })
          .where(
            and(
              currentLedger(groupId),
              inArray(
                expenses.id,
                pinned.map((p) => p.id),
              ),
            ),
          );
      }
      cleared = pinned.map((p) => ({
        id: p.id,
        type: p.type,
        currency: p.currency,
        rate: Number(p.fxRate),
        quote: p.fxQuote ?? from.settlementCurrency,
      }));
    }
    if (modeChanges && to.settlementMode === "merged") {
      // Back to 合併換算 (issue #208): the rates 保留各幣別 needed go, so records return to their
      // own day's market rate; the ones the save keeps are in `plan.writes`, written below.
      await tx.delete(groupExchangeRates).where(eq(groupExchangeRates.groupId, groupId));
    } else if (currencyChanges) {
      // A group custom rate converts into the settlement currency, so a new one leaves every
      // rate quoted in another currency with nothing to do: they are deleted rather than kept
      // dormant (issue #195). Per-record pins were cleared above (issue #208).
      await tx
        .delete(groupExchangeRates)
        .where(and(eq(groupExchangeRates.groupId, groupId), ne(groupExchangeRates.quote, sc)));
    }
    if (plan.writes.length > 0) {
      const bases = plan.writes.map((w) => w.base);
      await tx
        .delete(groupExchangeRates)
        .where(
          and(
            eq(groupExchangeRates.groupId, groupId),
            eq(groupExchangeRates.base, sc),
            inArray(groupExchangeRates.quote, bases),
          ),
        );
      await tx
        .insert(groupExchangeRates)
        .values(
          plan.writes.map((w) => ({
            groupId,
            base: w.base,
            quote: sc,
            rate: String(w.rate),
            createdBy: actor.userId,
          })),
        )
        .onConflictDoUpdate({
          target: [groupExchangeRates.groupId, groupExchangeRates.base, groupExchangeRates.quote],
          set: {
            rate: sql`excluded.rate`,
            createdBy: actor.userId,
            updatedAt: new Date(),
          },
        });
    }
    // After the mode is written: the locks below check the group is on 合併換算.
    for (const w of oldWork) {
      const locked: RateLockPlan[] = [];
      let replaced: ClearedPin[] = [];
      if (w.clearPinned) replaced = await clearPins(tx, groupId, w.base, sc);
      if (w.pinned) {
        // Logged only as cleared (`rate_pins_cleared`), not as locked too, so the feed counts
        // each record once.
        replaced = (await applyPinOverwrite(tx, groupId, w.pinned)).previous;
      }
      if (w.followers) locked.push(await applyRateLock(tx, groupId, w.followers));
      oldDone.push({ base: w.base, from: w.from, locked, replaced });
    }
  });

  const written = plan.writes.map((w) => ({ base: w.base, quote: sc, rate: w.rate }));
  if (currencyChanges) {
    await logRatePinsCleared(groupId, actor, {
      kind: "ratePinsCleared",
      cause: "settlement_currency_changed",
      base: null,
      quote: from.settlementCurrency,
      rate: null,
      cleared: cleared.map(({ id, currency, rate, quote }) => ({ id, currency, rate, quote })),
      ...clearedIds(cleared),
    });
    // The rates go on the mode event when both changed, so they are listed once.
    await logSettlementCurrencyChanged(groupId, actor, {
      from: from.settlementCurrency,
      to: sc,
      rates: modeChanges ? [] : written,
    });
  }
  if (modeChanges) {
    await logSettlementModeChanged(groupId, actor, {
      from: from.settlementMode,
      to: to.settlementMode,
      rates: written,
    });
  }
  for (const d of oldDone) {
    const ids = d.locked.map(lockedIds);
    const expenseIds = ids.flatMap((i) => i.expenseIds);
    const settlementIds = ids.flatMap((i) => i.settlementIds);
    if (expenseIds.length + settlementIds.length > 0) {
      await logRateLock(groupId, actor, {
        kind: "rateLock",
        base: d.base,
        quote: sc,
        rate: d.from,
        expenseIds,
        settlementIds,
      });
    }
    await logRatePinsCleared(groupId, actor, {
      kind: "ratePinsCleared",
      cause: "settlement_mode_changed",
      base: d.base,
      quote: sc,
      rate: d.from,
      cleared: d.replaced.map(({ id, currency, rate, quote }) => ({ id, currency, rate, quote })),
      ...clearedIds(d.replaced),
    });
  }
}

/** How many records have a rate of their own, whatever it converts into. */
async function pinnedRecords(groupId: number): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(expenses)
    .where(and(currentLedger(groupId), isNotNull(expenses.fxRate)));
  return row?.n ?? 0;
}

/** How many records convert at their own pinned rate under `mode` and `quote`. */
async function pinsInUse(groupId: number, mode: SettlementMode, quote: string): Promise<number> {
  if (mode !== "merged") return 0;
  const [row] = await db
    .select({ n: count() })
    .from(expenses)
    .where(
      and(
        currentLedger(groupId),
        isNotNull(expenses.fxRate),
        eq(expenses.fxQuote, quote),
        ne(expenses.currency, quote),
      ),
    );
  return row?.n ?? 0;
}

export type SettlementPreview = {
  from: { settlementCurrency: string; settlementMode: SettlementMode };
  to: { settlementCurrency: string; settlementMode: SettlementMode };
  /** Each member's balance now (in `from`'s currency) and after the save (in `to`'s). */
  balances: BalanceChange[];
  /** Rates the save would add at today's market rate (not the ones typed in the draft). */
  newRates: Array<{ base: string; quote: string; rate: number }>;
  /** Foreign currencies in use whose market rate could not be fetched right now. */
  unavailableRates: string[];
  /** Records converting at their own pinned rate, now and after the save. */
  pins: { before: number; after: number };
  /** Records whose own rate the save clears: every one, with a new 結算貨幣 (issue #208). */
  clearedPins: number;
};

/** What saving `draft` would do to everyone's balance. Null when the group is gone. */
export async function previewSettlementChange(
  groupId: number,
  draft: SettlementDraft,
): Promise<SettlementPreview | null> {
  const planned = await planSettlementChange(groupId, draft);
  if (!planned) return null;
  // With neither 結算方式 nor 結算貨幣 changing, the page sends no PATCH (only the rate list's
  // own requests), so the market rates a plan would fill in are not written: leave them out.
  const settingsChange =
    planned.to.settlementMode !== planned.from.settlementMode ||
    planned.to.settlementCurrency !== planned.from.settlementCurrency;
  const filled = new Set(planned.writes.filter((w) => w.source === "market").map((w) => w.base));
  const plan = settingsChange
    ? planned
    : {
        ...planned,
        writes: planned.writes.filter((w) => w.source !== "market"),
        unavailable: [],
        finalRates: planned.finalRates.filter(
          (r) => !(r.quote === planned.to.settlementCurrency && filled.has(r.base)),
        ),
      };
  const { from, to } = plan;
  const backToMerged = from.settlementMode === "per_currency" && to.settlementMode === "merged";
  const old = plan.oldRecords;
  const keepFollowers = old.filter((o) => o.followers === "keep").map((o) => o.base);
  // On a switch back 固定在 / 繼續用 keeps the paused own rates out (they convert as now); otherwise
  // 「改用」 clears them.
  const keepPinned = backToMerged ? old.filter((o) => o.pinned === "keep").map((o) => o.base) : [];
  const clearedByChoice = backToMerged
    ? []
    : old.filter((o) => o.pinned === "change").map((o) => o.base);
  const clearedByList = [...(draft.rateEdits?.clearPins ?? []), ...clearedByChoice];
  const afterCtx: GroupRateContext = {
    overrides: buildOverrideMap(
      draft.rateEdits
        ? applyRateEdits(plan.finalRates, draft.rateEdits, to.settlementCurrency)
        : plan.finalRates,
    ),
    timeZone: to.timeZone,
    mode: to.settlementMode,
    // A new 結算貨幣 clears every record's own rate (issue #208); otherwise only the currencies
    // whose old records' own rates the list clears (`clearPins`, or 「改用」 in `oldRecords`).
    ...(from.settlementCurrency !== to.settlementCurrency
      ? { clearedPins: new Set(await currenciesInUse(groupId)) }
      : clearedByList.length > 0
        ? { clearedPins: new Set(clearedByList) }
        : {}),
    ...((keepFollowers.length > 0 || keepPinned.length > 0) && {
      frozen: {
        before: await loadGroupRateContext(groupId),
        followers: new Set(keepFollowers),
        pinned: new Set(keepPinned),
      },
    }),
  };
  const currencyChanges = from.settlementCurrency !== to.settlementCurrency;
  const [before, after, pinsBefore, pinsAfter, clearedPins] = await Promise.all([
    computeGroupBalances(groupId, from.settlementCurrency),
    computeGroupBalances(groupId, to.settlementCurrency, { rateCtx: afterCtx }),
    pinsInUse(groupId, from.settlementMode, from.settlementCurrency),
    currencyChanges ? 0 : pinsInUse(groupId, to.settlementMode, to.settlementCurrency),
    currencyChanges ? pinnedRecords(groupId) : 0,
  ]);
  return {
    from: { settlementCurrency: from.settlementCurrency, settlementMode: from.settlementMode },
    to: { settlementCurrency: to.settlementCurrency, settlementMode: to.settlementMode },
    balances: pairBalances(before, after),
    newRates: plan.writes
      .filter((w) => w.source === "market")
      .map((w) => ({ base: w.base, quote: to.settlementCurrency, rate: w.rate })),
    unavailableRates: plan.unavailable,
    pins: { before: pinsBefore, after: pinsAfter },
    clearedPins,
  };
}
