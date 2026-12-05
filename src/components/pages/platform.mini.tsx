"use client";

import { ChevronLeft, UserCircle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useState } from "react";

import type { Platform } from "@/components/pages/platform";
import { appUrl } from "@/lib/help-url";
import { tmaRawFetch } from "@/lib/tma-fetch";
import { useTelegramBackButton } from "@/lib/use-tg-back-button";

function useTelegramSelfPhoto(): string | null {
  const [photo, setPhoto] = useState<string | null>(null);
  useEffect(() => {
    void import("@twa-dev/sdk").then(({ default: WebApp }) => {
      setPhoto(WebApp.initDataUnsafe.user?.photo_url ?? null);
    });
  }, []);
  return photo;
}

function MiniHeaderLeading() {
  // Telegram's back button stays hidden on the group page, so this is the way back to the
  // group list (and from there to 建立群組, 輸入邀請碼 and 個人設定).
  return (
    <Link
      href="/mini"
      className="absolute left-4 inline-flex items-center gap-0.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
    >
      <ChevronLeft className="size-4" />
      我的群組
    </Link>
  );
}

function useMiniBack(href: string): void {
  const router = useRouter();
  const back = useCallback(() => router.push(href), [router, href]);
  useTelegramBackButton(back);
}

// Telegram's own back button takes the place of a visible link.
function MiniBackLink(): null {
  return null;
}

function MiniHomeHeader() {
  return (
    <>
      <div className="relative mb-6 flex items-center justify-center px-4">
        <p className="text-sm font-semibold text-foreground">揪帳</p>
        <Link
          href="/mini/settings"
          className="absolute right-4 rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          <UserCircle className="size-4" />
        </Link>
      </div>
      <p className="mb-3 px-4 sect">我的群組</p>
    </>
  );
}

// Opens outside the Mini App's own webview: a plain <a> would replace the Mini App and
// lose its back button.
function openInBrowser(path: string): void {
  const url = appUrl(path);
  import("@twa-dev/sdk")
    .then(({ default: WebApp }) => WebApp.openLink(url))
    .catch(() => window.open(url, "_blank", "noopener"));
}

function MiniHelpAction({
  path,
  className,
  children,
}: {
  path: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <button onClick={() => openInBrowser(path)} className={className}>
      {children}
    </button>
  );
}

// Telegram's webview can't be added to a home screen and has no push, so the Mini App has no
// device settings, no card asking for either, and nothing to mute.
function MiniDeviceSettings(): null {
  return null;
}

// Telegram supplies the identity, so there is nothing to sign out of.
function MiniAccountSection(): null {
  return null;
}

export const miniPlatform: Platform = {
  basePath: "/mini",
  rawRequest: tmaRawFetch,
  useSelfPhoto: useTelegramSelfPhoto,
  HeaderLeading: MiniHeaderLeading,
  useBack: useMiniBack,
  BackLink: MiniBackLink,
  HomeHeader: MiniHomeHeader,
  // Telegram authenticates the Mini App from initData, so there is no login page to send anyone to.
  loginPath: null,
  HelpAction: MiniHelpAction,
  canDownloadExport: false,
  deepLinks: true,
  inviteHint: ({ telegramLink }) =>
    telegramLink
      ? "在 Telegram 裡請傳 Telegram 連結，對方點開會直接進 Mini App；網頁連結在 Telegram 點開會跳到外部瀏覽器。"
      : "網頁連結在 Telegram 點開會跳到外部瀏覽器。也可以把邀請碼傳給對方，請他在 Mini App 的「輸入邀請碼」貼上。",
  linkIdentity: null,
  openInBrowser,
  DeviceSettings: MiniDeviceSettings,
  GroupPrompt: MiniDeviceSettings,
  GroupNotificationSetting: MiniDeviceSettings,
  AccountSection: MiniAccountSection,
};
