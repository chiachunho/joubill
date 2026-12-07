"use client";

import { ArchiveDetailPage } from "@/components/pages/ArchiveDetailPage";
import { webPlatform } from "@/components/pages/platform.web";

export default function AppArchiveDetailRoute({
  params,
}: {
  params: Promise<{ id: string; archiveId: string }>;
}) {
  return <ArchiveDetailPage params={params} platform={webPlatform} />;
}
