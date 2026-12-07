import { Skeleton } from "@/components/ui/skeleton";

/** Avatar + two text lines + a right-aligned amount — mirrors a list/balance row. */
function PanelRow() {
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <Skeleton className="size-7 rounded-full" />
      <div className="space-y-1.5 flex-1">
        <Skeleton className="h-3.5 w-24" />
        <Skeleton className="h-2.5 w-16" />
      </div>
      <div className="space-y-1.5 text-right">
        <Skeleton className="ml-auto h-3.5 w-14" />
        <Skeleton className="ml-auto h-2.5 w-8" />
      </div>
    </div>
  );
}

/** A grouped panel of skeleton rows, matching the redesign's bg-secondary panels. */
function Panel({ rows }: { rows: number }) {
  return (
    <div className="divide-y divide-border/40 overflow-hidden rounded-2xl bg-secondary/50">
      {Array.from({ length: rows }).map((_, i) => (
        <PanelRow key={i} />
      ))}
    </div>
  );
}

/** Icon tile + single label, no amount column — mirrors a nav row (e.g. 動態紀錄). */
function NavRowSkeleton() {
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <Skeleton className="size-7 shrink-0 rounded-full" />
      <Skeleton className="h-3.5 flex-1" />
      <Skeleton className="size-3.5 shrink-0" />
    </div>
  );
}

/** Label + input field placeholder. */
function FieldSkeleton({ width = "w-16" }: { width?: string }) {
  return (
    <div className="space-y-2">
      <Skeleton className={`h-3 ${width}`} />
      <Skeleton className="h-10 w-full rounded-lg" />
    </div>
  );
}

/** Group dashboard: header (photo + title + nav) + balances + transfers + expenses. */
export function GroupPageSkeleton() {
  return (
    <div className="space-y-6 py-4">
      <div className="flex items-center justify-center gap-2.5 px-4">
        <Skeleton className="size-8 shrink-0 rounded-full" />
        <Skeleton className="h-4 w-32" />
      </div>

      <section className="px-4">
        <div className="mb-2.5 flex items-center justify-between">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-6 w-12 rounded-lg" />
        </div>
        <Panel rows={3} />
      </section>

      <section className="px-4">
        <div className="mb-2.5 flex items-center justify-between">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-6 w-16 rounded-lg" />
        </div>
        <div className="space-y-2">
          <Skeleton className="h-[72px] w-full rounded-2xl" />
          <Skeleton className="h-[72px] w-full rounded-2xl" />
        </div>
      </section>

      <section className="px-4">
        <div className="mb-2.5 flex items-center justify-between">
          <Skeleton className="h-3 w-28" />
          <Skeleton className="h-6 w-14 rounded-lg" />
        </div>
        <Skeleton className="mb-2 h-3 w-12" />
        <Panel rows={4} />
      </section>
    </div>
  );
}

