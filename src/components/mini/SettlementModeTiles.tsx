"use client";

import { Check } from "lucide-react";

import { cn } from "@/lib/utils";
import {
  exampleForeignCurrency,
  SETTLEMENT_MODE_LABEL,
  SETTLEMENT_MODE_TILE,
  SETTLEMENT_MODES,
  type SettlementMode,
} from "@/lib/settlement-mode";

/**
 * 結算方式 as two tiles side by side (issue #201), on 建立群組 and 貨幣與匯率. Each tile carries
 * more than a `RadioCard` row can hold (a name, a balance example, the rate rule and when it
 * fits), so the choice is marked by a primary border and a check in the top-right corner rather
 * than a native radio squeezing the content. The example is fixed and never reads real data;
 * only its currency follows the group's settlement currency.
 */
export function SettlementModeTiles({
  value,
  onChange,
  currency,
  disabled,
}: {
  value: SettlementMode;
  onChange: (mode: SettlementMode) => void;
  /** The (draft) settlement currency, for the example. */
  currency: string;
  disabled?: boolean;
}) {
  const foreign = exampleForeignCurrency(currency);
  return (
    <div role="radiogroup" aria-label="結算方式" className="grid grid-cols-2 gap-2">
      {SETTLEMENT_MODES.map((mode) => {
        const selected = mode === value;
        return (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            onClick={() => onChange(mode)}
            className={cn(
              "relative flex flex-col gap-2 rounded-2xl border bg-background/60 p-3 text-left transition-colors disabled:opacity-50",
              selected ? "border-primary ring-1 ring-primary" : "border-border hover:bg-accent/30",
            )}
          >
            <span
              aria-hidden
              className={cn(
                "absolute top-2.5 right-2.5 flex size-4 items-center justify-center rounded-full",
                selected ? "bg-primary text-primary-foreground" : "border border-border",
              )}
            >
              {selected && <Check className="size-3" strokeWidth={3} />}
            </span>
            <span className="pr-5 text-sm font-semibold">{SETTLEMENT_MODE_LABEL[mode]}</span>
            <span aria-hidden className="rounded-lg bg-secondary/60 px-2.5 py-1.5">
              <span className="block text-sm font-semibold num text-emerald-500">
                +2,368 {currency}
              </span>
              {mode === "per_currency" && (
                <span className="block text-2xs num text-muted-foreground">
                  {/* Breaks at ＋ on a narrow tile, never inside an amount. */}
                  <span className="whitespace-nowrap">1,220 {currency}</span>{" "}
                  <span className="whitespace-nowrap">＋ 5,500 {foreign}</span>
                </span>
              )}
            </span>
            <span className="text-xs font-medium">{SETTLEMENT_MODE_TILE[mode].rate}</span>
            <span className="text-xs text-muted-foreground">{SETTLEMENT_MODE_TILE[mode].fit}</span>
          </button>
        );
      })}
    </div>
  );
}
