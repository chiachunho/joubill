import { NextResponse } from "next/server";

import { archiveCurrency } from "@/lib/archives";
import { assertGroupMember, getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import { parseFilterParams } from "@/lib/expense-filter";
import { loadExpenseFacets, loadFilterGroup } from "@/lib/expense-filter-db";
import { requireId } from "@/lib/route-params";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * The counts in the record list's filter panel, for the filter being edited there (the
 * same parameters as `GET …/expenses`). Its own request so the list never waits for them.
 */
export const GET = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const groupId = requireId((await params).id, "group id");
  await assertGroupMember(auth.user.id, groupId);

  const searchParams = new URL(req.url).searchParams;
  const parsed = parseFilterParams(searchParams);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const rawArchive = searchParams.get("archive");
  const archiveId = rawArchive != null ? requireId(rawArchive, "archive id") : null;
  if (archiveId != null) await archiveCurrency(groupId, archiveId);

  const { today } = await loadFilterGroup(groupId);
  return NextResponse.json(
    await loadExpenseFacets(parsed.query, { groupId, userId: auth.user.id, today, archiveId }),
  );
});
