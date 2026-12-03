import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  GroupNotificationsSection,
  NotificationDefaultSection,
  NotificationTypesSection,
} from "@/components/pwa/NotificationPreferences";
import { StoreWrapper, fakeRequest } from "@/store/test-utils";

afterEach(cleanup);

const SETTINGS = {
  types: { shared: true, repayment: true, mineChanged: true, sharedChanged: false },
  telegramDefault: false,
};
const GROUPS = {
  groups: [
    { id: 1, title: "週末登山團", telegramLinked: true, muted: false },
    { id: 2, title: "東京旅行", telegramLinked: true, muted: true },
    { id: 3, title: "室友", telegramLinked: false, muted: false },
  ],
};

function routes(extra: Record<string, unknown> = {}) {
  return fakeRequest({
    "/api/me/notification-settings": SETTINGS,
    "/api/me/groups/notifications": GROUPS,
    "/api/me/groups/photos": { photos: {} },
    ...extra,
  });
}

function patches(request: ReturnType<typeof fakeRequest>) {
  return request.mock.calls
    .filter(([, init]) => init?.method === "PATCH")
    .map(([path, init]) => [path, JSON.parse(String(init?.body))]);
}

describe("通知類型", () => {
  it("shows each kind as the person set it and saves only the one that changed", async () => {
    const request = routes({ "/api/me/notification-settings": () => SETTINGS });
    render(
      <StoreWrapper request={request}>
        <NotificationTypesSection />
      </StoreWrapper>,
    );
    expect(await screen.findByRole("switch", { name: "你收到還款" })).toBeChecked();
    const off = screen.getByRole("switch", { name: "別人修改你有分的帳" });
    expect(off).not.toBeChecked();

    fireEvent.click(off);
    await waitFor(() =>
      expect(patches(request)).toEqual([
        ["/api/me/notification-settings", { types: { sharedChanged: true } }],
      ]),
    );
  });
});

describe("預設設定", () => {
  it("asks before also changing the Telegram groups that differ from the new default", async () => {
    const request = routes();
    render(
      <StoreWrapper request={request}>
        <NotificationDefaultSection />
      </StoreWrapper>,
    );
    // Only 週末登山團 pushes of the two Telegram groups, so turning the default on changes 東京旅行.
    const toggle = await screen.findByRole("switch", { name: "推播新綁定 Telegram 群組的紀錄" });
    await screen.findByText("Telegram 群組訊息本身就會提醒你。不想同一件事收到兩次，可以關掉。");
    // wait for the groups read the question depends on
    await waitFor(() =>
      expect(request.mock.calls.map(([p]) => p)).toContain("/api/me/groups/notifications"),
    );
    fireEvent.click(toggle);

    expect(await screen.findByText("也開啟現有群組的推播嗎？")).toBeInTheDocument();
    expect(screen.getByText("還有 1 個已綁定的群組關著推播。")).toBeInTheDocument();
    expect(patches(request)).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "全部開啟推播" }));
    await waitFor(() =>
      expect(patches(request)).toEqual([
        ["/api/me/notification-settings", { telegramDefault: true, applyToExisting: true }],
      ]),
    );
  });

  it("changes only the default when the person keeps their groups as they are", async () => {
    const request = routes();
    render(
      <StoreWrapper request={request}>
        <NotificationDefaultSection />
      </StoreWrapper>,
    );
    const toggle = await screen.findByRole("switch", { name: "推播新綁定 Telegram 群組的紀錄" });
    await waitFor(() =>
      expect(request.mock.calls.map(([p]) => p)).toContain("/api/me/groups/notifications"),
    );
    fireEvent.click(toggle);
    fireEvent.click(await screen.findByRole("button", { name: "只套用到之後的群組" }));
    await waitFor(() =>
      expect(patches(request)).toEqual([
        ["/api/me/notification-settings", { telegramDefault: true }],
      ]),
    );
  });

  it("does not ask when every Telegram group already matches", async () => {
    const request = routes({
      "/api/me/groups/notifications": {
        groups: [{ id: 1, title: "登山", telegramLinked: true, muted: false }],
      },
    });
    render(
      <StoreWrapper request={request}>
        <NotificationDefaultSection />
      </StoreWrapper>,
    );
    const toggle = await screen.findByRole("switch", { name: "推播新綁定 Telegram 群組的紀錄" });
    await waitFor(() =>
      expect(request.mock.calls.map(([p]) => p)).toContain("/api/me/groups/notifications"),
    );
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(patches(request)).toEqual([
        ["/api/me/notification-settings", { telegramDefault: true }],
      ]),
    );
    expect(screen.queryByText("也開啟現有群組的推播嗎？")).not.toBeInTheDocument();
  });
});

describe("各群組", () => {
  it("lists every group with its switch, marks the Telegram ones, and mutes one", async () => {
    const request = routes({ "/api/groups/1/notifications": { muted: true } });
    render(
      <StoreWrapper request={request}>
        <GroupNotificationsSection />
      </StoreWrapper>,
    );
    expect(await screen.findByRole("switch", { name: "推播 週末登山團" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "推播 東京旅行" })).not.toBeChecked();
    expect(screen.getAllByText("已綁定")).toHaveLength(2);

    fireEvent.click(screen.getByRole("switch", { name: "推播 週末登山團" }));
    await waitFor(() =>
      expect(patches(request)).toEqual([["/api/groups/1/notifications", { muted: true }]]),
    );
  });

  it("mutes every group at once, then offers to turn them all back on", async () => {
    const request = routes({
      "/api/me/groups/notifications": (init: RequestInit | undefined) =>
        init?.method === "PATCH"
          ? { groups: GROUPS.groups.map((g) => ({ ...g, muted: true })) }
          : GROUPS,
    });
    render(
      <StoreWrapper request={request}>
        <GroupNotificationsSection />
      </StoreWrapper>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "全部關閉" }));
    expect(await screen.findByRole("button", { name: "全部開啟" })).toBeInTheDocument();
    expect(patches(request)).toEqual([["/api/me/groups/notifications", { muted: true }]]);
  });
});
