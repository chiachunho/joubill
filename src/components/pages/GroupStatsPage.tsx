"use client";

import { skipToken } from "@reduxjs/toolkit/query";
import type { EChartsOption } from "echarts";
import { use, useMemo, useState } from "react";

import {
  DateRangeSelect,
  RANGE_LABELS,
  type StatsRangeValue,
} from "@/components/mini/DateRangeSelect";
import { EChart } from "@/components/mini/EChart";
import { LedgerSelect } from "@/components/mini/LedgerSelect";
import { LoadError } from "@/components/mini/LoadError";
import { MemberSelect } from "@/components/mini/MemberSelect";
import { PageHeader } from "@/components/mini/PageHeader";
import { Panel, Section } from "@/components/mini/Panel";
import { StatsSkeleton } from "@/components/mini/skeletons";
import type { Platform } from "@/components/pages/platform";
import { describeError } from "@/lib/api-error";
import { dayToLocalDate } from "@/lib/day";
import { labelUser } from "@/lib/label";
import { formatMoney } from "@/lib/money";
import {
  monthAxisLabels,
  monthTooltipLabel,
  netSignPieces,
  netTrendMinInterval,
} from "@/lib/stats-chart";
import { customRangeToQuery } from "@/lib/stats-core";
import {
  useGetArchivesQuery,
  useGetAvatarsQuery,
  useGetMembersQuery,
  useGetMeQuery,
  useGetSettingsQuery,
  useGetStatsQuery,
} from "@/store/api";

// Tailwind's emerald-500 / rose-500 — the two design-system-sanctioned
// financial-polarity colors (see docs/design-system.md). ECharts can't
// consume Tailwind classes, so these mirror them as literal hex.

const FONT_FAMILY =
  'system-ui, -apple-system, "Segoe UI", "PingFang TC", "PingFang SC", "Microsoft JhengHei", "Noto Sans CJK TC", sans-serif';

function cssVar(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (!v) return fallback;
  const probe = document.createElement("span");
  probe.style.color = `hsl(${v})`;
  document.body.appendChild(probe);
  const rgb = getComputedStyle(probe).color;
  document.body.removeChild(probe);
  return rgb || fallback;
}

