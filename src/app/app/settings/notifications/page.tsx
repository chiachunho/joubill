"use client";

import { webPlatform } from "@/components/pages/platform.web";
import { NotificationsPage } from "@/components/pwa/NotificationsPage";

export default function AppNotificationsPage() {
  return <NotificationsPage platform={webPlatform} />;
}
