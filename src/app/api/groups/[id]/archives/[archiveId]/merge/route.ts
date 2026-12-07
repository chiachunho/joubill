import { NextResponse } from "next/server";

import { getArchive, mergeArchives } from "@/lib/archives";
import { assertGroupMember, getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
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
  await mergeArchives(groupId, archiveId, parsed.data.fromArchiveId, {
    userId: auth.user.id,
    source: "app",
  });
  return NextResponse.json(await getArchive(groupId, archiveId));
});