/** Groups list home. */
export function GroupsListSkeleton() {
  return (
    <div className="py-6">
      <Skeleton className="mb-3 ml-4 h-3 w-20" />
      <div className="mx-4 mb-2 flex items-center justify-between pl-1">
        <Skeleton className="h-2.5 w-12" />
        <Skeleton className="h-7 w-28 rounded-lg" />
      </div>
      <div className="mx-4 divide-y divide-border/50 overflow-hidden rounded-2xl bg-secondary/50">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="flex items-center gap-3 px-4 py-3.5">
            <Skeleton className="size-9 rounded-full" />
            <div className="space-y-1.5 flex-1">
              <Skeleton className="h-3.5 w-32" />
              <Skeleton className="h-2.5 w-16" />
            </div>
            <div className="flex flex-col items-end gap-1.5">
              <Skeleton className="h-2.5 w-6" />
              <Skeleton className="h-3.5 w-16" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Stats page: header + view/range controls + three chart panels. */
export function StatsSkeleton() {
  return (
    <div className="space-y-6 py-4">
      <div className="space-y-1.5 px-4">
        <Skeleton className="h-6 w-16" />
        <Skeleton className="h-2.5 w-8" />
      </div>
      <section className="px-4">
        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <Skeleton className="mb-2.5 h-3 w-16" />
            <Skeleton className="h-9 w-full rounded-lg" />
          </div>
          <div>
            <Skeleton className="mb-2.5 h-3 w-10" />
            <Skeleton className="h-9 w-full rounded-lg" />
          </div>
        </div>
      </section>
      <section className="px-4">
        <Skeleton className="mb-2.5 h-3 w-28" />
        <div className="rounded-2xl bg-secondary/50 px-4 py-4">
          <Skeleton className="h-[200px] w-full rounded-lg" />
        </div>
      </section>
      <section className="px-4">
        <Skeleton className="mb-2.5 h-3 w-20" />
        <div className="rounded-2xl bg-secondary/50 px-4 py-4">
          <Skeleton className="h-[220px] w-full rounded-lg" />
        </div>
      </section>
      <section className="px-4">
        <Skeleton className="mb-2.5 h-3 w-20" />
        <div className="rounded-2xl bg-secondary/30 px-4 py-4">
          <Skeleton className="h-[160px] w-full rounded-lg" />
        </div>
      </section>
    </div>
  );
}

/**
 * Group settings: the 成員 section, then the one card of single entries (Telegram 群組,
 * 貨幣與匯率, 動態紀錄, 匯出, 刪除群組).
 */
export function GroupSettingsSkeleton() {
  return (
    <div className="space-y-6 py-4">
      <div className="px-4">
        <Skeleton className="h-5 w-24" />
      </div>

      <GroupCardSkeleton />

      <section className="px-4">
        <Skeleton className="mb-2.5 h-3 w-16" />
        <Panel rows={4} />
      </section>

      <section className="px-4">
        <div className="divide-y divide-border/40 overflow-hidden rounded-2xl bg-secondary/50">
          <NavRowSkeleton />
          <NavRowSkeleton />
          <NavRowSkeleton />
          <NavRowSkeleton />
        </div>
      </section>
    </div>
  );
}

/** The 群組設定 card: the group's picture and name (issue #195). */
export function GroupCardSkeleton() {
  return (
    <section className="px-4">
      <div className="flex items-center gap-4 rounded-2xl bg-secondary/50 px-4 py-4">
        <Skeleton className="size-12 shrink-0 rounded-full" />
        <Skeleton className="h-4 w-32" />
      </div>
    </section>
  );
}

/**
 * Generic settings sub-page shell: back header + one panel of a few rows.
 * Used while the 貨幣與匯率 sub-page loads: a panel under a page title.
 */
export function SettingsSubpageSkeleton() {
  return (
    <div className="space-y-6 py-4">
      <div className="px-4">
        <Skeleton className="h-5 w-32" />
      </div>

      <section className="px-4">
        <Panel rows={3} />
      </section>
    </div>
  );
}

/** Beancount 帳戶設定: the description, then the panel of three account fields. */
export function BeancountSettingsSkeleton() {
  return (
    <>
      <section className="space-y-2 px-4">
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-3 w-2/3" />
      </section>
      <section className="px-4">
        <div className="space-y-3 rounded-2xl bg-secondary/50 px-4 py-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="space-y-1.5">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-8 w-full rounded-lg" />
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

/** 匯出 beancount: three range rows, then the action rows. */
export function BeancountExportSkeleton() {
  return (
    <>
      <section className="px-4">
        <Skeleton className="mb-2.5 h-3 w-10" />
        <Panel rows={3} />
      </section>
      <section className="px-4">
        <div className="divide-y divide-border/40 overflow-hidden rounded-2xl bg-secondary/50">
          <NavRowSkeleton />
          <NavRowSkeleton />
        </div>
      </section>
    </>
  );
}

/** Rows shaped like a 自訂匯率 row (icon tile, one line, the delete button's slot). */
export function RateRowsSkeleton({ rows = 2 }: { rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-2 px-4 py-2.5">
          <Skeleton className="h-3.5 w-16 shrink-0" />
          <div className="flex h-8 flex-1 items-center justify-end rounded-lg bg-background/60 px-3">
            <Skeleton className={`h-3.5 ${i % 2 ? "w-10" : "w-14"}`} />
          </div>
          <Skeleton className="size-3.5 shrink-0" />
        </div>
      ))}
    </>
  );
}

/** Personal settings: profile block + about section. */
export function PersonalSettingsSkeleton() {
  return (
    <div className="space-y-6 py-4">
      <div className="px-4">
        <Skeleton className="h-5 w-24" />
      </div>

      <section className="px-4">
        <div className="flex items-center gap-4 rounded-2xl bg-secondary/50 px-4 py-4">
          <Skeleton className="size-12 rounded-full" />
          <div className="space-y-1.5">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-3 w-20" />
          </div>
        </div>
      </section>

      <section className="px-4">
        <Skeleton className="mb-2.5 h-3 w-8" />
        <div className="overflow-hidden rounded-2xl bg-secondary/50">
          <div className="flex items-center justify-between px-4 py-3">
            <Skeleton className="h-3.5 w-10" />
            <Skeleton className="h-3.5 w-16" />
          </div>
        </div>
      </section>
    </div>
  );
}

/** Expense / settlement form. Expense adds the split-type toggle + participant panel. */
export function FormSkeleton({ variant }: { variant: "expense" | "settlement" }) {
  return (
    <div className="flex flex-col gap-5 px-4 py-4">
      <Skeleton className="h-6 w-28" />

      {variant === "expense" ? (
        <>
          <div className="flex gap-2">
            <div className="flex-1">
              <FieldSkeleton />
            </div>
            <div className="w-28">
              <FieldSkeleton />
            </div>
          </div>
          <FieldSkeleton />
          <FieldSkeleton />
          <FieldSkeleton />
          <div className="space-y-2">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-9 w-full rounded-lg" />
          </div>
          <div className="space-y-2">
            <Skeleton className="h-3 w-16" />
            <div className="divide-y divide-border/40 overflow-hidden rounded-2xl bg-secondary/50">
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="flex items-center gap-3 px-4 py-3">
                  <Skeleton className="size-4 rounded-sm" />
                  <Skeleton className="size-7 rounded-full" />
                  <Skeleton className="h-3.5 w-24 flex-1" />
                  <Skeleton className="h-9 w-24 rounded-lg" />
                </div>
              ))}
            </div>
          </div>
        </>
      ) : (
        <>
          <FieldSkeleton width="w-28" />
          <FieldSkeleton width="w-28" />
          <div className="flex gap-2">
            <div className="flex-1">
              <FieldSkeleton />
            </div>
            <div className="w-28">
              <FieldSkeleton />
            </div>
          </div>
          <FieldSkeleton />
        </>
      )}

      <Skeleton className="h-10 w-full rounded-lg" />
    </div>
  );
}

