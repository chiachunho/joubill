import { after, NextResponse } from "next/server";

import { getBotApi } from "@/bot/api";
import { announceArchive } from "@/lib/archive-notice";
import { formatArchivedNotice } from "@/lib/archive-notice-text";
import { countCurrentRecords, createArchive, getArchive, listArchives } from "@/lib/archives";
import { assertGroupMember, getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import { labelUser } from "@/lib/label";
import { requireId } from "@/lib/route-params";
import { createArchiveSchema } from "@/lib/zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** 封存的帳 (issue #210): the group's archives, the most recent period first, and how many records are still in the current ledger. */
export const GET = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const groupId = requireId((await params).id, "group id");
  await assertGroupMember(auth.user.id, groupId);
  const [archives, currentRecordCount] = await Promise.all([
    listArchives(groupId),
    countCurrentRecords(groupId),
  ]);
  return NextResponse.json({ archives, currentRecordCount });
});

/**
 * Archives the picked records. 409 when they don't net to zero for everyone, split a refund
 * from its expense, or changed since the page loaded them.
 */
export const POST = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const groupId = requireId((await params).id, "group id");
  await assertGroupMember(auth.user.id, groupId);

  const parsed = createArchiveSchema.safeParse(await req.json());
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.message }, { status: 400 });
  }
  const result = await createArchive(groupId, parsed.data, {
    userId: auth.user.id,
    source: "app",
  });
  const actorName = labelUser({
    displayName: auth.user.displayName,
    firstName: auth.user.firstName,
    lastName: auth.user.lastName,
    username: auth.user.username,
  });
  // The chat hears about it after the response, and a failure there never fails the archive.
  after(async () => {
    const archive = await getArchive(groupId, result.id).catch(() => null);
    if (!archive) return;
    await announceArchive(
      getBotApi(),
      groupId,
      result.id,
      formatArchivedNotice({
        actor: { name: actorName, telegramId: auth.user.telegramId ?? null },
        name: archive.name,
        count: result.recordIds.length,
        fromDay: archive.fromDay,
        toDay: archive.toDay,
      }),
      result.recordIds,
      "openApp",
    );
  });
  return NextResponse.json(result, { status: 201 });
});
