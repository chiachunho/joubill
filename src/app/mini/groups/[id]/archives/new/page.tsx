"use client";

import { ArchiveSelectPage } from "@/components/pages/ArchiveSelectPage";
import { miniPlatform } from "@/components/pages/platform.mini";

export default function ArchiveSelectRoute({ params }: { params: Promise<{ id: string }> }) {
  return <ArchiveSelectPage params={params} platform={miniPlatform} />;
}
