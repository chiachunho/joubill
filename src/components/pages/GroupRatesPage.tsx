"use client";

import { skipToken } from "@reduxjs/toolkit/query";
import { Clock, Coins, Scale } from "lucide-react";
import { useRouter } from "next/navigation";
import { use, useCallback, useEffect, useState } from "react";

import { CustomRatesSection } from "@/components/mini/CustomRatesSection";
import { ErrorNote } from "@/components/mini/ErrorNote";
import { IconTile } from "@/components/mini/IconTile";
import { InfoPopover } from "@/components/mini/InfoPopover";
import { LoadError } from "@/components/mini/LoadError";
import { PageHeader } from "@/components/mini/PageHeader";
import { Panel } from "@/components/mini/Panel";
import { SettlementModeTiles } from "@/components/mini/SettlementModeTiles";
import { SettlementPreviewBox } from "@/components/mini/SettlementPreviewBox";
import { SettingsSubpageSkeleton } from "@/components/mini/skeletons";
import { TimeZoneSelect } from "@/components/mini/TimeZoneSelect";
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
import {
  askedGroups,
  autoRows,
  DEFAULT_OLD_RECORD_CHOICES,
  type DraftRow,
  keptRates,
  listedRates,
  type OldRecordChoices,
  type OldRecordCounts,
  oldRecordsToSend,
  parseRate,
  planRateChanges,
  questionsForChanges,
  questionsForSwitchBack,
  rowsFromRates,
  SETTLEMENT_CURRENCY_PURPOSE,
  settlementCurrencyChangeHint,
  switchRates,
} from "@/lib/rate-draft";
import {
  DEFAULT_SETTLEMENT_MODE,
  SETTLEMENT_MODE_HELP,
  SETTLEMENT_MODE_HELP_PATH,
  type SettlementMode,
} from "@/lib/settlement-mode";
import { TIMEZONE_HINT } from "@/lib/timezone";
import { SUPPORTED_CURRENCIES } from "@/lib/zod";
import {
  useDeleteRateMutation,
  useGetMembersQuery,
  useGetMeQuery,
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
 * about old records, and a rate whose currency has records can't be deleted. Switching back to
 * 合併換算 keeps the list as it is and asks, per currency, what its old records use (issue #208).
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
  /** 「舊紀錄要用哪個匯率」 picks by currency; both keeping what the records use now until one is made (issue #208). */
  const [choices, setChoices] = useState<Record<string, OldRecordChoices>>({});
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
  const pRates = ratesQuery.data;
  // As `rows` below shows them: under 保留各幣別 a row struck while the draft was on 合併換算
  // comes back when its currency has records, so it must not read as a deletion here either.
  const pRows = (
    s ? (rowsByCurrency[pCurrency!] ?? (pRates ? rowsFromRates(pRates.rates, pCurrency!) : [])) : []
  ).map((r) =>
    r.removed && pMode === "per_currency" && r.saved && (pRates?.recordCounts[r.base] ?? 0) > 0
      ? { ...r, removed: false }
      : r,
  );
  // A switch to 保留各幣別 saves its typed rates in the PATCH, where the server fills the rows
  // left empty at today's market rate: they go to the preview as the plan's `rates`.
  const switchingToKept = pModeChanging && pMode === "per_currency";
  // A switch back to 合併換算 sends the rates it keeps in the PATCH, and the server deletes the
  // rest (issue #208): they go to the preview as the plan's `rates`, with no list edits on top.
  const switchingBackToMerged = pModeChanging && pMode === "merged";
  // True while every record is being re-converted into a new settlement currency, or the group is
  // (to be) on 保留各幣別 where a rate always applies to every record: nothing is asked or locked.
  const pRewritesAll = pCurrencyChanging || switchedTo === pCurrency || pMode === "per_currency";
  const pListed = pRows
    .filter((r) => pMode === "per_currency" || !r.auto)
    .map((r) => ({ ...r, fallback: fallbacks[`${pCurrency}:${r.base}`] ?? r.fallback }));
  // 「舊紀錄要用哪個匯率」 (issue #208): under 合併換算 one question per changed rate; on a switch
  // back, one per foreign currency with records.
  const questions =
    !s || pRewritesAll
      ? []
      : switchingBackToMerged
        ? questionsForSwitchBack({
            rows: pListed,
            recordCounts: pRates?.recordCounts ?? {},
            settlementCurrency: pCurrency!,
          })
        : questionsForChanges(planRateChanges(pListed).changes, pListed);
  /**
   * What each question sends, once its counts are known. A currency nobody is asked about is left
   * out: it gets the save's own rule (`oldRecordsToSend`'s default), on both requests.
   */
  const oldRecords = questions.flatMap((q) => {
    const n = counts[q.base];
    if (!n) return [];
    const asked = askedGroups(q, n);
    if (!asked.followers && !asked.pinned) return [];
    return [
      { base: q.base, ...oldRecordsToSend(q, n, choices[q.base] ?? DEFAULT_OLD_RECORD_CHOICES) },
    ];
  });
  const typedRates = switchingToKept
    ? pRows.flatMap((r) => {
        const rate = r.removed || r.base === "" ? null : parseRate(r.input);
        return rate === null ? [] : [{ base: r.base, rate }];
      })
    : [];
  // Otherwise the list's own puts and deletions go out after the PATCH (or alone), so the preview
  // applies them on top: deleting a rate under 合併換算 sends its records back to their own day's
  // market rate, and the box has to show that. What 「舊紀錄要用哪個匯率」 keeps converting as now
  // goes as `oldRecords`. Under 保留各幣別 only an unused currency can be deleted, which moves
  // nothing.
  const rateEdits =
    switchingToKept || switchingBackToMerged
      ? null
      : (() => {
          const { changes } = planRateChanges(pListed);
          return {
            put: changes.flatMap((c) => (c.kind === "put" ? [{ base: c.base, rate: c.rate }] : [])),
            remove:
              pMode === "per_currency"
                ? []
                : changes.flatMap((c) => (c.kind === "delete" ? [c.base] : [])),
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
  const typedRatesJson = JSON.stringify({ rates: draftRates, rateEdits, oldRecords });
  const debouncedRates = useDebounced(typedRatesJson, 400);
  const debounced = JSON.parse(debouncedRates) as {
    rates: typeof draftRates;
    rateEdits: typeof rateEdits;
    oldRecords: typeof oldRecords;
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
          ...(debounced.oldRecords.length > 0 && { oldRecords: debounced.oldRecords }),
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
  const storedRows: DraftRow[] | null =
    rowsByCurrency[currency] ??
    (rates ? rowsFromRates(rates, currency) : currencyChanging ? [] : null);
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

  // 儲存 waits for the counts: they decide what the old records are asked and sent.
  const impactReady = questions.every((q) => counts[q.base] !== undefined);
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
          ...(backToMerged && oldRecords.length > 0 && { oldRecords }),
        }).unwrap();
        if (currencyChanging) setSwitchedTo(currency);
      }
      for (const change of backToMerged ? [] : changes) {
        if (ratesWithSwitch && change.kind === "put") continue;
        // A currency nobody was asked about: its records follow, their own rates stay.
        const old = oldRecords.find((o) => o.base === change.base) ?? {
          followers: "change" as const,
          pinned: "keep" as const,
        };
        const choice = { followers: old.followers, pinned: old.pinned };
        if (change.kind === "put") {
          await putRate({
            groupId: id,
            base: change.base,
            quote: currency,
            rate: change.rate,
            ...choice,
          }).unwrap();
        } else {
          await deleteRate({ groupId: id, base: change.base, quote: currency, ...choice }).unwrap();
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
          questions={questions}
          choices={choices}
          onChoiceChange={(base, picked) => setChoices((prev) => ({ ...prev, [base]: picked }))}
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
