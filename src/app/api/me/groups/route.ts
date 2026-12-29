import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";

import { db } from "@/db";
import { groupMembers, groups } from "@/db/schema";
import { getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import { lastActivityAt } from "@/lib/group-activity";
import { withLegacyCurrency } from "@/lib/legacy-currency";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withAuth(async (req: Request) => {
  const auth = await getAuth(req);

  const rows = await db
    .select({
      id: groups.id,
      title: groups.title,
      settlementCurrency: groups.settlementCurrency,
      settlementMode: groups.settlementMode,
      lastActivityAt,
    })
    .from(groups)
    .innerJoin(groupMembers, eq(groupMembers.groupId, groups.id))
    .where(eq(groupMembers.userId, auth.user.id));

  return NextResponse.json({
    userId: auth.user.id,
    groups: rows.map((r) =>
      withLegacyCurrency({ ...r, lastActivityAt: new Date(r.lastActivityAt).toISOString() }),
    ),
    activeGroupId: auth.groupFromParam?.id ?? null,
    activeExpenseId: auth.expenseFromParam ?? null,
    activeFocus: auth.focusFromParam ?? null,
    activeSettlementId: auth.settlementFromParam ?? null,
    activeRefundId: auth.refundFromParam ?? null,
    activeArchiveId: auth.archiveFromParam ?? null,
    activeInviteCode: auth.inviteFromParam ?? null,
  });
});
