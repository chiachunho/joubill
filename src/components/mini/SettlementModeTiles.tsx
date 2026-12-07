"use client";

import { Check } from "lucide-react";
import { type KeyboardEvent, useRef } from "react";

import { formatMoney } from "@/lib/money";
import {
  exampleForeignCurrency,
  SETTLEMENT_MODE_LABEL,
  SETTLEMENT_MODE_TILE,
  SETTLEMENT_MODES,
  type SettlementMode,
} from "@/lib/settlement-mode";
import { cn } from "@/lib/utils";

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
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  // Roving focus, as a radiogroup promises (like SegmentedControl): one Tab stop, the chosen
  // tile, and the arrow keys move both focus and the choice.
  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = SETTLEMENT_MODES.length - 1;
    const next =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? index === last
          ? 0
          : index + 1
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? index === 0
            ? last
            : index - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? last
              : null;
    if (next === null) return;
    e.preventDefault();
    refs.current[next]?.focus();
    if (SETTLEMENT_MODES[next] !== value) onChange(SETTLEMENT_MODES[next]);
  }
  return (
    // Side by side only where each tile fits its example on one line (1,220 TWD + 5,500 JPY
    // needs ~116px, plus the paddings: ~162px a tile, so 22rem leaves room for a wider font or
    // currency pair); narrower, they stack. A container query,
    // since 貨幣與匯率 puts them inside a panel row and 建立群組 doesn't.
    <div className="@container">
      <div
        role="radiogroup"
        aria-label="結算方式"
        className="grid grid-cols-1 gap-2 @min-[22rem]:grid-cols-2"
      >
        {SETTLEMENT_MODES.map((mode, i) => {
          const selected = mode === value;
          return (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              ref={(el) => {
                refs.current[i] = el;
              }}
              disabled={disabled}
              onClick={() => onChange(mode)}
              onKeyDown={(e) => onKeyDown(e, i)}
              className={cn(
                "relative flex flex-col gap-2 rounded-2xl border bg-background/60 p-3 text-left transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-hidden disabled:opacity-50",
                selected
                  ? "border-primary ring-1 ring-primary"
                  : "border-border hover:bg-accent/30",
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
                  {formatMoney(2368, currency, { signed: true })}
                </span>
                {mode === "per_currency" && (
                  <span className="block text-2xs num whitespace-nowrap text-muted-foreground">
                    {formatMoney(1220, currency)} + {formatMoney(5500, foreign)}
                  </span>
                )}
              </span>
              <span className="text-xs font-medium">{SETTLEMENT_MODE_TILE[mode].rate}</span>
              <span className="text-xs text-muted-foreground">
                {SETTLEMENT_MODE_TILE[mode].fit}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
