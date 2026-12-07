"use client";

import { ArchiveListPage } from "@/components/pages/ArchiveListPage";
import { webPlatform } from "@/components/pages/platform.web";

export default function AppArchiveListRoute({ params }: { params: Promise<{ id: string }> }) {
  return <ArchiveListPage params={params} platform={webPlatform} />;
}
