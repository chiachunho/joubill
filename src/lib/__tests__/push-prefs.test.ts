import { describe, expect, it } from "vitest";

import { isGroupMuted } from "@/lib/push-prefs";

const follows = { pushMuted: false, pushFollowsDefault: true };
const chose = (muted: boolean) => ({ pushMuted: muted, pushFollowsDefault: false });

describe("isGroupMuted", () => {
  it("never holds back a group with no Telegram chat until its member chooses", () => {
    expect(isGroupMuted(follows, { telegramLinked: false }, false)).toBe(false);
    expect(isGroupMuted(follows, { telegramLinked: false }, true)).toBe(false);
  });

  it("lets the default decide a Telegram group the member has not chosen for", () => {
    expect(isGroupMuted(follows, { telegramLinked: true }, false)).toBe(true);
    expect(isGroupMuted(follows, { telegramLinked: true }, true)).toBe(false);
  });

  it("keeps the member's own choice whatever the default or the chat", () => {
    for (const telegramLinked of [true, false]) {
      for (const telegramDefault of [true, false]) {
        expect(isGroupMuted(chose(true), { telegramLinked }, telegramDefault)).toBe(true);
        expect(isGroupMuted(chose(false), { telegramLinked }, telegramDefault)).toBe(false);
      }
    }
  });
});
