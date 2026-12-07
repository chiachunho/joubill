"use client";

import { ArchiveListPage } from "@/components/pages/ArchiveListPage";
import { miniPlatform } from "@/components/pages/platform.mini";

export default function ArchiveListRoute({ params }: { params: Promise<{ id: string }> }) {
  return <ArchiveListPage params={params} platform={miniPlatform} />;
}