/** Activity feed: title + a day heading and a panel of two-line rows. */
export function ActivitySkeleton() {
  return (
    <div className="space-y-6 py-4">
      <div className="px-4">
        <Skeleton className="h-5 w-20" />
      </div>
      <section className="px-4">
        <Skeleton className="mb-2.5 h-3 w-16" />
        <div className="divide-y divide-border/40 overflow-hidden rounded-2xl bg-secondary/50">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3 px-4 py-3">
              <Skeleton className="size-7 shrink-0 rounded-full" />
              <div className="space-y-1.5 min-w-0 flex-1">
                <Skeleton className="h-3 w-2/3" />
                <Skeleton className="h-2.5 w-2/5" />
              </div>
              <Skeleton className="h-2.5 w-8 shrink-0" />
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

/** 建立群組 / 輸入邀請碼: a title, one or two labelled fields and a full-width button. */
export function GroupFormSkeleton({ fields = 2 }: { fields?: number }) {
  return (
    <div className="space-y-5 px-4 py-4">
      <div className="space-y-2">
        <Skeleton className="h-4 w-12" />
        <Skeleton className="h-6 w-28" />
      </div>
      {Array.from({ length: fields }).map((_, i) => (
        <FieldSkeleton key={i} />
      ))}
      <Skeleton className="h-9 w-full rounded-lg" />
    </div>
  );
}

/** /join/<code>: the group's avatar, name and member count, then the join button. */
export function JoinSkeleton() {
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-16">
      <Skeleton className="size-12 rounded-full" />
      <Skeleton className="h-5 w-32" />
      <Skeleton className="h-3.5 w-24" />
      <Skeleton className="mt-3 h-9 w-full max-w-xs rounded-lg" />
    </div>
  );
}

export function LinkedAppsSkeleton() {
  return (
    <div className="space-y-6 py-4" aria-busy="true" aria-label="載入中">
      <div className="space-y-2 px-4">
        <Skeleton className="h-5 w-20" />
        <Skeleton className="h-3 w-3/4" />
      </div>
      <section className="px-4">
        <Skeleton className="mb-2.5 h-3 w-14" />
        <Skeleton className="h-10 rounded-lg" />
      </section>
      <section className="px-4">
        <Skeleton className="mb-2.5 h-3 w-12" />
        <div className="divide-y divide-border/40 overflow-hidden rounded-2xl bg-secondary/50">
          {[0, 1].map((i) => (
            <div key={i} className="space-y-1.5 px-4 py-3">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-3 w-48" />
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

/** 合併帳號: the title, the two account cards, then the 合併後 panel. */
export function AccountMergeSkeleton() {
  return (
    <div className="space-y-6 py-4" aria-busy="true" aria-label="載入中">
      <div className="space-y-2 px-4">
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-3.5 w-full" />
      </div>

      <section className="px-4">
        <Skeleton className="mb-2.5 h-3 w-20" />
        <div className="space-y-2">
          <Skeleton className="h-[66px] w-full rounded-2xl" />
          <Skeleton className="mx-auto h-3 w-10" />
          <Skeleton className="h-[66px] w-full rounded-2xl" />
        </div>
      </section>

      <section className="px-4">
        <Skeleton className="mb-2.5 h-3 w-16" />
        <Panel rows={3} />
      </section>
    </div>
  );
}

/** OAuth 授權: the centred title, the app card, then the permission choices. */
export function OAuthConsentSkeleton() {
  return (
    <div className="space-y-6 py-4" aria-busy="true" aria-label="載入中">
      <div className="space-y-2 px-4">
        <Skeleton className="mx-auto h-5 w-2/3" />
        <Skeleton className="mx-auto h-3 w-3/4" />
      </div>
      <div className="px-4">
        <Skeleton className="h-28 rounded-2xl" />
      </div>
      <div className="px-4">
        <Skeleton className="h-32 rounded-lg" />
      </div>
    </div>
  );
}

/** 使用紀錄: the title and its note, the filter, then a few call rows. */
export function McpCallsSkeleton() {
  return (
    <div className="space-y-5 py-4" aria-busy="true" aria-label="載入中">
      <div className="space-y-2 px-4">
        <Skeleton className="h-5 w-20" />
        <Skeleton className="h-3 w-full" />
      </div>
      <div className="px-4">
        <Skeleton className="h-10 rounded-lg" />
      </div>
      <McpCallRowsSkeleton busy={false} />
    </div>
  );
}

/**
 * The call rows alone, while a new filter loads under a header that stays. `busy={false}`
 * when nested in a skeleton that already announces itself, so it isn't announced twice.
 */
export function McpCallRowsSkeleton({ busy = true }: { busy?: boolean }) {
  return (
    <div
      className="space-y-2 px-4"
      aria-busy={busy || undefined}
      aria-label={busy ? "載入中" : undefined}
    >
      {Array.from({ length: 5 }).map((_, i) => (
        <Skeleton key={i} className="h-12 w-full rounded-lg" />
      ))}
    </div>
  );
}

/** 封存紀錄: title and description, a month heading, a panel of checkbox rows, the footer. */
export function ArchiveSelectSkeleton() {
  return (
    <div className="space-y-6 py-4">
      <div className="space-y-2 px-4">
        <Skeleton className="h-5 w-20" />
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-3 w-2/3" />
      </div>
      <section className="px-4">
        <Skeleton className="mb-2.5 h-3 w-16" />
        <div className="divide-y divide-border/40 overflow-hidden rounded-2xl bg-secondary/50">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3 px-4 py-3">
              <Skeleton className="size-4 shrink-0 rounded-sm" />
              <div className="space-y-1.5 min-w-0 flex-1">
                <Skeleton className="h-3.5 w-2/3" />
                <Skeleton className="h-2.5 w-2/5" />
              </div>
              <Skeleton className="h-3.5 w-14 shrink-0" />
            </div>
          ))}
        </div>
      </section>
      <div className="px-4">
        <Skeleton className="h-10 w-full rounded-lg" />
      </div>
    </div>
  );
}

/** One archive: title, the summary panel, then the record list. */
export function ArchiveDetailSkeleton() {
  return (
    <div className="space-y-6 py-4">
      <div className="space-y-2 px-4">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-3 w-32" />
      </div>
      <section className="px-4">
        <div className="space-y-3 rounded-2xl bg-secondary/50 px-4 py-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="flex justify-between">
              <Skeleton className="h-3 w-12" />
              <Skeleton className="h-3 w-28" />
            </div>
          ))}
        </div>
      </section>
      <section className="px-4">
        <Skeleton className="mb-2.5 h-3 w-16" />
        <Panel rows={4} />
      </section>
    </div>
  );
}
