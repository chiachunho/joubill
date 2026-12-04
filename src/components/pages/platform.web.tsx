"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { signIn } from "next-auth/react";
import { ChevronLeft, LogOut, UserCircle } from "lucide-react";

import { Panel } from "@/components/mini/Panel";
import type { Platform } from "@/components/pages/platform";
import { DeviceSettings } from "@/components/pwa/DeviceSettings";
import { GroupNotificationSetting } from "@/components/pwa/GroupNotificationSetting";
import { OnboardingPromptCard } from "@/components/pwa/OnboardingPromptCard";
import { WEB_LOGIN_PATH } from "@/lib/auth-redirect";
import type { LoginProvider } from "@/lib/identities";
import { rememberLinking } from "@/lib/linking-attempt";
import { useForgetPushDevice } from "@/lib/use-push-device";
import { webRawFetch } from "@/lib/web-fetch";

function useNoSelfPhoto(): string | null {
  return null;
}

function useNoBack(): void {}

function WebHeaderLeading() {
  return (
    <Link
      href="/app"
      className="absolute left-4 inline-flex items-center gap-0.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
    >
      <ChevronLeft className="size-4" />
      我的群組
    </Link>
  );
}

function WebBackLink({ href }: { href: string }) {
  return (
    <Link
      href={href}
      className="mb-1 inline-flex items-center gap-0.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
    >
      <ChevronLeft className="size-4" />
      返回
    </Link>
  );
}

function WebHomeHeader() {
  return (
    <div className="mb-3 flex items-center justify-between px-4">
      <p className="sect">我的群組</p>
      <Link
        href="/app/settings"
        className="rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
      >
        <UserCircle className="size-4" />
      </Link>
    </div>
  );
}

function WebHelpAction({
  path,
  className,
  children,
  newTab,
}: {
  path: string;
  className: string;
  children: ReactNode;
  newTab?: boolean;
}) {
  // A same-tab link would drop the unsaved form the `?` was opened from.
  if (newTab) {
    return (
      <a href={path} target="_blank" rel="noopener noreferrer" className={className}>
        {children}
      </a>
    );
  }
  return (
    <Link href={path} className={className}>
      {children}
    </Link>
  );
}

function WebAccountSection() {
  const [loggingOut, setLoggingOut] = useState(false);
  const forgetPushDevice = useForgetPushDevice();

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    // While the session still exists: this device stops showing the account's records.
    await forgetPushDevice();
    try {
      await fetch("/api/auth/logout", { method: "POST", credentials: "include" });
    } catch {
      // network error — redirect anyway; server session expires naturally
    }
    window.location.href = WEB_LOGIN_PATH;
  }

  return (
    <section className="px-4">
      <Panel divided={false}>
        <button
          onClick={handleLogout}
          disabled={loggingOut}
          className="flex w-full items-center gap-3 px-4 py-3 text-sm text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-50"
        >
          <LogOut className="size-4" />
          {loggingOut ? "登出中…" : "登出"}
        </button>
      </Panel>
    </section>
  );
}

function linkIdentity(provider: LoginProvider): void {
  // With a session, Auth.js links the new account to the signed-in user instead of creating
  // one. If it belongs to another account, the signIn callback sends the person to
  // /app/settings/merge to confirm merging the two (src/lib/auth/merge-ticket.ts). A link
  // that doesn't complete comes back to /app/settings?linkError=, which names the provider.
  rememberLinking(provider);
  void signIn(provider, { callbackUrl: "/app/settings" });
}

export const webPlatform: Platform = {
  basePath: "/app",
  rawRequest: webRawFetch,
  // The Web App has no Telegram SDK, so the bot's avatar is the only photo source.
  useSelfPhoto: useNoSelfPhoto,
  HeaderLeading: WebHeaderLeading,
  useBack: useNoBack,
  BackLink: WebBackLink,
  HomeHeader: WebHomeHeader,
  loginPath: WEB_LOGIN_PATH,
  HelpAction: WebHelpAction,
  canDownloadExport: true,
  deepLinks: false,
  inviteHint: () => "對方也可以在「我的群組」按「輸入邀請碼」，貼上邀請碼。",
  linkIdentity,
  openInBrowser: null,
  DeviceSettings,
  GroupPrompt: OnboardingPromptCard,
  GroupNotificationSetting,
  AccountSection: WebAccountSection,
};
