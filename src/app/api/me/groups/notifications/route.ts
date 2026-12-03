import { NextResponse } from "next/server";
import { z } from "zod";

import type { MyGroupNotificationsResponse } from "@/lib/api-types";
import { getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import { loadMyGroupNotifications, setAllGroupsMuted } from "@/lib/push-settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 各群組: every group the caller is in, and whether push is off for it. */
export const GET = withAuth(async (req: Request) => {
  const auth = await getAuth(req);
  const body: MyGroupNotificationsResponse = {
    groups: await loadMyGroupNotifications(auth.user.id),
  };
  return NextResponse.json(body);
});

const patchSchema = z.strictObject({ muted: z.boolean() });

/** 全部關閉 / 全部開啟. One group is `PATCH /api/groups/[id]/notifications`. */
export const PATCH = withAuth(async (req: Request) => {
  const auth = await getAuth(req);
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "格式錯誤" }, { status: 400 });
  await setAllGroupsMuted(auth.user.id, parsed.data.muted);
  const body: MyGroupNotificationsResponse = {
    groups: await loadMyGroupNotifications(auth.user.id),
  };
  return NextResponse.json(body);
});
