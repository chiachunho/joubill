import { Lock } from "lucide-react";
import Link from "next/link";

import { Input } from "@/components/ui/input";
import type { ArchiveRef } from "@/lib/api-types";
import { formatMoney } from "@/lib/money";

/**
 * Classes for an archived record's disabled fieldset: the controls stay disabled, but read at
 * full strength, since the record is there to be read, not greyed out as unavailable. A
 * picker's ▾ is dropped too, since it promises a list that will not open.
 */
export const READ_ONLY_FIELDS =
  "[&_:disabled]:cursor-default [&_:disabled]:opacity-100! [&_[role=combobox]:disabled>svg]:hidden";

/** The top of an archived record's form (issue #210): which archive it is in, and that it can't be changed. */
export function ArchivedRecordNote({
  archive,
  archiveHref,
}: {
  archive: ArchiveRef;
  archiveHref: string;
}) {
  return (
    <div className="flex items-start gap-2.5 rounded-2xl bg-secondary/50 px-4 py-3 text-sm">
      <Lock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <p className="leading-relaxed">
        這筆在「
        <Link href={archiveHref} className="font-medium text-primary hover:underline">
          {archive.name}
        </Link>
        」裡，已封存，不能修改或刪除。
      </p>
    </div>
  );
}

/**
 * An archived foreign-currency record's rate: the one frozen when it was archived, which no
 * later group rate moves, with the converted amount under it.
 */
export function ArchivedRateField({
  archive,
  amount,
  currency,
}: {
  archive: ArchiveRef;
  amount: number;
  currency: string;
}) {
  return (
    <label className="space-y-2 block">
      <span className="text-sm font-medium">
        匯率（1 {currency} = ? {archive.currency}）
      </span>
      <Input value={String(archive.rate)} readOnly disabled className="num" />
      <span className="block text-xs num text-muted-foreground">
        ≈ {formatMoney(amount * archive.rate, archive.currency)} · 封存時固定，之後改群組匯率不影響
      </span>
    </label>
  );
}

/** The archive page of a record's archive. */
export function archiveHref(appBase: string, groupId: string | number, archiveId: number): string {
  return `${appBase}/groups/${groupId}/archives/${archiveId}`;
}
