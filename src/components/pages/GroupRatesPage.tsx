"use client";

import { use, useCallback, useState } from "react";
import { Clock, Coins } from "lucide-react";

import { PageHeader } from "@/components/mini/PageHeader";
import { Panel } from "@/components/mini/Panel";
import { IconTile } from "@/components/mini/IconTile";
import { CustomRatesSection } from "@/components/mini/CustomRatesSection";
import { ErrorNote } from "@/components/mini/ErrorNote";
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
import { TIMEZONE_PURPOSE } from "@/lib/timezone";
import {
  settlementCurrencyChangeHint,
  SETTLEMENT_CURRENCY_PURPOSE,
  type DraftRow,
  locksExisting,
  planRateChanges,
  rowsFromRates,
} from "@/lib/rate-draft";
import { SUPPORTED_CURRENCIES } from "@/lib/zod";
import {
  useDeleteRateMutation,
  useGetRatesQuery,
  useGetSettingsQuery,
  usePutRateMutation,
  useUpdateGroupSettingsMutation,
} from "@/store/api";

/**
 * 貨幣與匯率: the page behind the group settings row of the same name. 結算貨幣, 時區 and the
 * group's 自訂匯率 are edited together and sent by the one 儲存 at the bottom (issue #195), with
 * no confirmation dialog: what a change will do is written next to it instead. Leaving the page
 * drops whatever wasn't saved.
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

  const settingsQuery = useGetSettingsQuery(id);
  const ratesQuery = useGetRatesQuery(id);
  const settings = settingsQuery.data;
  const [updateGroupSettings] = useUpdateGroupSettingsMutation();
  const [putRate] = usePutRateMutation();
  const [deleteRate] = useDeleteRateMutation();

  // The unsaved page: null = as saved.
  const [draftCurrency, setDraftCurrency] = useState<string | null>(null);
  const [draftTimezone, setDraftTimezone] = useState<string | null>(null);
  /** The rate list as edited, per settlement currency (switching back shows that currency's rows). */
  const [rowsByCurrency, setRowsByCurrency] = useState<Record<string, DraftRow[]>>({});
  /** Today's market rate per `<quote>:<base>`, what an empty field stands for. Kept apart from
   *  the rows so its arrival doesn't freeze an untouched list into a draft (which would then
   *  ignore the rates refetched behind a cached copy). */
  const [fallbacks, setFallbacks] = useState<Record<string, string>>({});
  const [applyToOld, setApplyToOld] = useState<Record<string, boolean>>({});
  /** Existing records each changed currency would re-convert (undefined while loading). */
  const [counts, setCounts] = useState<Record<string, number | undefined>>({});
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
    (base: string, n: number | undefined) =>
      setCounts((prev) => (prev[base] === n ? prev : { ...prev, [base]: n })),
    [],
  );

  const error = settingsQuery.error;
  if (error) return <LoadError detail={describeError(error)} />;
  if (!settings) return <SettingsSubpageSkeleton />;

  const savedCurrency = settings.settlementCurrency;
  const currency = draftCurrency ?? savedCurrency;
  const timezone = draftTimezone ?? settings.timezone;
  const currencyChanging = currency !== savedCurrency;
  const timezoneChanging = timezone !== settings.timezone;

  const rates = ratesQuery.data?.rates;
  // For a new settlement currency, the saved rates already quoted in it (kept from before rates
  // were deleted on a currency change) survive the save and apply again, so they are listed.
  const draftRows: DraftRow[] | null =
    rowsByCurrency[currency] ??
    (rates ? rowsFromRates(rates, currency) : currencyChanging ? [] : null);
  const rows =
    draftRows?.map((r) => ({ ...r, fallback: fallbacks[`${currency}:${r.base}`] })) ?? null;
  const { changes, invalid } = planRateChanges(rows ?? []);

  // 儲存 waits for the counts: they decide whether old records are locked.
  // True while every record is being re-converted into a new default: no old-records box, no lock.
  const rewritingAll = currencyChanging || switchedTo === currency;
  const impactReady = rewritingAll || changes.every((c) => counts[c.base] !== undefined);
  const dirty = currencyChanging || timezoneChanging || changes.length > 0;
  // A rate list that failed to load holds no change, and must not keep 結算貨幣 / 時區 unsaved.
  const canSave =
    dirty && (rows !== null || ratesQuery.isError) && !invalid && impactReady && !saving;

  async function save() {
    if (!canSave) return;
    setSaving(true);
    setErrMsg(null);
    try {
      if (currencyChanging || timezoneChanging) {
        await updateGroupSettings({
          groupId: id,
          ...(currencyChanging && { settlementCurrency: currency }),
          ...(timezoneChanging && { timezone }),
        }).unwrap();
        if (currencyChanging) setSwitchedTo(currency);
      }
      for (const change of changes) {
        const lock = locksExisting({
          applyToOld: applyToOld[change.base] ?? false,
          affected: counts[change.base] ?? 0,
          currencyChanging: rewritingAll,
        });
        if (change.kind === "put") {
          await putRate({
            groupId: id,
            base: change.base,
            quote: currency,
            rate: change.rate,
            lockExisting: lock,
          }).unwrap();
        } else {
          await deleteRate({ groupId: id, base: change.base, quote: currency, lock }).unwrap();
        }
      }
      // Read back what was saved before dropping the draft, so the page never shows the old values.
      await Promise.all([settingsQuery.refetch(), ratesQuery.refetch()]);
      setDraftCurrency(null);
      setDraftTimezone(null);
      setRowsByCurrency({});
      setApplyToOld({});
      setSwitchedTo(null);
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
                <SelectTrigger aria-label="結算貨幣" className="h-8 w-24 border-0 bg-background/60">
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
                {settlementCurrencyChangeHint(savedCurrency, currency)}
              </p>
            )}
          </div>
          <div className="space-y-2 px-4 py-3">
            <div className="flex items-center gap-3">
              <IconTile icon={Clock} />
              <span className="flex-1 text-sm">時區</span>
              <div className="w-56 max-w-[60%]">
                <TimeZoneSelect
                  value={timezone}
                  disabled={saving}
                  className="h-8 rounded-lg border-0 bg-background/60 text-sm"
                  onChange={(tz) => setDraftTimezone(tz === settings.timezone ? null : tz)}
                />
              </div>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">{TIMEZONE_PURPOSE}</p>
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
          currencyChanging={rewritingAll}
          rows={rows}
          onRowsChange={(next) =>
            setRowsByCurrency((prev) => ({
              ...prev,
              [currency]: next(prev[currency] ?? draftRows ?? []),
            }))
          }
          onFallback={(base, value) => onFallback(`${currency}:${base}`, value)}
          changes={changes}
          applyToOld={applyToOld}
          onApplyToOldChange={(base, apply) =>
            setApplyToOld((prev) => ({ ...prev, [base]: apply }))
          }
          counts={counts}
          onCount={onCount}
          disabled={saving}
        />
      )}

      <section className="space-y-2 px-4">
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
