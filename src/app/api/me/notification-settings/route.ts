import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import { db } from "@/db";
import { users } from "@/db/schema";
import { getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import {
  loadNotificationSettings,
  pinTelegramGroups,
  setTelegramGroupsMuted,
} from "@/lib/push-settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 個人設定 → 通知: which kinds of change the caller is pushed about, and the 預設設定. */
export const GET = withAuth(async (req: Request) => {
  const auth = await getAuth(req);
  return NextResponse.json(await loadNotificationSettings(auth.user.id));
});

const patchSchema = z.strictObject({
  types: z
    .strictObject({
      shared: z.boolean(),
      repayment: z.boolean(),
      mineChanged: z.boolean(),
      sharedChanged: z.boolean(),
    })
    .partial()
    .optional(),
  telegramDefault: z.boolean().optional(),
  /**
   * With `telegramDefault`: true also sets every group the caller is in that has a Telegram chat;
   * false keeps each of them as it is now, so only groups joined or linked later follow the
   * default. Omitted, the groups that still follow the default move with it.
   */
  applyToExisting: z.boolean().optional(),
});

/** Only what the body names changes. */
export const PATCH = withAuth(async (req: Request) => {
  const auth = await getAuth(req);
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "格式錯誤" }, { status: 400 });
  const { types, telegramDefault, applyToExisting } = parsed.data;
  if (applyToExisting !== undefined && telegramDefault === undefined) {
    return NextResponse.json({ error: "格式錯誤" }, { status: 400 });
  }

  const set = {
    ...(types?.shared !== undefined && { pushOnShared: types.shared }),
    ...(types?.repayment !== undefined && { pushOnRepayment: types.repayment }),
    ...(types?.mineChanged !== undefined && { pushOnMineChanged: types.mineChanged }),
    ...(types?.sharedChanged !== undefined && { pushOnSharedChanged: types.sharedChanged }),
    ...(telegramDefault !== undefined && { pushTelegramDefault: telegramDefault }),
  };
  if (applyToExisting === false) await pinTelegramGroups(auth.user.id);
  if (Object.keys(set).length > 0) {
    await db.update(users).set(set).where(eq(users.id, auth.user.id));
  }
  if (applyToExisting && telegramDefault !== undefined) {
    await setTelegramGroupsMuted(auth.user.id, !telegramDefault);
  }
  return NextResponse.json(await loadNotificationSettings(auth.user.id));
});
