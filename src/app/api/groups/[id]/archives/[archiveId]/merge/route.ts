import { after, NextResponse } from "next/server";

import { getBotApi } from "@/bot/api";
import { announceArchive } from "@/lib/archive-notice";
import { formatArchivesMergedNotice } from "@/lib/archive-notice-text";
import { getArchive, mergeArchives } from "@/lib/archives";
import { assertGroupMember, getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import { labelUser } from "@/lib/label";
import { requireId } from "@/lib/route-params";
import { mergeArchiveSchema } from "@/lib/zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string; archiveId: string }> };

/**
 * Folds `fromArchiveId` into this archive (合併封存). Irreversible; 400 when the two were
 * archived in different settlement currencies.
 */
export const POST = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const p = await params;
  const groupId = requireId(p.id, "group id");
  const archiveId = requireId(p.archiveId, "archive id");
  await assertGroupMember(auth.user.id, groupId);

  const parsed = mergeArchiveSchema.safeParse(await req.json());
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.message }, { status: 400 });
  }
  const merged = await mergeArchives(groupId, archiveId, parsed.data.fromArchiveId, {
    userId: auth.user.id,
    source: "app",
  });
  const archive = await getArchive(groupId, archiveId);
  const actorName = labelUser({
    displayName: auth.user.displayName,
    firstName: auth.user.firstName,
    lastName: auth.user.lastName,
    username: auth.user.username,
  });
  after(() =>
    announceArchive(
      getBotApi(),
      groupId,
      archiveId,
      formatArchivesMergedNotice({
        actor: { name: actorName, telegramId: auth.user.telegramId ?? null },
        fromName: merged.fromName,
        intoName: merged.name,
        count: archive.recordCount,
        fromDay: archive.fromDay,
        toDay: archive.toDay,
      }),
      merged.recordIds,
      null,
    ),
  );
  return NextResponse.json(archive);
});
