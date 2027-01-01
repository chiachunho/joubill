import { NextResponse } from "next/server";

import { assertGroupMember, getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import { restoreRecord } from "@/lib/records";
import { requireId } from "@/lib/route-params";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string; recordId: string }> };

/** Brings a deleted record back under its old id, an expense together with its refunds. */
export const POST = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const { id, recordId } = await params;
  const groupId = requireId(id, "group id");
  const rid = requireId(recordId, "record id");
  await assertGroupMember(auth.user.id, groupId);

  const { type, refundIds } = await restoreRecord(groupId, rid, {
    actor: { userId: auth.user.id, source: "app" },
  });
  return NextResponse.json({ type, refundIds });
});
