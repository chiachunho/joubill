"use client";

import { HomeScreenSection } from "@/components/pwa/HomeScreenSection";
import { NotificationsEntry } from "@/components/pwa/NotificationsPage";
import { usePwaEnv } from "@/lib/use-pwa-env";

/**
 * The Web App's sections of 個人設定 (`Platform.DeviceSettings`): the single 通知 entry and 主畫面捷徑. The Mini App has
 * none: Telegram's webview can neither be added to a home screen nor receive push.
 */
export function DeviceSettings() {
  const env = usePwaEnv();
  if (!env) return null;
  return (
    <>
      <NotificationsEntry basePath="/app" />
      <HomeScreenSection env={env} />
    </>
  );
}
