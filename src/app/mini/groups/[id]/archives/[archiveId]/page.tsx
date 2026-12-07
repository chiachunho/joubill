"use client";

import { ArchiveDetailPage } from "@/components/pages/ArchiveDetailPage";
import { miniPlatform } from "@/components/pages/platform.mini";

export default function ArchiveDetailRoute({
  params,
}: {
  params: Promise<{ id: string; archiveId: string }>;
}) {
  return <ArchiveDetailPage params={params} platform={miniPlatform} />;
}
