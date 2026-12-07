import { NextResponse } from "next/server";

import { loadArchiveCandidates } from "@/lib/archives";
import { assertGroupMember, getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import { requireId } from "@/lib/route-params";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * Every record of the current ledger with each person's net on it in the settlement currency,
 * for the 封存紀錄 selection page, which sums the ticked ones itself (`archive-plan.ts`).
 */
export const GET = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const groupId = requireId((await params).id, "group id");
  await assertGroupMember(auth.user.id, groupId);
  return NextResponse.json(await loadArchiveCandidates(groupId));
});
