import { STANDING_LABEL, standingOf } from "@/lib/group-list";
import { formatMoney } from "@/lib/money";

/**
 * A person's balance as the group list and the group page both show it: 應收 / 應付 above
 * the amount (green / red), or 已結清. The word carries the direction, so the amount has
 * no sign.
 */
export function BalanceStanding({ amount, currency }: { amount: number; currency: string }) {
  const standing = standingOf(amount);
  if (standing === "settled") {
    return <span className="shrink-0 text-xs text-muted-foreground">{STANDING_LABEL.settled}</span>;
  }
  const tone = standing === "receive" ? "text-emerald-500" : "text-rose-500";
  return (
    <span className={`flex shrink-0 flex-col items-end ${tone}`}>
      <span className="text-xs leading-tight">{STANDING_LABEL[standing]}</span>
      <span className="text-sm leading-tight font-semibold num">
        {formatMoney(Math.abs(amount), currency)}
      </span>
    </span>
  );
}
