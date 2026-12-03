import { and, desc, eq, inArray } from "drizzle-orm";

import { db } from "@/db";
import { groupMembers, groups, users } from "@/db/schema";
import { telegramChatId } from "@/lib/chat";
import { lastActivityAt } from "@/lib/group-activity";
import { isGroupMuted, type NotificationSettings } from "@/lib/push-prefs";

/**
 * Reads and writes of the push preferences behind 個人設定 → 通知 (`/api/me/notification-
 * settings`, `/api/me/groups/notifications`, `/api/groups/[id]/notifications`). A choice about a
 * group always sets `push_follows_default = false`: from then on it is the member's own, and the
 * default no longer moves it (`isGroupMuted`).
 */

export type MyGroupNotification = {
  id: number;
  title: string;
  /** The group has a Telegram chat, whose messages already tell its members what changed. */
  telegramLinked: boolean;
  /** Whether this person is not pushed about the group (their choice, or the default's). */
  muted: boolean;
};

export async function loadNotificationSettings(userId: number): Promise<NotificationSettings> {
  const [row] = await db
    .select({
      shared: users.pushOnShared,
      repayment: users.pushOnRepayment,
      mineChanged: users.pushOnMineChanged,
      sharedChanged: users.pushOnSharedChanged,
      telegramDefault: users.pushTelegramDefault,
    })
    .from(users)
    .where(eq(users.id, userId));
  const { telegramDefault, ...types } = row ?? {
    shared: true,
    repayment: true,
    mineChanged: true,
    sharedChanged: true,
    telegramDefault: false,
  };
  return { types, telegramDefault };
}

async function loadRows(userId: number, { ordered = true } = {}) {
  const query = db
    .select({
      id: groups.id,
      title: groups.title,
      chatType: groups.chatType,
      chatId: groups.chatId,
      pushMuted: groupMembers.pushMuted,
      pushFollowsDefault: groupMembers.pushFollowsDefault,
      telegramDefault: users.pushTelegramDefault,
    })
    .from(groupMembers)
    .innerJoin(groups, eq(groups.id, groupMembers.groupId))
    .innerJoin(users, eq(users.id, groupMembers.userId))
    .where(eq(groupMembers.userId, userId));
  // The activity order costs a subquery per group; the bulk writes below only need the rows.
  const rows = await (ordered ? query.orderBy(desc(lastActivityAt), desc(groups.id)) : query);
  return rows.map((r) => {
    const telegramLinked = telegramChatId(r) !== null;
    return {
      id: r.id,
      title: r.title,
      telegramLinked,
      muted: isGroupMuted(r, { telegramLinked }, r.telegramDefault),
      followsDefault: r.pushFollowsDefault,
    };
  });
}

/** Every group the person is in, most recently active first, with whether they are muted. */
export async function loadMyGroupNotifications(userId: number): Promise<MyGroupNotification[]> {
  return (await loadRows(userId)).map(({ followsDefault: _followsDefault, ...group }) => group);
}

/**
 * 只套用到之後的群組: makes each Telegram group that still follows the default keep its state as
 * it is now, so changing the default afterwards only reaches groups joined or linked later.
 * Call it before the default changes.
 */
export async function pinTelegramGroups(userId: number) {
  const following = (await loadRows(userId, { ordered: false })).filter(
    (g) => g.telegramLinked && g.followsDefault,
  );
  for (const muted of [true, false]) {
    const ids = following.filter((g) => g.muted === muted).map((g) => g.id);
    if (ids.length === 0) continue;
    await db
      .update(groupMembers)
      .set({ pushMuted: muted, pushFollowsDefault: false })
      .where(and(eq(groupMembers.userId, userId), inArray(groupMembers.groupId, ids)));
  }
}

/** One group's choice. */
export async function setGroupMuted(userId: number, groupId: number, muted: boolean) {
  await db
    .update(groupMembers)
    .set({ pushMuted: muted, pushFollowsDefault: false })
    .where(and(eq(groupMembers.userId, userId), eq(groupMembers.groupId, groupId)));
}

/** 全部關閉 / 全部開啟: the same choice for every group the person is in. */
export async function setAllGroupsMuted(userId: number, muted: boolean) {
  await db
    .update(groupMembers)
    .set({ pushMuted: muted, pushFollowsDefault: false })
    .where(eq(groupMembers.userId, userId));
}

/** 套用到現有的群組: the choice for every group the person is in that has a Telegram chat. */
export async function setTelegramGroupsMuted(userId: number, muted: boolean) {
  const ids = (await loadRows(userId, { ordered: false }))
    .filter((g) => g.telegramLinked)
    .map((g) => g.id);
  if (ids.length === 0) return;
  await db
    .update(groupMembers)
    .set({ pushMuted: muted, pushFollowsDefault: false })
    .where(and(eq(groupMembers.userId, userId), inArray(groupMembers.groupId, ids)));
}
