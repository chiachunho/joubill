"use client";

import { Archive } from "lucide-react";
import { useRouter } from "next/navigation";
import { use, useMemo, useState } from "react";

import { ArchiveDialog } from "@/components/mini/ArchiveDialog";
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
import type { CandidatesResponse } from "@/lib/api-types";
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
import { useGetArchiveCandidatesQuery, useGetMembersQuery, useGetMeQuery } from "@/store/api";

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
  const { data: me } = useGetMeQuery();

  if (error) return <LoadError detail={describeError(error)} />;
  if (!data) return <ArchiveSelectSkeleton />;

  return (
    <div className="space-y-6 pt-4">
      <PageHeader
        back={<platform.BackLink href={backHref} />}
        title="封存紀錄"
        description="已先勾好最近一次結清以前的紀錄。勾選的合起來，每個人都要是 0 才能封存；期間取勾選紀錄的第一天到最後一天。"
      />
      {data.records.length === 0 ? (
        <EmptyState icon={Archive} title="目前的帳沒有紀錄">
          記帳之後，等大家結清再來封存。
        </EmptyState>
      ) : (
        // Keyed on the data so a refetch (someone archived meanwhile) starts the pick over.
        <Selection
          key={data.records.map((r) => r.id).join(",")}
          groupId={id}
          data={data}
          labels={memberLabels(members?.members ?? [])}
          selfUserId={me?.userId}
          onDone={(archiveId) =>
            router.replace(`${platform.basePath}/groups/${id}/archives/${archiveId}`)
          }
        />
      )}
    </div>
  );
}

function Selection({
  groupId,
  data,
  labels,
  selfUserId,
  onDone,
}: {
  groupId: string;
  data: CandidatesResponse;
  labels: Map<number, string>;
  selfUserId: number | undefined;
  onDone: (archiveId: number) => void;
}) {
  const records = data.records;
  const [selected, setSelected] = useState<Set<number>>(() => new Set(defaultSelection(records)));
  const [open, setOpen] = useState(false);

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

  const nets = selectionNets(records, selected);
  const problem = selectionProblem(records, selected);
  const off = [...nets]
    .filter(([, amount]) => !isBalanced(new Map([[0, amount]])))
    .sort((a, b) => a[1] - b[1]);

  const name = (userId: number) => (userId === selfUserId ? "你" : (labels.get(userId) ?? "?"));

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
    if (r.type === "refund") return `退稅：${parent?.description || r.description || "支出"}`;
    return r.description || "支出";
  }

  return (
    <>
      {sections.map((s) => {
        const ids = s.records.map((r) => r.id);
        const allOn = ids.every((i) => selected.has(i));
        return (
          <section key={s.key} className="px-4">
            <div className="mb-2.5 flex items-center justify-between gap-3">
              <p className="sect num">{s.label}</p>
              <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                <Checkbox
                  checked={allOn}
                  onCheckedChange={(v) => toggle(ids, v === true)}
                  aria-label={`${s.label} 全選`}
                />
                全選
              </label>
            </div>
            <Panel as="ul">
              {s.records.map((r) => (
                <li key={r.id}>
                  <label className="flex cursor-pointer items-center gap-3 px-4 py-3">
                    <Checkbox
                      checked={selected.has(r.id)}
                      onCheckedChange={(v) => toggle([r.id], v === true)}
                      aria-label={describe(r)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-sm">
                        {r.type === "refund" && (
                          <RefundIcon
                            className="size-3 shrink-0 text-muted-foreground"
                            aria-hidden
                          />
                        )}
                        <span className="truncate">{describe(r)}</span>
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {r.type === "refund"
                          ? "跟著支出一起封存"
                          : r.type === "settlement"
                            ? "還款"
                            : `${r.payerIds.map(name).join("、")} 付`}
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="block text-sm num">{formatMoney(r.amount, r.currency)}</span>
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

      <div className="sticky bottom-0 z-10 border-t border-border/40 bg-background px-4 py-3">
        <div className="space-y-2">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="num">
              已選 {selected.size} / {records.length} 筆
            </span>
            {problem === null ? (
              <span className="text-xs text-primary">每人都是 0</span>
            ) : problem === "not_balanced" ? (
              <span className="text-xs text-destructive">還有 {off.length} 人不是 0</span>
            ) : null}
          </div>
          {problem === "not_balanced" && (
            <p className="text-xs leading-relaxed num text-muted-foreground">
              {off
                .map(
                  ([userId, amount]) =>
                    `${name(userId)} ${amount < 0 ? "應付" : "應收"} ${formatMoney(Math.abs(amount), data.settlementCurrency)}`,
                )
                .join("　")}
            </p>
          )}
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
