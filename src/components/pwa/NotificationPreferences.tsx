"use client";

import { useState, type ReactNode } from "react";

import { TelegramGlyph } from "@/components/TelegramIcon";
import { Avatar } from "@/components/mini/Avatar";
import { ConfirmDialog } from "@/components/mini/ConfirmDialog";
import { IconTile } from "@/components/mini/IconTile";
import { Panel, Section } from "@/components/mini/Panel";
import { Pill } from "@/components/mini/Pill";
import { Switch } from "@/components/ui/switch";
import type { PushKind } from "@/lib/push-plan";
import {
  useGetGroupPhotosQuery,
  useGetMyGroupNotificationsQuery,
  useGetNotificationSettingsQuery,
  useUpdateAllGroupNotificationsMutation,
  useUpdateGroupNotificationsMutation,
  useUpdateNotificationSettingsMutation,
} from "@/store/api";

/**
 * The account-wide half of 個人設定 → 通知 (issue #67): 通知類型, 預設設定 and 各群組. They
 * belong to the person, not to a device, so they sit under the device switch and show while this
 * browser receives push (`NotificationsPage`).
 */

function SwitchRow({
  label,
  hint,
  checked,
  onCheckedChange,
  lead,
  disabled,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  lead?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className={`flex gap-3 px-4 py-3 ${hint ? "items-start" : "items-center"}`}>
      {lead}
      <div className="min-w-0 flex-1">
        <p className="text-sm">{label}</p>
        {hint && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{hint}</p>}
      </div>
      <Switch
        aria-label={label}
        className={hint ? "mt-0.5" : undefined}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
    </label>
  );
}

/** Each kind of change that can be pushed, in the order the settings page lists them. */
const TYPE_ROWS: { kind: PushKind; label: string; hint: string }[] = [
  { kind: "shared", label: "別人記了你要分的帳", hint: "新增支出、退稅" },
  { kind: "repayment", label: "你收到還款", hint: "別人記下還你錢" },
  { kind: "mineChanged", label: "你記的帳被別人改或刪", hint: "你記的支出或還款有變動" },
  { kind: "sharedChanged", label: "別人修改你有分的帳", hint: "金額、分攤、付款人有變，或被刪除" },
];

export function NotificationTypesSection() {
  const { data } = useGetNotificationSettingsQuery();
  const [update, { isError }] = useUpdateNotificationSettingsMutation();
  if (!data) return null;
  return (
    <Section title="通知類型">
      <Panel>
        {TYPE_ROWS.map(({ kind, label, hint }) => (
          <SwitchRow
            key={kind}
            label={label}
            hint={hint}
            checked={data.types[kind]}
            onCheckedChange={(next) => void update({ types: { [kind]: next } })}
          />
        ))}
      </Panel>
      {isError && <p className="mt-2 px-1 text-xs text-destructive">沒有存成功，請再試一次。</p>}
      <p className="mt-2 px-1 text-xs text-muted-foreground">套用到所有群組。</p>
    </Section>
  );
}

/**
 * 預設設定: whether a group with a Telegram chat pushes by default. It decides only for groups
 * the person has not chosen for yet (`isGroupMuted`), so changing it asks whether to also apply
 * it to the Telegram groups that already differ.
 */
export function NotificationDefaultSection() {
  const { data } = useGetNotificationSettingsQuery();
  const { data: groups, isError: groupsFailed } = useGetMyGroupNotificationsQuery();
  const [update, { isError }] = useUpdateNotificationSettingsMutation();
  const [asking, setAsking] = useState<boolean | null>(null);
  if (!data) return null;

  // The Telegram groups whose push differs from the new default: what 全部開啟 / 全部關閉 would change.
  const differing = (next: boolean) =>
    (groups?.groups ?? []).filter((g) => g.telegramLinked && g.muted === next).length;

  function change(next: boolean) {
    if (differing(next) > 0) setAsking(next);
    else void update({ telegramDefault: next });
  }
  const verb = asking ? "開啟" : "關閉";

  return (
    <Section title="預設設定">
      <Panel>
        <SwitchRow
          label="推播新綁定 Telegram 群組的紀錄"
          hint="Telegram 群組訊息本身就會提醒你。不想同一件事收到兩次，可以關掉。"
          checked={data.telegramDefault}
          onCheckedChange={change}
          // The question needs to know which groups would change.
          disabled={!groups && !groupsFailed}
          lead={<IconTile icon={TelegramGlyph} />}
        />
      </Panel>
      {isError && <p className="mt-2 px-1 text-xs text-destructive">沒有存成功，請再試一次。</p>}
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(open) => {
          if (!open) setAsking(null);
        }}
        title={`也${verb}現有群組的推播嗎？`}
        description={`還有 ${asking === null ? 0 : differing(asking)} 個已綁定的群組${asking ? "關著" : "開著"}推播。`}
        confirmLabel={`全部${verb}推播`}
        onConfirm={() => {
          if (asking === null) return;
          void update({ telegramDefault: asking, applyToExisting: true });
          setAsking(null);
        }}
        cancelLabel="只套用到之後的群組"
        onCancel={() => {
          if (asking === null) return;
          void update({ telegramDefault: asking, applyToExisting: false });
          setAsking(null);
        }}
      />
    </Section>
  );
}

/** 各群組: one switch per group the person is in, plus 全部關閉 / 全部開啟. */
export function GroupNotificationsSection() {
  const { data } = useGetMyGroupNotificationsQuery();
  const { data: photos } = useGetGroupPhotosQuery();
  const [updateOne, { isError }] = useUpdateGroupNotificationsMutation();
  const [updateAll] = useUpdateAllGroupNotificationsMutation();
  if (!data || data.groups.length === 0) return null;

  const allMuted = data.groups.every((g) => g.muted);
  return (
    <Section
      title="各群組"
      action={
        <button
          type="button"
          onClick={() => void updateAll({ muted: !allMuted })}
          className="rounded-lg px-1 py-0.5 text-xs text-primary hover:bg-accent/30 active:bg-accent/50"
        >
          {allMuted ? "全部開啟" : "全部關閉"}
        </button>
      }
    >
      <Panel>
        {data.groups.map((g) => (
          <label key={g.id} className="flex items-center gap-3 px-4 py-3">
            <Avatar src={photos?.photos[g.id]} name={g.title} userId={g.id} />
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <span className="truncate text-sm">{g.title}</span>
              {g.telegramLinked && (
                <Pill tone="primary">
                  <TelegramGlyph className="size-2.5" />
                  已綁定
                </Pill>
              )}
            </div>
            <Switch
              aria-label={`推播 ${g.title}`}
              checked={!g.muted}
              onCheckedChange={(on) => void updateOne({ groupId: g.id, muted: !on })}
            />
          </label>
        ))}
      </Panel>
      {isError && <p className="mt-2 px-1 text-xs text-destructive">沒有存成功，請再試一次。</p>}
      <p className="mt-2 px-1 text-xs text-muted-foreground">只影響你自己。</p>
    </Section>
  );
}
