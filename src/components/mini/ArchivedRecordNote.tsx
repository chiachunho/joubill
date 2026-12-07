import Link from "next/link";

import type { ArchiveRef } from "@/lib/api-types";
import { formatMoney } from "@/lib/money";

/**
 * The top of an archived record's form (issue #210): which archive it is in, that it can't be
 * changed, and, for a foreign-currency record, the converted amount at the rate frozen when it
 * was archived, which no later group rate moves.
 */
export function ArchivedRecordNote({
  archive,
  amount,
  currency,
  archiveHref,
}: {
  archive: ArchiveRef;
  amount: number;
  currency: string;
  archiveHref: string;
}) {
  return (
    <div className="space-y-1 rounded-2xl bg-secondary/50 px-4 py-3 text-sm">
      <p className="leading-relaxed">
        這筆在「
        <Link href={archiveHref} className="text-primary hover:underline">
          {archive.name}
        </Link>
        」裡，已封存，不能修改或刪除。
      </p>
      {currency !== archive.currency && (
        <p className="text-xs num text-muted-foreground">
          ≈ {formatMoney(amount * archive.rate, archive.currency)} ·
          封存時固定，之後改群組匯率不影響
        </p>
      )}
    </div>
  );
}

/** The archive page of a record's archive. */
export function archiveHref(appBase: string, groupId: string | number, archiveId: number): string {
  return `${appBase}/groups/${groupId}/archives/${archiveId}`;
}
