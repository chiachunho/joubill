import { randomBytes } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import * as schema from "../src/db/schema";
import { expect, test } from "./fixtures";
import { signedInPage } from "./helpers";

// Issue #67: the Web App on the home screen, and push notifications about one's own records.

function fakeEndpoint(): string {
  return `https://fcm.googleapis.com/fcm/send/e2e-${randomBytes(12).toString("hex")}`;
}

const KEYS = { p256dh: "BE2E-p256dh-not-a-real-key", auth: "e2e-auth" };

test.describe("Home-screen app", () => {
  test("the manifest opens /app and keeps login inside the app's scope", async ({ request }) => {
    const res = await request.get("/site.webmanifest");
    expect(res.status()).toBe(200);
    const manifest = await res.json();
    expect(manifest.start_url).toBe("/app");
    expect(manifest.scope).toBe("/");
    expect(manifest.display).toBe("standalone");
  });

  test("the service worker is served and never cached", async ({ request }) => {
    const res = await request.get("/sw.js");
    expect(res.status()).toBe(200);
    expect(res.headers()["cache-control"]).toContain("no-cache");
  });
});

test.describe("Push subscriptions", () => {
  test("a device is saved for the caller, taken over by whoever signs in next, and removed", async ({
    authedPage,
    browser,
    baseURL,
    dbPool,
    seeded,
  }) => {
    const db = drizzle(dbPool, { schema });
    const status = await (await authedPage.request.get("/api/me/push-subscriptions")).json();
    const endpoint = fakeEndpoint();
    const save = await authedPage.request.post("/api/me/push-subscriptions", {
      data: { endpoint, keys: KEYS },
    });
    if (!status.configured) {
      // A preview without VAPID keys refuses, and the settings page hides the section.
      expect(save.status()).toBe(503);
      return;
    }
    expect(save.status(), await save.text()).toBe(200);

    try {
      const rows = () =>
        db
          .select({ userId: schema.pushSubscriptions.userId })
          .from(schema.pushSubscriptions)
          .where(eq(schema.pushSubscriptions.endpoint, endpoint));
      expect(await rows()).toEqual([{ userId: seeded.userId }]);

      // Saving again is harmless: still one row.
      await authedPage.request.post("/api/me/push-subscriptions", {
        data: { endpoint, keys: KEYS },
      });
      expect(await rows()).toHaveLength(1);

      // Someone else signs in on the same browser: the device now notifies them only.
      const other = await signedInPage(browser, baseURL, dbPool, seeded.outsiderId);
      try {
        const takeover = await other.page.request.post("/api/me/push-subscriptions", {
          data: { endpoint, keys: KEYS },
        });
        expect(takeover.status()).toBe(200);
        expect(await rows()).toEqual([{ userId: seeded.outsiderId }]);

        // The previous owner can no longer remove it.
        await authedPage.request.delete("/api/me/push-subscriptions", { data: { endpoint } });
        expect(await rows()).toHaveLength(1);

        await other.page.request.delete("/api/me/push-subscriptions", { data: { endpoint } });
        expect(await rows()).toHaveLength(0);
      } finally {
        await other.context.close();
      }
    } finally {
      await db
        .delete(schema.pushSubscriptions)
        .where(eq(schema.pushSubscriptions.endpoint, endpoint));
    }
  });

  test("an endpoint that isn't a known push service is refused", async ({ authedPage }) => {
    const status = await (await authedPage.request.get("/api/me/push-subscriptions")).json();
    test.skip(!status.configured, "push is not configured on this deployment");
    const res = await authedPage.request.post("/api/me/push-subscriptions", {
      data: { endpoint: "https://example.com/push", keys: KEYS },
    });
    expect(res.status()).toBe(400);
  });
});

test.describe("Muting push for a group", () => {
  test("is personal, saved, and shown in group settings", async ({
    authedPage,
    dbPool,
    seeded,
  }) => {
    const db = drizzle(dbPool, { schema });
    const url = `/api/groups/${seeded.groupId}/notifications`;
    // The group has a Telegram chat and nobody has chosen yet, so the default (off) applies.
    expect(await (await authedPage.request.get(url)).json()).toMatchObject({
      muted: true,
      telegramLinked: true,
    });

    const res = await authedPage.request.patch(url, { data: { muted: false } });
    expect(res.status(), await res.text()).toBe(200);
    expect(await (await authedPage.request.get(url)).json()).toMatchObject({ muted: false });

    const rows = await db
      .select({
        userId: schema.groupMembers.userId,
        muted: schema.groupMembers.pushMuted,
        follows: schema.groupMembers.pushFollowsDefault,
      })
      .from(schema.groupMembers)
      .where(eq(schema.groupMembers.groupId, seeded.groupId));
    // The caller's choice is theirs from now on; the other member's row is untouched.
    expect(rows.find((r) => r.userId === seeded.userId)).toMatchObject({
      muted: false,
      follows: false,
    });
    expect(rows.find((r) => r.userId === seeded.partnerId)?.follows).toBe(true);
  });

  test("is refused for a group the caller isn't in", async ({ authedPage, seeded }) => {
    const res = await authedPage.request.patch(
      `/api/groups/${seeded.foreignGroupId}/notifications`,
      {
        data: { muted: true },
      },
    );
    expect(res.status()).toBe(403);
  });
});

