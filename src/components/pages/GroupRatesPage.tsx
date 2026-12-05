"use client";

import { use, useCallback, useEffect, useState } from "react";
import { skipToken } from "@reduxjs/toolkit/query";
import { Clock, Coins, Scale } from "lucide-react";
import { useRouter } from "next/navigation";

import { PageHeader } from "@/components/mini/PageHeader";
import { Panel } from "@/components/mini/Panel";
import { IconTile } from "@/components/mini/IconTile";
import { CustomRatesSection } from "@/components/mini/CustomRatesSection";
import { ErrorNote } from "@/components/mini/ErrorNote";
import { InfoPopover } from "@/components/mini/InfoPopover";
import { SettlementModeTiles } from "@/components/mini/SettlementModeTiles";
import { SettlementPreviewBox } from "@/components/mini/SettlementPreviewBox";
import { SettingsSubpageSkeleton } from "@/components/mini/skeletons";
import { TimeZoneSelect } from "@/components/mini/TimeZoneSelect";
import { LoadError } from "@/components/mini/LoadError";
import type { Platform } from "@/components/pages/platform";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { apiErrorText, describeError } from "@/lib/api-error";
import { FORMER_MEMBER, labelUser } from "@/lib/label";
import { TIMEZONE_HINT } from "@/lib/timezone";
import {
  autoRows,
  settlementCurrencyChangeHint,
  SETTLEMENT_CURRENCY_PURPOSE,
  type DraftRow,
  keptRates,
  type RateChange,
  rowsForModeSwitch,
  listedRates,
  type ExistingChoice,
  existingToSend,
  type OldRecordCounts,
  parseRate,
  planRateChanges,
  rowsFromRates,
  switchRates,
} from "@/lib/rate-draft";
import {
  DEFAULT_SETTLEMENT_MODE,
  SETTLEMENT_MODE_HELP,
  SETTLEMENT_MODE_HELP_PATH,
  type SettlementMode,
} from "@/lib/settlement-mode";
import { SUPPORTED_CURRENCIES } from "@/lib/zod";
import {
  useDeleteRateMutation,
  useGetMeQuery,
  useGetMembersQuery,
  useGetRatesQuery,
  useGetSettingsQuery,
  useGetSettlementPreviewQuery,
  usePutRateMutation,
  useUpdateGroupSettingsMutation,
} from "@/store/api";

/**
 * 貨幣與匯率: the page behind the group settings row of the same name. 結算貨幣, 時區 and the
 * group's 自訂匯率 are edited together and sent by the one 儲存 at the bottom (issue #195), with
 * no confirmation dialog: what a change will do is written next to it instead. Leaving the page
 * drops whatever wasn't saved.
 *
 * 結算方式 (issue #201) is part of the same draft. Picking the other one shows 儲存後，餘額會這樣變
 * above 儲存 (from `getSettlementPreview`) and, for 保留各幣別, adds a row for each currency in
 * use that has no rate yet. Under 保留各幣別 a rate applies to every record, so nothing asks
 * about old records, and a rate whose currency has records can't be deleted.
 */
