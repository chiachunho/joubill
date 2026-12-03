"use client";

import { PageHeader } from "@/components/mini/PageHeader";
import { miniPlatform } from "@/components/pages/platform.mini";

/**
 * Push is Web App only (Telegram's webview can't receive it and the chat already says what
 * changed), so nothing links here; this answers a hand-typed or old link instead of a 404.
 */
export default function MiniNotificationsPage() {
  const back = `${miniPlatform.basePath}/settings`;
  miniPlatform.useBack(back);
  return (
    <div className="space-y-6 py-4">
      <PageHeader back={<miniPlatform.BackLink href={back} />} title="通知" />
      <p className="px-4 text-sm text-muted-foreground">
        Mini App 不支援推播通知，群組的聊天室本身就會提醒你。要收推播，請用瀏覽器開啟網頁版。
      </p>
    </div>
  );
}
