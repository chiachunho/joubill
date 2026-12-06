import { NextResponse } from "next/server";
import { z } from "zod";

import { assertGroupMember, getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import { InvalidDraftError, previewSettlementChange } from "@/lib/group-settlement-settings";
import { requireId } from "@/lib/route-params";
import { SETTLEMENT_MODES } from "@/lib/settlement-mode";
import { draftRatesSchema, oldRecordsSchema, SUPPORTED_CURRENCIES } from "@/lib/zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

const bodySchema = z.object({
  settlementCurrency: z.enum(SUPPORTED_CURRENCIES).optional(),
  settlementMode: z.enum(SETTLEMENT_MODES).optional(),
  rates: draftRatesSchema.optional(),
  /** The 自訂匯率 list's own puts and deletions, applied to the "after" only. */
  rateEdits: z
    .object({
      put: draftRatesSchema,
      remove: z.array(z.enum(SUPPORTED_CURRENCIES)).max(SUPPORTED_CURRENCIES.length),
      clearPins: z.array(z.enum(SUPPORTED_CURRENCIES)).max(SUPPORTED_CURRENCIES.length).optional(),
    })
    .optional(),
  /** 「舊紀錄要用哪個匯率」 per currency: a group kept as it is (固定在 / 保留) converts as it does now. */
  oldRecords: oldRecordsSchema.optional(),
});

/**
 * 儲存後，餘額會這樣變 (issue #201): what saving a draft 結算貨幣 / 結算方式 / rates on the
 * 貨幣與匯率 page would do, without saving it. A POST because the draft is a body, but it
 * writes nothing. Takes the same fields as `PATCH …/settings` and plans them the same way
 * (`planSettlementChange`), so the numbers equal the balances right after that save.
 */
export const POST = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const groupId = requireId((await params).id, "group id");
  await assertGroupMember(auth.user.id, groupId);

  const body = bodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: "invalid body" }, { status: 400 });

  try {
    const preview = await previewSettlementChange(groupId, {
      settlementCurrency: body.data.settlementCurrency,
      settlementMode: body.data.settlementMode,
      draftRates: body.data.rates,
      rateEdits: body.data.rateEdits,
      oldRecords: body.data.oldRecords,
    });
    if (!preview) return NextResponse.json({ error: "group not found" }, { status: 404 });
    return NextResponse.json(preview);
  } catch (err) {
    if (err instanceof InvalidDraftError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    // A record's day has no cached market rate and the FX API is unreachable.
    console.error("[settings/preview] failed:", err);
    return NextResponse.json({ error: "無法取得匯率，請稍後再試" }, { status: 502 });
  }
});
