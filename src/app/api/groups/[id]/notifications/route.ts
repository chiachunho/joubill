import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import { db } from "@/db";
import { groupMembers, groups, users } from "@/db/schema";
import type { GroupNotificationsResponse } from "@/lib/api-types";
import { assertGroupMember, getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import { telegramChatId } from "@/lib/chat";
import { isGroupMuted } from "@/lib/push-prefs";
import { setGroupMuted } from "@/lib/push-settings";
import { requireId } from "@/lib/route-params";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

async function resolve(req: Request, ctx: Params) {
  const auth = await getAuth(req);
  const groupId = requireId((await ctx.params).id, "group id");
  await assertGroupMember(auth.user.id, groupId);
  return { userId: auth.user.id, groupId };
}

function where(ids: { userId: number; groupId: number }) {
  return and(eq(groupMembers.userId, ids.userId), eq(groupMembers.groupId, ids.groupId));
}

/** Whether push is off for this group for the caller. Personal: other members are unaffected. */
export const GET = withAuth(async (req: Request, ctx: Params) => {
  const ids = await resolve(req, ctx);
  const [row] = await db
    .select({
      pushMuted: groupMembers.pushMuted,
      pushFollowsDefault: groupMembers.pushFollowsDefault,
      telegramDefault: users.pushTelegramDefault,
      chatType: groups.chatType,
      chatId: groups.chatId,
    })
    .from(groupMembers)
    .innerJoin(groups, eq(groups.id, groupMembers.groupId))
    .innerJoin(users, eq(users.id, groupMembers.userId))
    .where(where(ids));
  const telegramLinked = row ? telegramChatId(row) !== null : false;
  const body: GroupNotificationsResponse = {
    muted: row ? isGroupMuted(row, { telegramLinked }, row.telegramDefault) : false,
    telegramLinked,
  };
  return NextResponse.json(body);
});

const patchSchema = z.strictObject({ muted: z.boolean() });

export const PATCH = withAuth(async (req: Request, ctx: Params) => {
  const ids = await resolve(req, ctx);
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "格式錯誤" }, { status: 400 });

  await setGroupMuted(ids.userId, ids.groupId, parsed.data.muted);
  return NextResponse.json({ muted: parsed.data.muted });
});
