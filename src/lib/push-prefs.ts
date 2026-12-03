import type { PushKind } from "@/lib/push-plan";

/**
 * A person's push preferences (個人設定 → 通知), as the API and `queueRecordPush` read them.
 * Pure, so the rules that decide whether a push is sent are unit-tested.
 */

export type PushTypeSettings = Record<PushKind, boolean>;

export type NotificationSettings = {
  /** Switches of 通知類型. */
  types: PushTypeSettings;
  /** 預設設定: whether a group with a Telegram chat pushes by default. */
  telegramDefault: boolean;
};

export type MembershipPush = { pushMuted: boolean; pushFollowsDefault: boolean };

/**
 * Whether a member is not pushed about a group. Their own choice when they made one; until then
 * a group with a Telegram chat follows `telegramDefault` (the chat already says what changed),
 * and any other group pushes.
 */
export function isGroupMuted(
  membership: MembershipPush,
  group: { telegramLinked: boolean },
  telegramDefault: boolean,
): boolean {
  if (!membership.pushFollowsDefault) return membership.pushMuted;
  return group.telegramLinked && !telegramDefault;
}