export function GroupRatesPage({
  params,
  platform,
}: {
  params: Promise<{ id: string }>;
  platform: Platform;
}) {
  const { id } = use(params);

  const backHref = `${platform.basePath}/groups/${id}/settings`;
  platform.useBack(backHref);

  const router = useRouter();
  const settingsQuery = useGetSettingsQuery(id);
  const ratesQuery = useGetRatesQuery(id);
  const settings = settingsQuery.data;
  const [updateGroupSettings] = useUpdateGroupSettingsMutation();
  const [putRate] = usePutRateMutation();
  const [deleteRate] = useDeleteRateMutation();

  // The unsaved page: null = as saved.
  const [draftCurrency, setDraftCurrency] = useState<string | null>(null);
  const [draftTimezone, setDraftTimezone] = useState<string | null>(null);
  const [draftMode, setDraftMode] = useState<SettlementMode | null>(null);
  /** The rate list as edited, per settlement currency (switching back shows that currency's rows). */
  const [rowsByCurrency, setRowsByCurrency] = useState<Record<string, DraftRow[]>>({});
  /** Today's market rate per `<quote>:<base>`, what an empty field stands for. Kept apart from
   *  the rows so its arrival doesn't freeze an untouched list into a draft (which would then
   *  ignore the rates refetched behind a cached copy). */
  const [fallbacks, setFallbacks] = useState<Record<string, string>>({});
  /** 「舊紀錄要用哪個匯率」 picks by currency; `keep` until one is made (issue #208). */
  const [choices, setChoices] = useState<Record<string, ExistingChoice>>({});
  /** Each changed currency's old records, by kind (undefined while loading). */
  const [counts, setCounts] = useState<Record<string, OldRecordCounts | undefined>>({});
  /**
   * The settlement currency a save already switched to before a later step failed. The retry still
   * belongs to that switch: every record is being re-converted, so nothing is locked (the saved
   * settings no longer say the currency is changing, and would otherwise default to locking).
   */
  const [switchedTo, setSwitchedTo] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const onFallback = useCallback(
    (key: string, value: string) =>
      setFallbacks((prev) => (prev[key] === value ? prev : { ...prev, [key]: value })),
    [],
  );
  const onCount = useCallback(
    (base: string, n: OldRecordCounts | undefined) =>
      setCounts((prev) =>
        prev[base]?.auto === n?.auto && prev[base]?.pinned === n?.pinned
          ? prev
          : { ...prev, [base]: n },
      ),
    [],
  );

  // 儲存後，餘額會這樣變: asked whenever the save would move a balance, i.e. another 結算方式
  // or 結算貨幣 is picked, or the rate list changed. Debounced, so typing doesn't send a request
  // per key.
  const s = settingsQuery.data;
  const pSavedMode = s?.settlementMode ?? DEFAULT_SETTLEMENT_MODE;
  const pMode = draftMode ?? pSavedMode;
  const pCurrency = draftCurrency ?? s?.settlementCurrency;
  const pModeChanging = pMode !== pSavedMode;
  const pCurrencyChanging = draftCurrency !== null && draftCurrency !== s?.settlementCurrency;
  const pRows = s ? (rowsByCurrency[pCurrency!] ?? []) : [];
  // A switch to 保留各幣別 saves its typed rates in the PATCH, where the server fills the rows
  // left empty at today's market rate: they go to the preview as the plan's `rates`.
  const switchingToKept = pModeChanging && pMode === "per_currency";
  // A switch back to 合併換算 sends the rates it keeps in the PATCH, and the server deletes the
  // rest (issue #208): they go to the preview as the plan's `rates`, with no list edits on top.
  const switchingBackToMerged = pModeChanging && pMode === "merged";
  const typedRates = switchingToKept
    ? pRows.flatMap((r) => {
        const rate = r.removed || r.base === "" ? null : parseRate(r.input);
        return rate === null ? [] : [{ base: r.base, rate }];
      })
    : [];
  // Otherwise the list's own puts and deletions go out after the PATCH (or alone), so the preview
  // applies them on top: deleting a rate under 合併換算 sends its records back to their own day's
  // market rate, and the box has to show that. A change whose old records keep their rate
  // (合併換算, 「維持現在的匯率」) leaves every balance where it is, so it isn't sent; one whose
  // records' own rates are cleared (「全部改用」) is sent with them in `clearPins`. Under
  // 保留各幣別 only an unused currency can be deleted, which moves nothing.
  const pRewritesAll =
    pModeChanging || pCurrencyChanging || switchedTo === pCurrency || pMode === "per_currency";
  const rateEdits =
    switchingToKept || switchingBackToMerged
      ? null
      : (() => {
          const { changes } = planRateChanges(
            pRows
              .filter((r) => pMode === "per_currency" || !r.auto)
              .map((r) => ({ ...r, fallback: fallbacks[`${pCurrency}:${r.base}`] ?? r.fallback })),
          );
          const sent = (c: RateChange) =>
            existingToSend({
              choice: choices[c.base] ?? "keep",
              counts: counts[c.base],
              rewritesAll: pRewritesAll,
            });
          const moves = changes.filter((c) => sent(c) !== "keep");
          const clearPins = moves.flatMap((c) => (sent(c) === "all" ? [c.base] : []));
          return {
            put: moves.flatMap((c) => (c.kind === "put" ? [{ base: c.base, rate: c.rate }] : [])),
            remove:
              pMode === "per_currency"
                ? []
                : moves.flatMap((c) => (c.kind === "delete" ? [c.base] : [])),
            ...(clearPins.length > 0 && { clearPins }),
          };
        })();
  const rateListChanged = planRateChanges(pRows).changes.length > 0;
  /** Whether the box is shown (and 儲存 waits for it). */
  const wantPreview = !!s && (pModeChanging || pCurrencyChanging || rateListChanged);
  const draftRates = switchingBackToMerged
    ? keptRates(
        pRows.map((r) => ({ ...r, fallback: fallbacks[`${pCurrency}:${r.base}`] ?? r.fallback })),
      )
    : typedRates;
  const typedRatesJson = JSON.stringify({ rates: draftRates, rateEdits });
  const debouncedRates = useDebounced(typedRatesJson, 400);
  const debounced = JSON.parse(debouncedRates) as {
    rates: typeof draftRates;
    rateEdits: typeof rateEdits;
  };
  const preview = useGetSettlementPreviewQuery(
    wantPreview
      ? {
          groupId: id,
          ...(pModeChanging && { settlementMode: pMode }),
          ...(pCurrencyChanging && { settlementCurrency: draftCurrency! }),
          ...((switchingToKept || (switchingBackToMerged && debounced.rates.length > 0)) && {
            rates: debounced.rates,
          }),
          ...(debounced.rateEdits &&
            (debounced.rateEdits.put.length > 0 || debounced.rateEdits.remove.length > 0) && {
              rateEdits: debounced.rateEdits,
            }),
        }
      : skipToken,
  );
  const membersQuery = useGetMembersQuery(id, { skip: !wantPreview });
  const { data: me } = useGetMeQuery(undefined, { skip: !wantPreview });

  const error = settingsQuery.error;
  if (error) return <LoadError detail={describeError(error)} />;
  if (!settings) return <SettingsSubpageSkeleton />;

  const savedCurrency = settings.settlementCurrency;
  const currency = draftCurrency ?? savedCurrency;
  const timezone = draftTimezone ?? settings.timezone;
  const currencyChanging = currency !== savedCurrency;
  const timezoneChanging = timezone !== settings.timezone;
  const savedMode = settings.settlementMode ?? DEFAULT_SETTLEMENT_MODE;
  const mode = draftMode ?? savedMode;
  const modeChanging = mode !== savedMode;
  const perCurrency = mode === "per_currency";

  const rates = ratesQuery.data?.rates;
  const recordCounts = ratesQuery.data?.recordCounts ?? {};
  // For a new settlement currency, the saved rates already quoted in it (kept from before rates
  // were deleted on a currency change) survive the save and apply again, so they are listed.
  // A list first loaded after a switch back to 合併換算 starts struck, like one switched with it.
  const storedRows: DraftRow[] | null =
    rowsByCurrency[currency] ??
    (rates
      ? rowsForModeSwitch(
          rowsFromRates(rates, currency),
          savedMode === "per_currency" && mode === "merged",
        )
      : currencyChanging
        ? []
        : null);
  // Switching to 保留各幣別 lists every currency in use; rows it added go again when switched back.
  const draftRows: DraftRow[] | null =
    storedRows === null
      ? null
      : perCurrency
        ? [
            ...storedRows,
            ...(modeChanging ? autoRows(storedRows, preview.data?.newRates ?? [], currency) : []),
          ]
        : storedRows.filter((r) => !r.auto);
  const rows =
    draftRows?.map((r) => ({
      ...r,
      fallback: fallbacks[`${currency}:${r.base}`] ?? r.fallback,
      // Under 保留各幣別 a currency with records can't lose its rate (the DELETE would answer
      // 409 after the mode was already saved), so a row struck before the switch comes back.
      removed: r.removed && !(perCurrency && r.saved && (recordCounts[r.base] ?? 0) > 0),
    })) ?? null;
  const { changes, invalid } = planRateChanges(rows ?? []);

  // 儲存 waits for the counts: they decide whether old records are locked.
  // True while every record is being re-converted into a new default, or the group is (to be) on
  // 保留各幣別 where a rate always applies to every record: no old-records box, no lock.
  const rewritingAll = currencyChanging || switchedTo === currency || modeChanging || perCurrency;
  const impactReady = rewritingAll || changes.every((c) => counts[c.base] !== undefined);
  // The preview's numbers are what the save will do, so 儲存 waits for the current one, typed
  // rates included. A preview that failed (no market rate for some day) doesn't block the save,
  // which needs no such rate; the box says it couldn't preview.
  const previewReady =
    !wantPreview ||
    (!preview.isFetching &&
      (preview.isError ||
        (preview.currentData !== undefined && debouncedRates === typedRatesJson)));
  const dirty = currencyChanging || timezoneChanging || modeChanging || changes.length > 0;
  // A rate list that failed to load holds no change, and must not keep 結算貨幣 / 時區 unsaved.
  const canSave =
    dirty &&
    (rows !== null || ratesQuery.isError) &&
    !invalid &&
    impactReady &&
    previewReady &&
    !saving;

  async function save() {
    if (!canSave) return;
    setSaving(true);
    setErrMsg(null);
    try {
      // A switch to 保留各幣別 saves its rates in the same PATCH, so the mode never applies
      // without them; deletions (only of unused currencies there) still go one by one.
      // A switch back to 合併換算 saves the rates it keeps in the PATCH too, and the server deletes
      // every other one (issue #208), so the list sends nothing of its own afterwards.
      const backToMerged = modeChanging && !perCurrency;
      const ratesWithSwitch = !modeChanging
        ? null
        : perCurrency
          ? switchRates(rows ?? [], changes)
          : keptRates(rows ?? []);
      if (currencyChanging || timezoneChanging || modeChanging) {
        await updateGroupSettings({
          groupId: id,
          ...(currencyChanging && { settlementCurrency: currency }),
          ...(timezoneChanging && { timezone }),
          ...(modeChanging && { settlementMode: mode }),
          ...(ratesWithSwitch?.length && { rates: ratesWithSwitch }),
        }).unwrap();
        if (currencyChanging) setSwitchedTo(currency);
      }
      for (const change of backToMerged ? [] : changes) {
        if (ratesWithSwitch && change.kind === "put") continue;
        const existing = existingToSend({
          choice: choices[change.base] ?? "keep",
          counts: counts[change.base],
          rewritesAll: rewritingAll,
        });
        if (change.kind === "put") {
          await putRate({
            groupId: id,
            base: change.base,
            quote: currency,
            rate: change.rate,
            existing,
          }).unwrap();
        } else {
          await deleteRate({ groupId: id, base: change.base, quote: currency, existing }).unwrap();
        }
      }
      // Saved: the group page is where the new balances show, which says it went through better
      // than a greyed-out button. `replace`, so 返回 there doesn't lead back to this form.
      router.replace(`${platform.basePath}/groups/${id}`);
    } catch (e) {
      // What did go through is idempotent to send again, so the draft stays for a retry.
      setErrMsg(apiErrorText(e, "儲存失敗，請再試一次"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6 py-4">
      <PageHeader back={<platform.BackLink href={backHref} />} title="貨幣與匯率" />

      <section className="px-4">
        <Panel>
          <div className="space-y-2 px-4 py-3">
            <div className="flex items-center gap-3">
              <IconTile icon={Coins} />
              <span className="flex-1 text-sm">結算貨幣</span>
              <Select
                value={currency}
                onValueChange={(c) => {
                  setDraftCurrency(c === savedCurrency ? null : c);
                  setSwitchedTo(null);
                }}
                disabled={saving}
              >
                <SelectTrigger
                  aria-label="結算貨幣"
                  size="sm"
                  className="w-24 border-0 bg-background/60"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SUPPORTED_CURRENCIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {SETTLEMENT_CURRENCY_PURPOSE}
            </p>
            {currencyChanging && (
              <p className="text-xs leading-relaxed text-muted-foreground">
                {settlementCurrencyChangeHint(
                  savedCurrency,
                  currency,
                  mode,
                  preview.data?.clearedPins ?? 0,
                )}
              </p>
            )}
          </div>
          <div className="space-y-2 px-4 py-3">
            <div className="flex items-center gap-3">
              <IconTile icon={Clock} />
              <span className="flex-1 text-sm">時區</span>
              {/* As wide as the zone it shows, at the row's end like 結算貨幣 above. */}
              <div className="flex max-w-[70%] min-w-0 justify-end">
                <TimeZoneSelect
                  value={timezone}
                  disabled={saving}
                  size="sm"
                  className="w-auto max-w-full gap-2 border-0 bg-background/60"
                  onChange={(tz) => setDraftTimezone(tz === settings.timezone ? null : tz)}
                />
              </div>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">{TIMEZONE_HINT}</p>
          </div>
          <div className="space-y-3 px-4 py-3">
            <div className="flex items-center gap-3">
              <IconTile icon={Scale} />
              <span className="text-sm">結算方式</span>
              <InfoPopover
                label="結算方式的說明"
                helpPath={SETTLEMENT_MODE_HELP_PATH}
                HelpAction={platform.HelpAction}
              >
                {SETTLEMENT_MODE_HELP.map((p) => (
                  <p key={p}>{p}</p>
                ))}
              </InfoPopover>
            </div>
            <SettlementModeTiles
              value={mode}
              currency={currency}
              disabled={saving}
              onChange={(m) => {
                setDraftMode(m === savedMode ? null : m);
                // From 保留各幣別, picking 合併換算 strikes every saved rate (kept only with 復原),
                // and picking 保留各幣別 again brings them back.
                // Every currency's draft list goes with it (one left struck would delete its rates
                // once the currency is picked again), and a list not loaded yet is left to the
                // derivation of `storedRows`, never frozen empty.
                if (savedMode === "per_currency") {
                  setRowsByCurrency((prev) => {
                    const next: Record<string, DraftRow[]> = {};
                    for (const [c, r] of Object.entries(prev)) {
                      next[c] = rowsForModeSwitch(r, m === "merged");
                    }
                    if (next[currency] === undefined && rates) {
                      next[currency] = rowsForModeSwitch(
                        rowsFromRates(rates, currency),
                        m === "merged",
                      );
                    }
                    return next;
                  });
                }
              }}
            />
          </div>
        </Panel>
      </section>

      {ratesQuery.error && !rates ? (
        <section className="px-4">
          <p className="text-sm text-muted-foreground">無法載入自訂匯率</p>
        </section>
      ) : (
        <CustomRatesSection
          groupId={id}
          currency={currency}
          rewritesAll={rewritingAll}
          perCurrency={perCurrency}
          recordCounts={recordCounts}
          rows={rows}
          onRowsChange={(next) =>
            setRowsByCurrency((prev) => ({
              ...prev,
              [currency]: next(prev[currency] ?? draftRows ?? []),
            }))
          }
          onFallback={(base, value) => onFallback(`${currency}:${base}`, value)}
          changes={changes}
          choices={choices}
          onChoiceChange={(base, choice) => setChoices((prev) => ({ ...prev, [base]: choice }))}
          counts={counts}
          onCount={onCount}
          disabled={saving}
        />
      )}

      <section className="space-y-2 px-4">
        {wantPreview && (
          <SettlementPreviewBox
            explainsMode={modeChanging}
            currency={currency}
            preview={preview.data}
            loading={preview.isFetching || membersQuery.isLoading}
            failed={preview.isError}
            onRetry={() => void preview.refetch()}
            names={(userId) => {
              const m = membersQuery.data?.members.find((x) => x.id === userId);
              return m ? labelUser({ ...m, userId }, me?.userId) : FORMER_MEMBER;
            }}
            // Only currencies with records: the others have no past record to re-convert.
            rates={
              perCurrency
                ? listedRates(rows ?? []).filter((r) => (recordCounts[r.base] ?? 0) > 0)
                : []
            }
            HelpAction={platform.HelpAction}
          />
        )}
        {errMsg && <ErrorNote onDismiss={() => setErrMsg(null)}>{errMsg}</ErrorNote>}
        <Button
          type="button"
          className="w-full rounded-lg"
          loading={saving}
          disabled={!canSave}
          onClick={() => void save()}
        >
          儲存
        </Button>
      </section>
    </div>
  );
}

/** `value`, once it has stayed the same for `ms`. */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}
