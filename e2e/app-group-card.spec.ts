import { randomBytes } from "node:crypto";

import type { Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import * as schema from "../src/db/schema";
import { expect, test } from "./fixtures";
import { auditActions, png } from "./helpers";

// Issue #195: the top of 群組設定 shows the group's picture and name. A web group's can be
// changed there; a Telegram group's are the chat's and are only shown.

async function createWebGroup(page: Page): Promise<{ id: number; title: string }> {
  const title = `E2E card ${randomBytes(4).toString("hex")}`;
  const res = await page.request.post("/api/groups", {
    data: { title, settlementCurrency: "TWD" },
  });
  expect(res.status(), await res.text()).toBe(201);
  return { id: ((await res.json()) as { id: number }).id, title };
}

test.describe("Group settings card", () => {
  test("renames a web group, and the change is logged", async ({ authedPage, dbPool }) => {
    const db = drizzle(dbPool, { schema });
    const group = await createWebGroup(authedPage);
    try {
      await authedPage.goto(`/app/groups/${group.id}/settings`);
      await expect(authedPage.getByText(group.title)).toBeVisible();

      await authedPage.getByRole("button", { name: "編輯群組名稱" }).click();
      const renamed = `${group.title} 改`;
      await authedPage.getByRole("textbox", { name: "群組名稱" }).fill(renamed);
      await authedPage.getByRole("dialog").getByRole("button", { name: "儲存" }).click();

      await expect(authedPage.getByText(renamed)).toBeVisible();
      const [row] = await db.select().from(schema.groups).where(eq(schema.groups.id, group.id));
      expect(row.title).toBe(renamed);
      expect(await auditActions(dbPool, group.id)).toContain("group_renamed");

      await authedPage.goto(`/app/groups/${group.id}/activity`);
      await expect(
        authedPage.getByText(`把群組名稱從「${group.title}」改成「${renamed}」`),
      ).toBeVisible();
    } finally {
      await db.delete(schema.groups).where(eq(schema.groups.id, group.id));
    }
  });

  test("a Telegram group's name and picture are only shown, and the API refuses both", async ({
    authedPage,
    seeded,
    dbPool,
  }) => {
    await authedPage.goto(`/app/groups/${seeded.groupId}/settings`);
    await expect(authedPage.getByText(seeded.groupTitle)).toBeVisible();
    await expect(authedPage.getByRole("button", { name: "編輯群組名稱" })).toHaveCount(0);
    await expect(authedPage.getByRole("button", { name: "更換群組頭貼" })).toHaveCount(0);

    const { request } = authedPage;
    const rename = await request.patch(`/api/groups/${seeded.groupId}`, {
      data: { title: "nope" },
    });
    expect(rename.status()).toBe(409);
    const photo = await request.post(`/api/groups/${seeded.groupId}/photo`, {
      multipart: { file: { name: "a.png", mimeType: "image/png", buffer: png() } },
    });
    expect(photo.status()).toBe(409);

    const db = drizzle(dbPool, { schema });
    const [row] = await db.select().from(schema.groups).where(eq(schema.groups.id, seeded.groupId));
    expect(row.title).toBe(seeded.groupTitle);
    expect(row.photoFileId).toBeNull();
  });

  test("refuses a file that isn't an image, and a name that is blank", async ({
    authedPage,
    dbPool,
  }) => {
    const db = drizzle(dbPool, { schema });
    const group = await createWebGroup(authedPage);
    try {
      const { request } = authedPage;
      const photo = await request.post(`/api/groups/${group.id}/photo`, {
        multipart: {
          file: { name: "a.png", mimeType: "image/png", buffer: Buffer.from("not an image") },
        },
      });
      expect(photo.status()).toBe(400);
      const rename = await request.patch(`/api/groups/${group.id}`, { data: { title: "   " } });
      expect(rename.status()).toBe(400);
      const logged = await auditActions(dbPool, group.id);
      expect(logged).not.toContain("group_renamed");
      expect(logged).not.toContain("group_photo_changed");
    } finally {
      await db.delete(schema.groups).where(eq(schema.groups.id, group.id));
    }
  });

  test("changes a web group's picture", async ({ authedPage, dbPool }) => {
    // The picture is posted to the storage channel, which needs a real bot and channel.
    test.skip(
      !process.env.E2E_TELEGRAM_STORAGE_CHAT_ID,
      "E2E_TELEGRAM_STORAGE_CHAT_ID is not set: the app can't store a photo",
    );
    const db = drizzle(dbPool, { schema });
    const group = await createWebGroup(authedPage);
    try {
      await authedPage.goto(`/app/groups/${group.id}/settings`);
      await authedPage.getByLabel("群組頭貼檔案").setInputFiles({
        name: "group.png",
        mimeType: "image/png",
        buffer: png(),
      });

      await expect
        .poll(async () => {
          const [row] = await db.select().from(schema.groups).where(eq(schema.groups.id, group.id));
          return row.photoFileId;
        })
        .not.toBeNull();
      await expect(
        authedPage.getByRole("button", { name: "更換群組頭貼" }).locator("img"),
      ).toHaveAttribute("src", /\/api\/tg-photo\?fileId=/);
      expect(await auditActions(dbPool, group.id)).toContain("group_photo_changed");
    } finally {
      await db.delete(schema.groups).where(eq(schema.groups.id, group.id));
    }
  });
});
