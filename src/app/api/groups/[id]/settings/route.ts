import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import { db } from "@/db";
import { groups } from "@/db/schema";
import { assertGroupMember, getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import {
  applySettlementChange,
  InvalidDraftError,
  planSettlementChange,
  type SettlementPlan,
} from "@/lib/group-settlement-settings";
import { changeGroupTimezone } from "@/lib/group-timezone";
import { requestedSettlementCurrency, withLegacyCurrency } from "@/lib/legacy-currency";
import { requireId } from "@/lib/route-params";
import { SETTLEMENT_MODES } from "@/lib/settlement-mode";
import { isValidTimeZone } from "@/lib/timezone";
import { draftRatesSchema, oldRecordsSchema, SUPPORTED_CURRENCIES } from "@/lib/zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

const SELECT_SETTINGS = {
  settlementCurrency: groups.settlementCurrency,
  settlementMode: groups.settlementMode,
  timezone: groups.timezone,
};

export const GET = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const groupId = requireId((await params).id, "group id");
  await assertGroupMember(auth.user.id, groupId);

  const [group] = await db.select(SELECT_SETTINGS).from(groups).where(eq(groups.id, groupId));
  if (!group) return NextResponse.json({ error: "group not found" }, { status: 404 });

  return NextResponse.json(withLegacyCurrency(group));
});

const patchSchema = z
  .object({
    settlementCurrency: z.enum(SUPPORTED_CURRENCIES).optional(),
    /** @deprecated The old name, still sent by a page left open across the deploy (issue #201). */
    defaultCurrency: z.enum(SUPPORTED_CURRENCIES).optional(),
    // Checked against Intl.supportedValuesOf("timeZone"): an arbitrary string is refused.
    timezone: z.string().refine(isValidTimeZone, "invalid timezone").optional(),
    /** 結算方式 (issue #201). */
    settlementMode: z.enum(SETTLEMENT_MODES).optional(),
    /** Group rates into the (new) settlement currency saved with the change: with 保留各幣別
     *  (a foreign currency in use that has none gets today's market rate), or with a switch back
     *  to 合併換算 (the rates to keep; every other group rate is deleted, issue #208). */
    rates: draftRatesSchema.optional(),
    /** With a switch back to 合併換算: what each currency's old records use (issue #208). */
    oldRecords: oldRecordsSchema.optional(),
  })
  .refine(
    (b) =>
      requestedSettlementCurrency(b) !== undefined ||
      b.timezone !== undefined ||
      b.settlementMode !== undefined ||
      b.rates !== undefined,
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
  const actor = { userId: auth.user.id, source: "app" } as const;

  // Planned (and validated) before anything is written, so a refused draft saves nothing.
  const newCurrency = requestedSettlementCurrency(body.data);
  let plan: SettlementPlan | null = null;
  if (newCurrency !== undefined || body.data.settlementMode !== undefined || body.data.rates) {
    try {
      plan = await planSettlementChange(groupId, {
        settlementCurrency: newCurrency,
        settlementMode: body.data.settlementMode,
        draftRates: body.data.rates,
        oldRecords: body.data.oldRecords,
      });
    } catch (err) {
      if (err instanceof InvalidDraftError) {
        return NextResponse.json({ error: err.message }, { status: 400 });
      }
      throw err;
    }
    if (!plan) return NextResponse.json({ error: "group not found" }, { status: 404 });
  }

  if (body.data.timezone !== undefined) {
    const result = await changeGroupTimezone(groupId, body.data.timezone, actor);
    if (!result.ok) {
      return result.reason === "not_found"
        ? NextResponse.json({ error: "group not found" }, { status: 404 })
        : NextResponse.json({ error: "invalid timezone" }, { status: 400 });
    }
  }

  if (plan) await applySettlementChange(groupId, plan, actor);

  const [updated] = await db.select(SELECT_SETTINGS).from(groups).where(eq(groups.id, groupId));
  if (!updated) return NextResponse.json({ error: "group not found" }, { status: 404 });

  return NextResponse.json(withLegacyCurrency(updated));
});
