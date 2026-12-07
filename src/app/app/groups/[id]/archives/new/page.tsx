"use client";

import { ArchiveSelectPage } from "@/components/pages/ArchiveSelectPage";
import { webPlatform } from "@/components/pages/platform.web";

export default function AppArchiveSelectRoute({ params }: { params: Promise<{ id: string }> }) {
  return <ArchiveSelectPage params={params} platform={webPlatform} />;
}
