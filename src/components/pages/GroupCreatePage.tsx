"use client";

import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";

import { InfoPopover } from "@/components/mini/InfoPopover";
import { MemberNamesField } from "@/components/mini/MemberNamesField";
import { PageHeader } from "@/components/mini/PageHeader";
import { SettlementModeTiles } from "@/components/mini/SettlementModeTiles";
import { TimeZoneSelect } from "@/components/mini/TimeZoneSelect";
import type { Platform } from "@/components/pages/platform";
import { useLoginRedirect } from "@/components/pages/use-login-redirect";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { apiErrorText } from "@/lib/api-error";
import { addMemberNames } from "@/lib/placeholder";
import { SETTLEMENT_CURRENCY_PURPOSE } from "@/lib/rate-draft";
import {
  DEFAULT_SETTLEMENT_MODE,
  SETTLEMENT_MODE_HELP,
  SETTLEMENT_MODE_HELP_PATH,
  type SettlementMode,
} from "@/lib/settlement-mode";
import {
  DEFAULT_TIME_ZONE,
  deviceTimeZone,
  TIMEZONE_HINT,
  timeZoneOrDefault,
} from "@/lib/timezone";
import { GROUP_TITLE_MAX, SUPPORTED_CURRENCIES } from "@/lib/zod";
import { useCreateGroupMutation } from "@/store/api";

/** The device zone never changes while the page is open, so there is nothing to subscribe to. */
function subscribeNever(): () => void {
  return () => {};
}

/** 建立群組: a group with no Telegram chat, the creator, and anyone they name here. */
export function GroupCreatePage({ platform }: { platform: Platform }) {
  const router = useRouter();
  platform.useBack(platform.basePath);
  const [title, setTitle] = useState("");
  const [names, setNames] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [currency, setCurrency] = useState("TWD");
  const [mode, setMode] = useState<SettlementMode>(DEFAULT_SETTLEMENT_MODE);
  // The device's zone is the likeliest right answer (a trip is usually created where it
  // happens), and it is also what keeps 群組頁 from asking about it the first time. Read as an
  // external store so the server render and the first client render agree, then it swaps in.
  const deviceZone = useSyncExternalStore(
    subscribeNever,
    () => timeZoneOrDefault(deviceTimeZone()),
    () => DEFAULT_TIME_ZONE,
  );
  const [pickedZone, setPickedZone] = useState<string | null>(null);
  const timezone = pickedZone ?? deviceZone;
  const [createGroup, { isLoading, error }] = useCreateGroupMutation();
  useLoginRedirect(error, platform.loginPath);

  const trimmed = title.trim();

  /** Moves the typed name(s) into the list; the whole list, or null when one can't be used. */
  function addDraft(): string[] | null {
    const result = addMemberNames(names, draft);
    if (!result.ok) {
      setNameError(result.error);
      return null;
    }
    setNames(result.names);
    setDraft("");
    setNameError(null);
    return result.names;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!trimmed || isLoading) return;
    // A name typed but not added yet counts too, so the last person isn't left out.
    const memberNames = addDraft();
    if (!memberNames) return;
    try {
      const { id } = await createGroup({
        title: trimmed,
        settlementCurrency: currency,
        timezone,
        settlementMode: mode,
        memberNames,
      }).unwrap();
      router.replace(`${platform.basePath}/groups/${id}`);
    } catch {
      // Shown below from the mutation's error.
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5 px-4 py-4">
      <PageHeader back={<platform.BackLink href={platform.basePath} />} title="建立群組" flush />

      <label className="space-y-2 block">
        <span className="sect">群組名稱</span>
        <Input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={GROUP_TITLE_MAX}
          placeholder="例如：東京旅行"
          autoFocus
        />
      </label>

      <div className="space-y-2">
        <div className="flex items-center gap-1.5">
          <span className="sect">成員</span>
          <InfoPopover
            label="成員的說明"
            helpPath="/help/members#新增沒有帳號的成員"
            HelpAction={platform.HelpAction}
          >
            <p>先填名字就能幫大家記帳，不需要對方有帳號。</p>
            <p>朋友之後用邀請連結加入時，可以選自己的名字，接手原本的紀錄。</p>
          </InfoPopover>
        </div>
        <MemberNamesField
          names={names}
          draft={draft}
          error={nameError}
          disabled={isLoading}
          onDraftChange={(text) => {
            setDraft(text);
            setNameError(null);
          }}
          onAdd={addDraft}
          onRemove={(name) => {
            setNames(names.filter((n) => n !== name));
            setNameError(null);
          }}
        />
      </div>

      <div className="space-y-2">
        <span className="sect">結算貨幣</span>
        <Select value={currency} onValueChange={setCurrency}>
          <SelectTrigger aria-label="結算貨幣">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SUPPORTED_CURRENCIES.map((c) => (
              <SelectItem key={c} value={c}>
                {c}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {SETTLEMENT_CURRENCY_PURPOSE}
        </p>
      </div>

      <div className="space-y-2">
        <div className="flex items-center gap-1.5">
          <span className="sect">結算方式</span>
          <InfoPopover
            label="結算方式的說明"
            helpPath={SETTLEMENT_MODE_HELP_PATH}
            HelpAction={platform.HelpAction}
          >
            {SETTLEMENT_MODE_HELP.map((p) => (
              <p key={p}>{p}</p>
            ))}
          </InfoPopover>
        </div>
        <SettlementModeTiles value={mode} onChange={setMode} currency={currency} />
      </div>

      <div className="space-y-2">
        <span className="sect">時區</span>
        <TimeZoneSelect value={timezone} onChange={setPickedZone} />
        <p className="text-xs leading-relaxed text-muted-foreground">
          預設為你的裝置時區，{TIMEZONE_HINT}
        </p>
      </div>

      {error && (
        <p className="text-sm text-destructive">{apiErrorText(error, "建立失敗，請再試一次")}</p>
      )}

      <Button type="submit" className="w-full" disabled={!trimmed || isLoading}>
        {isLoading ? "建立中…" : "建立群組"}
      </Button>
    </form>
  );
}
