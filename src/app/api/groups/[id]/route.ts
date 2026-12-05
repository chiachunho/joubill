import { and, count, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";

import { getBot } from "@/bot";
import { db } from "@/db";
import { groupDeleteRequests, groupMembers, groups, users } from "@/db/schema";
import type { GroupInfoResponse } from "@/lib/api-types";
import { assertGroupMember, getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import { telegramChatId, whereNoChat } from "@/lib/chat";
import { deleteGroup } from "@/lib/group-delete";
import { deleteRequestMessage } from "@/lib/group-delete-notice";
import { labelUser } from "@/lib/label";
import { chatTargetOf, sendToGroupChat } from "@/lib/notice-thread";
import { logGroupRenamed } from "@/lib/record-mutation";
import { requireId } from "@/lib/route-params";
import { groupTitleSchema } from "@/lib/zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

const EXPIRY_MS = 48 * 60 * 60 * 1000; // 48 hours

/** The group's name and whether it lives in a Telegram chat (whose name and photo are the chat's). */
export const GET = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const groupId = requireId((await params).id, "group id");
  await assertGroupMember(auth.user.id, groupId);

  const [group] = await db
    .select({
      id: groups.id,
      title: groups.title,
      chatType: groups.chatType,
      chatId: groups.chatId,
    })
    .from(groups)
    .where(eq(groups.id, groupId));
  if (!group) return NextResponse.json({ error: "group not found" }, { status: 404 });

  const data: GroupInfoResponse = {
    id: group.id,
    title: group.title,
    hasTelegramChat: telegramChatId(group) !== null,
  };
  return NextResponse.json(data);
});

/**
 * Rename a web group. A group with a Telegram chat is refused (409): the bot overwrites its
 * name from the chat's title on every update, so a name set here would not last.
 */
export const PATCH = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const groupId = requireId((await params).id, "group id");
  await assertGroupMember(auth.user.id, groupId);

  const body = await req.json().catch(() => null);
  const parsed = groupTitleSchema.safeParse(
    body && typeof body === "object" ? (body as { title?: unknown }).title : undefined,
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "invalid body" },
      { status: 400 },
    );
  }

  const [group] = await db
    .select({ title: groups.title, chatType: groups.chatType, chatId: groups.chatId })
    .from(groups)
    .where(eq(groups.id, groupId));
  if (!group) return NextResponse.json({ error: "group not found" }, { status: 404 });
  if (telegramChatId(group) !== null) {
    return NextResponse.json(
      { error: "Telegram 群組的名稱跟著 Telegram，要在 Telegram 裡改" },
      { status: 409 },
    );
  }

  // Conditional on still having no chat: a `/link` since the read above makes it the chat's name.
  const renamed = await db
    .update(groups)
    .set({ title: parsed.data, updatedAt: new Date() })
    .where(and(eq(groups.id, groupId), whereNoChat()))
    .returning({ id: groups.id });
  if (renamed.length === 0) {
    return NextResponse.json(
      { error: "Telegram 群組的名稱跟著 Telegram，要在 Telegram 裡改" },
      { status: 409 },
    );
  }
  await logGroupRenamed(
    groupId,
    { userId: auth.user.id, source: "app" },
    { from: group.title, to: parsed.data },
  );

  return NextResponse.json({ id: groupId, title: parsed.data, hasTelegramChat: false });
});

export const DELETE = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const { id } = await params;
  const groupId = requireId(id, "group id");

  await assertGroupMember(auth.user.id, groupId);

  const [group] = await db.select().from(groups).where(eq(groups.id, groupId));
  if (!group) {
    return NextResponse.json({ error: "group not found" }, { status: 404 });
  }

  // Members without an account can't approve a deletion request, so they must not
  // count: a solo owner with a placeholder would otherwise be unable to delete.
  const [{ memberCount }] = await db
    .select({ memberCount: count() })
    .from(groupMembers)
    .innerJoin(users, eq(users.id, groupMembers.userId))
    .where(and(eq(groupMembers.groupId, groupId), isNull(users.placeholderGroupId)));

  const { user } = auth;
  const name = labelUser({
    displayName: user.displayName,
    firstName: user.firstName,
    lastName: user.lastName,
    username: user.username,
  });
  // A group created on the web has no chat: nothing to announce and nothing to leave.
  const target = chatTargetOf(group);

  // Single member — delete immediately without requiring approval
  if (memberCount <= 1) {
    if (target !== null) {
      const { api } = getBot();
      await sendToGroupChat(
        api,
        target,
        (thread) =>
          api.sendMessage(
            target.chatId,
            `${name} 已刪除揪帳群組，所有支出與還款紀錄均已清除。`,
            thread,
          ),
        { lastMessage: true },
      ).catch(() => null);
      await api.leaveChat(target.chatId).catch(() => null);
    }
    await deleteGroup(groupId);
    return NextResponse.json({ ok: true });
  }

  // Multiple members — create a pending request that requires a second member to approve
  const [existing] = await db
    .select()
    .from(groupDeleteRequests)
    .where(eq(groupDeleteRequests.groupId, groupId));

  if (existing) {
    if (existing.expiresAt >= new Date()) {
      return NextResponse.json({ pending: true, requestId: existing.id });
    }
    // Expired — clean it up and fall through to create a fresh request
    await db.delete(groupDeleteRequests).where(eq(groupDeleteRequests.id, existing.id));
  }

  const expiresAt = new Date(Date.now() + EXPIRY_MS);
  const [request] = await db
    .insert(groupDeleteRequests)
    .values({ groupId, requestedBy: user.id, expiresAt })
    .returning();

  // The request lives in the DB; the other members approve it in the app (and, for a group
  // with a chat, on the message below).
  if (target !== null) {
    const { api } = getBot();
    const message = deleteRequestMessage(name, group.title, request.id);
    const sent = await sendToGroupChat(api, target, (thread) =>
      api.sendMessage(target.chatId, message.text, {
        ...thread,
        parse_mode: "HTML",
        reply_markup: message.reply_markup,
      }),
    ).catch(() => null);

    if (sent) {
      await db
        .update(groupDeleteRequests)
        .set({ telegramMessageId: sent.message_id })
        .where(eq(groupDeleteRequests.id, request.id));
    }
  }

  return NextResponse.json({ pending: true, requestId: request.id });
});
