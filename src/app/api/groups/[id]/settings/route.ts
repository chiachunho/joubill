import { NextResponse } from "next/server";
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { groupExchangeRates, groups } from "@/db/schema";
import { assertGroupMember, getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import { changeGroupTimezone } from "@/lib/group-timezone";
import { isValidTimeZone } from "@/lib/timezone";
import { SUPPORTED_CURRENCIES } from "@/lib/zod";
import { requestedSettlementCurrency, withLegacyCurrency } from "@/lib/legacy-currency";
import { requireId } from "@/lib/route-params";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export const GET = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const groupId = requireId((await params).id, "group id");
  await assertGroupMember(auth.user.id, groupId);

  const [group] = await db
    .select({ settlementCurrency: groups.settlementCurrency, timezone: groups.timezone })
    .from(groups)
    .where(eq(groups.id, groupId));
  if (!group) return NextResponse.json({ error: "group not found" }, { status: 404 });

  return NextResponse.json(
    withLegacyCurrency({ settlementCurrency: group.settlementCurrency, timezone: group.timezone }),
  );
});

const patchSchema = z
  .object({
    settlementCurrency: z.enum(SUPPORTED_CURRENCIES).optional(),
    /** @deprecated The old name, still sent by a page left open across the deploy (issue #201). */
    defaultCurrency: z.enum(SUPPORTED_CURRENCIES).optional(),
    // Checked against Intl.supportedValuesOf("timeZone"): an arbitrary string is refused.
    timezone: z.string().refine(isValidTimeZone, "invalid timezone").optional(),
  })
  .refine(
    (b) => requestedSettlementCurrency(b) !== undefined || b.timezone !== undefined,
    "nothing to change",
  );

export const PATCH = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const groupId = requireId((await params).id, "group id");
  await assertGroupMember(auth.user.id, groupId);

  const body = patchSchema.safeParse(await req.json());
  if (!body.success) {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }

  if (body.data.timezone !== undefined) {
    const result = await changeGroupTimezone(groupId, body.data.timezone, {
      userId: auth.user.id,
      source: "app",
    });
    if (!result.ok) {
      return result.reason === "not_found"
        ? NextResponse.json({ error: "group not found" }, { status: 404 })
        : NextResponse.json({ error: "invalid timezone" }, { status: 400 });
    }
  }

  const newCurrency = requestedSettlementCurrency(body.data);
  if (newCurrency !== undefined) {
    await db.transaction(async (tx) => {
      const [before] = await tx
        .select({ settlementCurrency: groups.settlementCurrency })
        .from(groups)
        .where(eq(groups.id, groupId))
        .for("update");
      if (!before || before.settlementCurrency === newCurrency) return;
      await tx
        .update(groups)
        .set({ settlementCurrency: newCurrency, updatedAt: new Date() })
        .where(eq(groups.id, groupId));
      // A group custom rate converts into the settlement currency, so a new one leaves every
      // rate quoted in another currency with nothing to do: they are deleted rather than kept
      // dormant (issue #195). Per-record pins are a different thing and are left alone; they go
      // dormant and come back if the old one is chosen again (`pinnedRate`).
      await tx
        .delete(groupExchangeRates)
        .where(
          and(eq(groupExchangeRates.groupId, groupId), ne(groupExchangeRates.quote, newCurrency)),
        );
    });
  }

  const [updated] = await db
    .select({ settlementCurrency: groups.settlementCurrency, timezone: groups.timezone })
    .from(groups)
    .where(eq(groups.id, groupId));
  if (!updated) return NextResponse.json({ error: "group not found" }, { status: 404 });

  return NextResponse.json(
    withLegacyCurrency({
      settlementCurrency: updated.settlementCurrency,
      timezone: updated.timezone,
    }),
  );
});
