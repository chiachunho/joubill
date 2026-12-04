import Link from "next/link";

import { Skeleton } from "@/components/ui/skeleton";

/**
 * In place of a record form's 匯率 field under 保留各幣別 (issue #201): every record in a
 * currency converts at the group's one rate, so there is nothing to type per record. Shows what
 * the record comes to in the settlement currency and links to 貨幣與匯率, where that rate is.
 */
export function GroupRateLine({
  converted,
  loading,
  settlementCurrency,
  ratesHref,
}: {
  /** The amount in the settlement currency, or null when there is no amount or rate yet. */
  converted: number | null;
  loading: boolean;
  settlementCurrency: string;
  ratesHref: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
      {loading ? (
        <Skeleton className="h-4 w-40" />
      ) : (
        <span className="num">
          {converted != null
            ? `≈ ${converted.toFixed(2)} ${settlementCurrency}`
            : `用群組匯率換算成 ${settlementCurrency}`}
        </span>
      )}
      <Link href={ratesHref} prefetch={false} className="shrink-0 font-medium text-primary">
        修改匯率
      </Link>
    </div>
  );
}