test.describe("Notification settings", () => {
  const SETTINGS = "/api/me/notification-settings";

  test("start on what push did before, save per kind, and refuse anything else", async ({
    authedPage,
    dbPool,
    seeded,
  }) => {
    const db = drizzle(dbPool, { schema });
    expect(await (await authedPage.request.get(SETTINGS)).json()).toEqual({
      types: { shared: true, repayment: true, mineChanged: true, sharedChanged: true },
      telegramDefault: false,
    });

    const res = await authedPage.request.patch(SETTINGS, {
      data: { types: { repayment: false } },
    });
    expect(res.status(), await res.text()).toBe(200);
    expect(await res.json()).toMatchObject({
      types: { shared: true, repayment: false, mineChanged: true, sharedChanged: true },
    });
    const [row] = await db
      .select({ repayment: schema.users.pushOnRepayment, shared: schema.users.pushOnShared })
      .from(schema.users)
      .where(eq(schema.users.id, seeded.userId));
    expect(row).toEqual({ repayment: false, shared: true });

    for (const data of [{ types: { nonsense: true } }, { other: 1 }, { applyToExisting: true }]) {
      expect((await authedPage.request.patch(SETTINGS, { data })).status()).toBe(400);
    }
  });

  test("the Telegram default decides groups nobody chose for, and never one they chose for", async ({
    authedPage,
    seeded,
  }) => {
    const group = `/api/groups/${seeded.groupId}/notifications`;
    const muted = async () => (await (await authedPage.request.get(group)).json()).muted;
    expect(await muted()).toBe(true);

    await authedPage.request.patch(SETTINGS, { data: { telegramDefault: true } });
    expect(await muted()).toBe(false);
    await authedPage.request.patch(SETTINGS, { data: { telegramDefault: false } });
    expect(await muted()).toBe(true);

    // Choosing for the group pins it: the default no longer moves it.
    await authedPage.request.patch(group, { data: { muted: false } });
    await authedPage.request.patch(SETTINGS, { data: { telegramDefault: false } });
    expect(await muted()).toBe(false);
  });

  test("applying the default to existing groups writes the choice for each Telegram group", async ({
    authedPage,
    dbPool,
    seeded,
  }) => {
    const db = drizzle(dbPool, { schema });
    const res = await authedPage.request.patch(SETTINGS, {
      data: { telegramDefault: true, applyToExisting: true },
    });
    expect(res.status(), await res.text()).toBe(200);
    const [row] = await db
      .select({
        muted: schema.groupMembers.pushMuted,
        follows: schema.groupMembers.pushFollowsDefault,
      })
      .from(schema.groupMembers)
      .where(
        and(
          eq(schema.groupMembers.groupId, seeded.groupId),
          eq(schema.groupMembers.userId, seeded.userId),
        ),
      );
    expect(row).toEqual({ muted: false, follows: false });

    // Now turning the default back off leaves that group as it is.
    await authedPage.request.patch(SETTINGS, { data: { telegramDefault: false } });
    const after = await (
      await authedPage.request.get(`/api/groups/${seeded.groupId}/notifications`)
    ).json();
    expect(after.muted).toBe(false);
  });

  test("keeping existing groups pins a Telegram group that still followed the default", async ({
    authedPage,
    seeded,
  }) => {
    const group = `/api/groups/${seeded.groupId}/notifications`;
    // Nobody chose for this group, so it follows the default (off) and is muted.
    expect((await (await authedPage.request.get(group)).json()).muted).toBe(true);

    const res = await authedPage.request.patch(SETTINGS, {
      data: { telegramDefault: true, applyToExisting: false },
    });
    expect(res.status(), await res.text()).toBe(200);
    // 只套用到之後的群組: the default is on now, but this group stays as it was.
    expect((await (await authedPage.request.get(group)).json()).muted).toBe(true);
  });

  test("lists the caller's groups only, and mutes them all at once", async ({
    authedPage,
    seeded,
  }) => {
    const list = "/api/me/groups/notifications";
    const { groups } = await (await authedPage.request.get(list)).json();
    const ids = groups.map((g: { id: number }) => g.id);
    expect(ids).toContain(seeded.groupId);
    expect(ids).not.toContain(seeded.foreignGroupId);

    const res = await authedPage.request.patch(list, { data: { muted: false } });
    expect(res.status(), await res.text()).toBe(200);
    expect((await res.json()).groups.every((g: { muted: boolean }) => !g.muted)).toBe(true);

    const all = await (await authedPage.request.patch(list, { data: { muted: true } })).json();
    expect(all.groups.every((g: { muted: boolean }) => g.muted)).toBe(true);
    expect((await authedPage.request.patch(list, { data: {} })).status()).toBe(400);
  });

  test("the page shows the groups once a device is saved, and a switch changes one group", async ({
    authedPage,
    seeded,
  }) => {
    const status = await (await authedPage.request.get("/api/me/push-subscriptions")).json();
    test.skip(!status.configured, "this deployment has no VAPID keys, so the page hides push");

    const endpoint = fakeEndpoint();
    await authedPage.request.post("/api/me/push-subscriptions", {
      data: { endpoint, keys: KEYS },
    });
    try {
      await authedPage.goto("/app/settings/notifications");
      await expect(authedPage.getByText("通知類型")).toBeVisible();
      const toggle = authedPage.getByRole("switch", { name: `推播 ${seeded.groupTitle}` });
      await expect(toggle).not.toBeChecked();
      await toggle.click();
      await expect(toggle).toBeChecked();
      await expect
        .poll(
          async () =>
            (
              await (
                await authedPage.request.get(`/api/groups/${seeded.groupId}/notifications`)
              ).json()
            ).muted,
        )
        .toBe(false);
    } finally {
      await authedPage.request.delete("/api/me/push-subscriptions", { data: { endpoint } });
    }
  });
});
