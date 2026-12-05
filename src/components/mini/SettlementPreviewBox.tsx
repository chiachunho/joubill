"use client";

import type { ComponentType, ReactNode } from "react";
import { ArrowRight, Scale } from "lucide-react";

import { InfoPopover } from "@/components/mini/InfoPopover";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoney } from "@/lib/money";
import type { SettlementPreviewResponse } from "@/lib/api-types";
import { SETTLEMENT_SWITCH_HELP_PATH } from "@/lib/settlement-mode";

/**
 * 儲存後，餘額會這樣變 (issue #201): shown above 儲存 whenever the save would move a balance
 * (another 結算方式 or 結算貨幣, or a changed rate list), in place of a confirmation dialog. Each member's balance now, struck through, and after the save, in
 * bold, from `POST …/settings/preview` (the same planning the save uses, so the numbers are
 * the balances right after it). Styled like 「這些改動會碰到舊紀錄」.
 */
export function SettlementPreviewBox({
  explainsMode,
  currency,
  preview,
  loading,
  failed,
  onRetry,
  names,
  rates,
  HelpAction,
}: {
  /** Another 結算方式 is picked: the `?` explains what switching does. */
  explainsMode: boolean;
  /** The (draft) settlement currency the "after" column is in. */
  currency: string;
  preview: SettlementPreviewResponse | undefined;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  /** userId → name. */
  names: (userId: number) => string;
  /** Under 保留各幣別: the one rate each foreign currency will use, as the list shows it. */
  rates: Array<{ base: string; rate: string }>;
  HelpAction: ComponentType<{
    path: string;
    className: string;
    children: ReactNode;
    newTab?: boolean;
  }>;
}) {
  const toPerCurrency = preview?.to.settlementMode === "per_currency";
  // A new 結算貨幣 clears every record's own rate (issue #208), which the hint under the select
  // says, so there is no paused or restored rate to mention here.
  const currencyChanges =
    preview !== undefined && preview.from.settlementCurrency !== preview.to.settlementCurrency;
  const pins = currencyChanges
    ? 0
    : toPerCurrency
      ? (preview?.pins.before ?? 0)
      : (preview?.pins.after ?? 0);
  const changed = preview?.balances ?? [];
  return (
    <div className="rounded-2xl border border-border bg-secondary/30 px-4 py-3">
      <div className="flex gap-3">
        <Scale className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="space-y-2 min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <p className="text-sm font-semibold">儲存後，餘額會這樣變（{currency}）</p>
            {explainsMode && (
              <InfoPopover
                label="餘額變化的說明"
                helpPath={SETTLEMENT_SWITCH_HELP_PATH}
                HelpAction={HelpAction}
              >
                {toPerCurrency ? (
                  <>
                    {rates.map((r) => (
                      <p key={r.base}>
                        過去的 {r.base} 紀錄都改用 {r.rate} 換算。
                      </p>
                    ))}
                    {pins > 0 && (
                      <p>有 {pins} 筆紀錄自己填過匯率，先不用那個匯率；改回合併換算就恢復。</p>
                    )}
                  </>
                ) : (
                  <>
                    <p>
                      外幣紀錄改回各自換算：沒填匯率的照下面留下的自訂匯率，沒有自訂匯率就用那天的市場匯率。
                    </p>
                    {pins > 0 && <p>有 {pins} 筆紀錄自己填過匯率，恢復用那個匯率。</p>}
                  </>
                )}
              </InfoPopover>
            )}
          </div>

          {failed && !loading ? (
            <p className="text-xs text-muted-foreground">
              無法預覽餘額變化，
              <button type="button" className="font-medium underline" onClick={onRetry}>
                再試一次
              </button>
            </p>
          ) : !preview || loading ? (
            <div className="space-y-2" aria-hidden>
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-3/4" />
            </div>
          ) : changed.length === 0 ? (
            <p className="text-xs text-muted-foreground">大家都已結清，餘額不會變</p>
          ) : (
            <ul className="space-y-1">
              {changed.map((b) => (
                <li key={b.userId} className="flex items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 truncate">{names(b.userId)}</span>
                  <span className="text-xs num text-muted-foreground line-through">
                    {formatMoney(b.before, preview.from.settlementCurrency)}
                  </span>
                  <ArrowRight className="size-3 shrink-0 text-muted-foreground" />
                  <span className="font-semibold num">{formatMoney(b.after, currency)}</span>
                </li>
              ))}
            </ul>
          )}

          {preview && preview.unavailableRates.length > 0 && (
            <p className="text-xs leading-relaxed text-muted-foreground">
              暫時抓不到 {preview.unavailableRates.join("、")}{" "}
              的市場匯率：可以在上面新增它自己填一個匯率；不填的話，儲存後這些紀錄先照各自那天的市場匯率換算，下次記這個幣別時會再試著建立匯率。
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