export function GroupStatsPage({
  params,
  platform,
}: {
  params: Promise<{ id: string }>;
  platform: Platform;
}) {
  const { id } = use(params);
  const backHref = `${platform.basePath}/groups/${id}`;
  platform.useBack(backHref);

  const { data: me } = useGetMeQuery();
  const selfUserId = me?.userId;
  const { data: membersData } = useGetMembersQuery(id);
  const { data: avatars } = useGetAvatarsQuery(id);

  const [selectedUserId, setSelectedUserId] = useState<number | undefined>(undefined);
  const [range, setRange] = useState<StatsRangeValue>({ key: "6m" });
  // 封存的帳 (issue #210): null reads the current ledger. An archive is a finished period, so
  // picking one starts at 全部 (still changeable); going back starts the default range again.
  const [archiveId, setArchiveId] = useState<number | null>(null);
  const { data: archivesData } = useGetArchivesQuery(id);
  const { data: settings } = useGetSettingsQuery(id);
  const archives = archivesData?.archives ?? [];
  function pickLedger(next: number | null) {
    setArchiveId(next);
    setRange({ key: next === null ? "6m" : "all" });
  }

  // A custom range with no dates picked yet is not a request to make.
  const statsArg = useMemo(() => {
    if (range.key === "custom" && (!range.from || !range.to)) return skipToken;
    const bounds = range.key === "custom" ? customRangeToQuery(range) : null;
    return {
      groupId: id,
      userId: selectedUserId,
      range: range.key,
      from: bounds?.from ?? undefined,
      to: bounds?.to ?? undefined,
      archive: archiveId ?? undefined,
    };
  }, [id, selectedUserId, range, archiveId]);

  const { data: stats, error } = useGetStatsQuery(statsArg);

  const viewedUserId = selectedUserId ?? stats?.selectedUserId;
  const viewedMember = membersData?.members.find((m) => m.id === viewedUserId);
  // `viewedMember` comes from /members (shaped `{id, ...}`), but labelUser's
  // "you" check compares `userId` — map the id field across or "你" never matches.
  const viewedLabel = viewedMember
    ? labelUser(
        {
          userId: viewedMember.id,
          displayName: viewedMember.displayName,
          firstName: viewedMember.firstName,
          lastName: viewedMember.lastName,
          username: viewedMember.username,
        },
        selfUserId,
      )
    : undefined;
  const rangeLabel = RANGE_LABELS[range.key] ?? range.key;

  const netTrendOption = useMemo<EChartsOption | null>(() => {
    if (!stats || stats.netTrend.length === 0) return null;
    const fg = cssVar("--foreground", "#111");
    const muted = cssVar("--muted-foreground", "#999");
    const border = cssVar("--border", "#e5e5e5");
    const bg = cssVar("--popover", "#fff");
    const data = stats.netTrend.map((p) => [dayToLocalDate(p.date).getTime(), p.net]);
    return {
      textStyle: { fontFamily: FONT_FAMILY },
      grid: { top: 16, right: 12, bottom: 26, left: 48 },
      xAxis: {
        type: "time",
        minInterval: netTrendMinInterval(data[0][0], data[data.length - 1][0]),
        axisLine: { lineStyle: { color: border } },
        axisTick: { show: false },
        // A bare day-of-month ("17") between month labels reads as a count, not a date.
        axisLabel: {
          color: muted,
          fontSize: 11,
          hideOverlap: true,
          formatter: { year: "{yyyy}", month: "{M}月", day: "{M}/{d}" },
        },
      },
      yAxis: {
        type: "value",
        splitLine: { lineStyle: { color: border, type: "dashed" } },
        axisLabel: { color: muted, fontSize: 11 },
      },
      visualMap: {
        show: false,
        dimension: 1,
        pieces: netSignPieces(data.map(([, net]) => net)),
      },
      tooltip: {
        trigger: "axis",
        backgroundColor: bg,
        borderColor: border,
        textStyle: { color: fg, fontSize: 12 },
        formatter: (params) => {
          const p = Array.isArray(params) ? params[0] : params;
          const [ts, value] = p.value as [number, number];
          const d = new Date(ts);
          return `${d.getMonth() + 1}/${d.getDate()}<br/>${formatMoney(value, stats.currency, { signed: true })}`;
        },
      },
      series: [
        {
          type: "line",
          data,
          // The balance holds until the next record changes it: a slope between two
          // points would show a gradual change that never happened.
          step: "end",
          symbol: "circle",
          symbolSize: 6,
          lineStyle: { width: 2 },
          areaStyle: { opacity: 0.16 },
          markLine: {
            silent: true,
            symbol: "none",
            lineStyle: { type: "dashed", color: border, width: 1 },
            label: { show: false },
            data: [{ yAxis: 0 }],
          },
        },
      ],
    };
  }, [stats]);

  const monthlyOption = useMemo<EChartsOption | null>(() => {
    if (!stats) return null;
    const primary = cssVar("--primary", "#1a73e8");
    const muted = cssVar("--muted-foreground", "#999");
    const border = cssVar("--border", "#e5e5e5");
    const fg = cssVar("--foreground", "#111");
    const bg = cssVar("--popover", "#fff");
    const dense = stats.monthly.length > 8;
    return {
      textStyle: { fontFamily: FONT_FAMILY },
      grid: { top: 20, right: 10, bottom: dense ? 44 : 30, left: 48 },
      xAxis: {
        type: "category",
        data: monthAxisLabels(stats.monthly.map((d) => d.month)),
        axisLine: { lineStyle: { color: border } },
        axisTick: { show: false },
        axisLabel: { color: muted, fontSize: 11, rotate: dense ? 45 : 0 },
      },
      yAxis: {
        type: "value",
        splitLine: { lineStyle: { color: border, type: "dashed" } },
        axisLabel: { color: muted, fontSize: 11 },
      },
      tooltip: {
        trigger: "axis",
        backgroundColor: bg,
        borderColor: border,
        textStyle: { color: fg, fontSize: 12 },
        formatter: (params) => {
          const arr = Array.isArray(params) ? params : [params];
          const month = stats.monthly[arr[0]?.dataIndex ?? -1]?.month;
          const name = month ? monthTooltipLabel(month) : "";
          const lines = arr.map(
            (p) => `${p.marker} ${p.seriesName}: ${formatMoney(Number(p.value), stats.currency)}`,
          );
          return [name, ...lines].join("<br/>");
        },
      },
      series: [
        {
          name: "群組總支出",
          type: "bar",
          data: stats.monthly.map((d) => d.groupTotal),
          itemStyle: { color: `${muted}`, opacity: 0.35, borderRadius: [4, 4, 0, 0] },
          barWidth: "60%",
        },
        {
          name: viewedLabel ? `${viewedLabel}的分攤` : "分攤",
          type: "line",
          data: stats.monthly.map((d) => d.memberShare),
          itemStyle: { color: primary },
          lineStyle: { width: 2, color: primary },
          symbol: "circle",
          symbolSize: 6,
        },
      ],
    };
  }, [stats, viewedLabel]);

  const payerOption = useMemo<EChartsOption | null>(() => {
    if (!stats || stats.byPayer.length === 0) return null;
    const primary = cssVar("--primary", "#1a73e8");
    const muted = cssVar("--muted-foreground", "#999");
    const fg = cssVar("--foreground", "#111");
    const border = cssVar("--border", "#e5e5e5");
    const bg = cssVar("--popover", "#fff");
    const reversed = [...stats.byPayer].reverse();
    return {
      textStyle: { fontFamily: FONT_FAMILY },
      grid: { top: 8, right: 88, bottom: 16, left: 96 },
      xAxis: {
        type: "value",
        splitLine: { show: false },
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { show: false },
      },
      yAxis: {
        type: "category",
        data: reversed.map((p) => labelUser(p, selfUserId)),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: fg, fontSize: 12 },
      },
      tooltip: {
        trigger: "axis",
        backgroundColor: bg,
        borderColor: border,
        textStyle: { color: fg, fontSize: 12 },
        formatter: (params) => {
          const p = Array.isArray(params) ? params[0] : params;
          return `${p.name}: ${formatMoney(Number(p.value), stats.currency)}`;
        },
      },
      series: [
        {
          type: "bar",
          data: reversed.map((p) => ({
            value: p.total,
            itemStyle: {
              color: p.userId === viewedUserId ? primary : `${muted}`,
              opacity: p.userId === viewedUserId ? 1 : 0.4,
            },
          })),
          barWidth: "60%",
          label: {
            show: true,
            position: "right",
            color: fg,
            fontSize: 11,
            formatter: (p) => formatMoney(Number(p.value), stats.currency),
          },
        },
      ],
    };
  }, [stats, selfUserId, viewedUserId]);

  if (error) {
    return <LoadError detail={describeError(error)} />;
  }

  if (!stats) return <StatsSkeleton />;

  const grandTotal = stats.byPayer.reduce((s, p) => s + p.total, 0);
  const latestNet = stats.netTrend.at(-1)?.net ?? 0;

  return (
    <div className="space-y-6 py-4">
      <PageHeader
        back={<platform.BackLink href={backHref} />}
        title="統計"
        description={stats.currency}
      />

      {/* View-as + range controls, under the ledger once the group has archived something */}
      <section className="space-y-4 px-4">
        {archives.length > 0 && (
          <div>
            <p className="mb-2.5 sect">帳本</p>
            <LedgerSelect
              value={archiveId}
              onChange={pickLedger}
              archives={archives}
              currentCount={archivesData?.currentRecordCount ?? 0}
              groupCurrency={settings?.settlementCurrency ?? archives[0].settlementCurrency}
            />
          </div>
        )}
        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <p className="mb-2.5 sect">查看視角</p>
            <MemberSelect
              value={String(viewedUserId ?? "")}
              onValueChange={(v) => setSelectedUserId(Number(v))}
              members={membersData?.members ?? []}
              photos={avatars?.userPhotos}
            />
          </div>
          <div>
            <p className="mb-2.5 sect">區間</p>
            <DateRangeSelect value={range} onChange={setRange} />
          </div>
        </div>
      </section>

      {/* Net trend — the primary chart */}
      <Section title="淨額歷史趨勢">
        <Panel divided={false} className="px-4 py-4">
          {stats.netTrend.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">尚無資料</p>
          ) : (
            <>
              <p
                className={`text-2xl font-bold num ${latestNet >= 0 ? "text-emerald-500" : "text-rose-500"}`}
              >
                {formatMoney(latestNet, stats.currency, { signed: true })}
              </p>
              {netTrendOption && <EChart option={netTrendOption} height={200} />}
            </>
          )}
        </Panel>
      </Section>

      {/* Monthly spend, with the viewed member's share overlaid */}
      <section className="px-4">
        <div className="mb-2.5 flex items-center gap-1.5">
          <p className="sect">近期支出</p>
          <span className="text-2xs text-muted-foreground/80">· {rangeLabel}</span>
        </div>
        <Panel divided={false} className="px-4 py-4">
          {stats.monthly.every((m) => m.groupTotal === 0) ? (
            <p className="py-4 text-center text-sm text-muted-foreground">這段期間沒有支出</p>
          ) : (
            <>
              <div className="mb-3 flex gap-3.5">
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="size-1.5 rounded-full bg-muted-foreground/50" />
                  群組總支出
                </span>
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="size-1.5 rounded-full bg-primary" />
                  {viewedLabel ? `${viewedLabel}的分攤` : "分攤"}
                </span>
              </div>
              {monthlyOption && <EChart option={monthlyOption} height={220} />}
            </>
          )}
        </Panel>
      </section>

      {/* By payer — kept as a secondary block, now scoped to the same range */}
      <section className="px-4">
        <div className="mb-2.5 flex items-center gap-1.5 opacity-80">
          <p className="sect">誰付得最多</p>
          <span className="text-2xs text-muted-foreground/80">· {rangeLabel}</span>
        </div>
        <Panel divided={false} muted className="px-4 py-4">
          {stats.byPayer.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">這段期間沒有支出</p>
          ) : (
            <>
              <p className="mb-3 text-xs text-muted-foreground">
                {rangeLabel}合計{" "}
                <span className="font-semibold num text-foreground">
                  {formatMoney(grandTotal, stats.currency)}
                </span>
              </p>
              {payerOption && (
                <EChart option={payerOption} height={Math.max(40 * stats.byPayer.length, 80)} />
              )}
            </>
          )}
        </Panel>
      </section>
    </div>
  );
}
