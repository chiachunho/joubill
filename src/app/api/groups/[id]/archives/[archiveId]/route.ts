import { after, NextResponse } from "next/server";
import { z } from "zod";

import { getBotApi } from "@/bot/api";
import { getArchive, newestArchivedIds, renameArchive } from "@/lib/archives";
import { assertGroupMember, getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import { CLAIM_NOTICE_LIMIT, refreshClaimedNotices } from "@/lib/claim-notices";
import { requireId } from "@/lib/route-params";
import { archiveNameSchema } from "@/lib/zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string; archiveId: string }> };

async function ids(params: Params["params"]) {
  const p = await params;
  return {
    groupId: requireId(p.id, "group id"),
    archiveId: requireId(p.archiveId, "archive id"),
  };
}

export const GET = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const { groupId, archiveId } = await ids(params);
  await assertGroupMember(auth.user.id, groupId);
  return NextResponse.json(await getArchive(groupId, archiveId));
});

const patchSchema = z.object({ name: archiveNameSchema });

/** Renames the archive; nothing else about it can change. */
export const PATCH = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const { groupId, archiveId } = await ids(params);
  await assertGroupMember(auth.user.id, groupId);

  const parsed = patchSchema.safeParse(await req.json());
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.message }, { status: 400 });
  }
  await renameArchive(groupId, archiveId, parsed.data.name, {
    userId: auth.user.id,
    source: "app",
  });
  // An archived card names its archive; the newest ones follow the new name.
  after(async () => {
    const recordIds = await newestArchivedIds(groupId, archiveId, CLAIM_NOTICE_LIMIT).catch(
      () => [],
    );
    await refreshClaimedNotices(getBotApi(), recordIds);
  });
  return NextResponse.json(await getArchive(groupId, archiveId));
});
