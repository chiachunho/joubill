"use client";

import { Archive, ArrowRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { use, useMemo, useState } from "react";

import { ArchiveDialog } from "@/components/mini/ArchiveDialog";
import { Avatar } from "@/components/mini/Avatar";
import { EmptyState } from "@/components/mini/EmptyState";
import { LoadError } from "@/components/mini/LoadError";
import { PageHeader } from "@/components/mini/PageHeader";
import { Panel } from "@/components/mini/Panel";
import { RefundIcon } from "@/components/mini/RefundIcon";
import { ArchiveSelectSkeleton } from "@/components/mini/skeletons";
import type { Platform } from "@/components/pages/platform";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { describeError } from "@/lib/api-error";
import type { CandidatesResponse, MembersResponse } from "@/lib/api-types";
import {
  defaultSelection,
  isBalanced,
  selectionNets,
  selectionProblem,
  unitOf,
} from "@/lib/archive-plan";
import { memberLabels } from "@/lib/label";
import { formatMoney } from "@/lib/money";
import { recordSections } from "@/lib/record-sections";
import { cn } from "@/lib/utils";
import {
  useGetArchiveCandidatesQuery,
  useGetAvatarsQuery,
  useGetMembersQuery,
  useGetMeQuery,
} from "@/store/api";

type Candidate = CandidatesResponse["records"][number];

/**
 * 封存紀錄 (issue #210): pick the records to archive. Starts with everything up to the last time
 * everyone was square (`defaultSelection`); the footer shows, live, whether the pick nets to zero
 * for everyone, which is what the server checks again when it archives.
 */
export function ArchiveSelectPage({
  params,
  platform,
}: {
  params: Promise<{ id: string }>;
  platform: Platform;
}) {
  const { id } = use(params);
  const router = useRouter();
  const backHref = `${platform.basePath}/groups/${id}/archives`;
  platform.useBack(backHref);

  const { data, error } = useGetArchiveCandidatesQuery(id);
  const { data: members } = useGetMembersQuery(id);
  const { data: avatars } = useGetAvatarsQuery(id);
  const { data: me } = useGetMeQuery();
  const selfPhotoUrl = platform.useSelfPhoto();
  const selfId = me?.userId;
  const photos = useMemo<Record<number, string | null>>(() => {
    const base: Record<number, string | null> = { ...(avatars?.userPhotos ?? {}) };
    if (selfId && selfPhotoUrl && !base[selfId]) base[selfId] = selfPhotoUrl;
    return base;
  }, [avatars, selfId, selfPhotoUrl]);

  if (error) return <LoadError detail={describeError(error)} />;
  if (!data) return <ArchiveSelectSkeleton />;

  return (
    // A column at least the screen's height, so the footer sits at the bottom of the screen
    // even when the list is short (and sticks there when it is long). `-mb-10` cancels the
    // layout's bottom padding, which would otherwise leave a gap under it.
    <div className="-mb-10 flex min-h-dvh flex-col pt-4">
      <PageHeader
        back={<platform.BackLink href={backHref} />}
        title="封存紀錄"
        description="已先勾好最近一次結清以前的紀錄。勾選的合起來，每個人都要是 0 才能封存；期間取勾選紀錄的第一天到最後一天。"
      />
      {data.records.length === 0 ? (
        <div className="mt-6">
          <EmptyState icon={Archive} title="目前的帳沒有紀錄">
            記帳之後，等大家結清再來封存。
          </EmptyState>
        </div>
      ) : (
        // Keyed on the data so a refetch (someone archived meanwhile) starts the pick over.
        <Selection
          key={data.records.map((r) => r.id).join(",")}
          groupId={id}
          data={data}
          members={members?.members ?? []}
          photos={photos}
          selfUserId={selfId}
          onDone={(archiveId) =>
            router.replace(`${platform.basePath}/groups/${id}/archives/${archiveId}`)
          }
        />
      )}
    </div>
  );
}

/**
 * A section's records in the list's order, with each refund moved to sit right under its
 * expense when both are in the section, so the pair reads as the one unit it is archived as.
 */
function withRefundsUnderParents(records: Candidate[]): Array<{ r: Candidate; nested: boolean }> {
  const ids = new Set(records.map((r) => r.id));
  const nestedUnder = new Map<number, Candidate[]>();
  for (const r of records)
    if (r.type === "refund" && r.refundOf != null && ids.has(r.refundOf)) {
      const list = nestedUnder.get(r.refundOf) ?? [];
      list.push(r);
      nestedUnder.set(r.refundOf, list);
    }
  const out: Array<{ r: Candidate; nested: boolean }> = [];
  for (const r of records) {
    if (r.type === "refund" && r.refundOf != null && ids.has(r.refundOf)) continue;
    out.push({ r, nested: false });
    for (const child of nestedUnder.get(r.id) ?? []) out.push({ r: child, nested: true });
  }
  return out;
}

function Selection({
  groupId,
  data,
  members,
  photos,
  selfUserId,
  onDone,
}: {
  groupId: string;
  data: CandidatesResponse;
  members: MembersResponse["members"];
  photos: Record<number, string | null>;
  selfUserId: number | undefined;
  onDone: (archiveId: number) => void;
}) {
  const records = data.records;
  const [selected, setSelected] = useState<Set<number>>(() => new Set(defaultSelection(records)));
  const [open, setOpen] = useState(false);
  const labels = useMemo(() => memberLabels(members), [members]);

  // Newest first, like the group's list.
  const sections = useMemo(
    () =>
      recordSections(
        [...records].sort((a, b) =>
          a.spentAt === b.spentAt ? b.id - a.id : a.spentAt < b.spentAt ? 1 : -1,
        ),
      ),
    [records],
  );
  const byId = useMemo(() => new Map(records.map((r) => [r.id, r])), [records]);

  // Everyone the records touch, in the members list's order, so the footer keeps showing a
  // person at 0 rather than dropping them once they balance.
  const people = useMemo(() => {
    const involved = new Set(records.flatMap((r) => r.nets.map((n) => n.userId)));
    const order = members.map((m) => m.id).filter((id) => involved.has(id));
    for (const id of involved) if (!order.includes(id)) order.push(id);
    return order;
  }, [records, members]);

  const nets = selectionNets(records, selected);
  const problem = selectionProblem(records, selected);
  const offCount = people.filter(
    (userId) => !isBalanced(new Map([[userId, nets.get(userId) ?? 0]])),
  ).length;

  const name = (userId: number) => (userId === selfUserId ? "你" : (labels.get(userId) ?? "?"));
  const avatar = (userId: number, size: "xs" | "sm") => (
    <Avatar src={photos[userId]} name={labels.get(userId) ?? "?"} userId={userId} size={size} />
  );

  function toggle(ids: number[], on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids)
        for (const u of unitOf(records, id)) {
          if (on) next.add(u);
          else next.delete(u);
        }
      return next;
    });
  }

  function describe(r: Candidate): string {
    if (r.type === "settlement") {
      const from = r.payerIds[0];
      const to = r.debtorIds[0];
      return `${from ? name(from) : "?"} → ${to ? name(to) : "?"}`;
    }
    const parent = r.refundOf ? byId.get(r.refundOf) : undefined;
    if (r.type === "refund") return `${parent?.description || r.description || "支出"} 退稅`;
    return r.description || "支出";
  }

  function body(r: Candidate) {
    if (r.type === "settlement") {
      const from = r.payerIds[0];
      const to = r.debtorIds[0];
      return (
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-sm font-medium">
          {from != null && avatar(from, "sm")}
          <span className="truncate">{from != null ? name(from) : "?"}</span>
          <ArrowRight className="size-3 shrink-0 text-muted-foreground" aria-hidden />
          {to != null && avatar(to, "sm")}
          <span className="truncate">{to != null ? name(to) : "?"}</span>
        </span>
      );
    }
    // An expense shows who paid; a refund, who received it.
    const who = r.type === "refund" ? r.debtorIds[0] : r.payerIds[0];
    return (
      <>
        {who != null && avatar(who, "sm")}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 text-sm font-medium">
            {r.type === "refund" && (
              <RefundIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
            )}
            <span className="truncate">{describe(r)}</span>
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {r.type === "refund" ? "跟著支出一起封存" : `${r.payerIds.map(name).join("、")} 付`}
          </span>
        </span>
      </>
    );
  }

  return (
    <>
      <div className="space-y-6 mt-6">
        {sections.map((s) => {
          const ids = s.records.map((r) => r.id);
          const onCount = ids.filter((i) => selected.has(i)).length;
          const allState =
            onCount === ids.length ? true : onCount === 0 ? false : ("indeterminate" as const);
          return (
            <section key={s.key} className="px-4">
              <div className="mb-2 flex items-center justify-between gap-3">
                <p className="sect num">{s.label}</p>
                <label className="inline-flex min-h-7 cursor-pointer items-center gap-2 px-1 text-xs font-medium text-muted-foreground">
                  <Checkbox
                    checked={allState}
                    onCheckedChange={() => toggle(ids, allState !== true)}
                    aria-label={`${s.label} 全選`}
                  />
                  全選
                </label>
              </div>
              <Panel as="ul">
                {withRefundsUnderParents(s.records).map(({ r, nested }) => (
                  <li key={r.id}>
                    <label
                      className={cn(
                        "flex items-center gap-3 pr-4",
                        !nested && "cursor-pointer",
                        nested ? "py-2.5 pl-11" : "py-3 pl-4",
                      )}
                    >
                      <Checkbox
                        checked={selected.has(r.id)}
                        onCheckedChange={(v) => toggle([r.id], v === true)}
                        aria-label={describe(r)}
                        // A refund goes with its expense: its box only echoes the expense's.
                        disabled={nested}
                      />
                      {body(r)}
                      <span className="shrink-0 text-right">
                        <span className="block text-sm font-semibold num">
                          {formatMoney(r.amount, r.currency)}
                        </span>
                        {!s.byDay && (
                          <span className="block text-xs num text-muted-foreground">
                            {Number(r.spentAt.slice(8, 10))} 日
                          </span>
                        )}
                      </span>
                    </label>
                  </li>
                ))}
              </Panel>
            </section>
          );
        })}
      </div>

      <div className="sticky bottom-0 z-10 mt-auto border-t border-border bg-background px-4 pt-3 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-lg">
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm font-medium num">
              已選 {selected.size} / {records.length} 筆
            </span>
            {problem === null ? (
              <span className="text-xs font-medium text-primary">每人都是 0</span>
            ) : problem === "not_balanced" ? (
              <span className="text-xs font-medium text-destructive">還有 {offCount} 人不是 0</span>
            ) : null}
          </div>
          <ul
            className="flex flex-wrap gap-x-3.5 gap-y-1.5"
            aria-label="勾選的紀錄合起來每人的金額"
          >
            {people.map((userId) => {
              const amount = nets.get(userId) ?? 0;
              const zero = isBalanced(new Map([[userId, amount]]));
              return (
                <li key={userId} className="flex items-center gap-1.5 text-xs">
                  {avatar(userId, "xs")}
                  <span>{name(userId)}</span>
                  {zero ? (
                    <span className="num text-muted-foreground">0</span>
                  ) : (
                    <span
                      className={cn(
                        "font-semibold num",
                        amount < 0 ? "text-rose-500" : "text-emerald-500",
                      )}
                    >
                      {amount < 0 ? "應付" : "應收"}{" "}
                      {formatMoney(Math.abs(amount), data.settlementCurrency)}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          <Button
            className="w-full rounded-lg"
            disabled={problem !== null}
            onClick={() => setOpen(true)}
          >
            封存 {selected.size} 筆
          </Button>
        </div>
      </div>

      <ArchiveDialog
        open={open}
        onOpenChange={setOpen}
        groupId={groupId}
        candidates={data}
        selected={selected}
        onDone={onDone}
      />
    </>
  );
}
