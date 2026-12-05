"use client";

import { Bell, ChevronRight } from "lucide-react";
import Link from "next/link";

import { IconTile } from "@/components/mini/IconTile";
import { LoadError } from "@/components/mini/LoadError";
import { PageHeader } from "@/components/mini/PageHeader";
import { Panel, Section } from "@/components/mini/Panel";
import { SettingsSubpageSkeleton } from "@/components/mini/skeletons";
import type { Platform } from "@/components/pages/platform";
import { useLoginRedirect } from "@/components/pages/use-login-redirect";
import {
  GroupNotificationsSection,
  NotificationDefaultSection,
  NotificationTypesSection,
} from "@/components/pwa/NotificationPreferences";
import { NotificationSection } from "@/components/pwa/NotificationSection";
import { describeError } from "@/lib/api-error";
import type { PwaEnv } from "@/lib/pwa";
import { usePushDevice } from "@/lib/use-push-device";
import { usePwaEnv } from "@/lib/use-pwa-env";
import { useGetPushSubscriptionsQuery } from "@/store/api";

/**
 * 個人設定 → 通知 (issue #67): the one place for push. Web App only (`/app/settings/notifications`).
 * The device switch comes first; 通知類型, 預設設定 and 各群組 belong to the account but show only
 * while this device receives push: a device that is off has nothing to configure here.
 */
export function NotificationsPage({ platform }: { platform: Platform }) {
  const back = `${platform.basePath}/settings`;
  platform.useBack(back);

  const env = usePwaEnv();
  const { data: push, error } = useGetPushSubscriptionsQuery();
  const redirectToLogin = useLoginRedirect(error, platform.loginPath);

  if (error && !redirectToLogin) return <LoadError detail={describeError(error)} />;
  if (!push || !env) return <SettingsSubpageSkeleton />;

  return (
    <div className="space-y-6 py-4">
      <PageHeader back={<platform.BackLink href={back} />} title="通知" />
      {push.configured ? (
        <DevicePreferences env={env} />
      ) : (
        <Section title="這台裝置">
          <div className="rounded-2xl bg-secondary/50 px-4 py-3 text-sm text-muted-foreground">
            這個站台沒有開放推播通知。
          </div>
        </Section>
      )}
    </div>
  );
}

/** Owns this browser's push state, so turning the switch on or off shows or hides what follows. */
function DevicePreferences({ env }: { env: PwaEnv }) {
  const device = usePushDevice(env);
  return (
    <>
      <NotificationSection device={device} />
      {device.endpoint !== null && (
        <>
          <NotificationTypesSection />
          <NotificationDefaultSection />
          <GroupNotificationsSection />
        </>
      )}
    </>
  );
}

/** 個人設定's single way in: the page holds everything, so the row shows nothing of its own. */
export function NotificationsEntry({ basePath }: { basePath: string }) {
  const { data: push } = useGetPushSubscriptionsQuery();
  if (!push?.configured) return null;
  return (
    <Section title="通知">
      <Panel divided={false}>
        <Link
          href={`${basePath}/settings/notifications`}
          className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-accent/30 active:bg-accent/50"
        >
          <IconTile icon={Bell} />
          <span className="flex-1 text-sm">通知</span>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground/40" />
        </Link>
      </Panel>
    </Section>
  );
}
