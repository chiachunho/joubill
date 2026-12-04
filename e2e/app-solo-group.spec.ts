import { randomBytes } from "node:crypto";

import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";
import type { Page } from "@playwright/test";

import * as schema from "../src/db/schema";
import { expect, setSessionCookie, test } from "./fixtures";
import { openAddMember } from "./helpers";
import { formatInviteCode } from "../src/lib/invite";

const CARD = "還沒有其他成員";

/** Creates a web group with the signed-in user as its only member; returns its id. */
async function createSoloGroup(page: Page): Promise<number> {
  const res = await page.request.post("/api/groups", {
    data: { title: `E2E solo ${randomBytes(4).toString("hex")}`, settlementCurrency: "TWD" },
  });
  expect(res.status(), await res.text()).toBe(201);
  const { id } = await res.json();
  return id as number;
}

test.describe("A group with only its creator", () => {
  test("shows the card, and it goes away once a member without an account is added", async ({
    authedPage,
    dbPool,
  }) => {
    const db = drizzle(dbPool, { schema });
    const groupId = await createSoloGroup(authedPage);
    try {
      await authedPage.goto(`/app/groups/${groupId}`);
      await expect(authedPage.getByText(CARD)).toBeVisible();
      await expect(authedPage.getByText("所有帳款已結清")).toHaveCount(0);
      // The invite panel is behind 新增成員 now, not on the card itself.
      await expect(authedPage.getByRole("button", { name: "複製邀請碼" })).toHaveCount(0);

      await openAddMember(authedPage, "新增沒有帳號的成員");
      await authedPage.getByLabel("名字").fill("E2E ghost");
      await authedPage.getByRole("button", { name: "新增", exact: true }).click();

      await expect(authedPage.getByText(CARD)).toHaveCount(0);
      await expect(authedPage.getByText("所有帳款已結清")).toBeVisible();
    } finally {
      // Members without an account are removed with the group (cascade).
      await db.delete(schema.groups).where(eq(schema.groups.id, groupId));
    }
  });

  test("goes away after a second account joins with the invite code", async ({
    authedPage,
    seeded,
    dbPool,
    browser,
    baseURL,
  }) => {
    const db = drizzle(dbPool, { schema });
    const groupId = await createSoloGroup(authedPage);
    try {
      await authedPage.goto(`/app/groups/${groupId}`);
      await expect(authedPage.getByText(CARD)).toBeVisible();

      const { code } = await (await authedPage.request.get(`/api/groups/${groupId}/invite`)).json();
      const token = randomBytes(24).toString("hex");
      await db.insert(schema.sessions).values({
        id: token,
        userId: seeded.outsiderId,
        expiresAt: new Date(Date.now() + 3_600_000),
      });
      const context = await browser.newContext({ baseURL });
      try {
        await setSessionCookie(context, baseURL, token);
        const res = await context.request.post(`/api/invites/${code}/accept`);
        expect(res.ok()).toBe(true);
      } finally {
        await context.close();
      }

      await authedPage.reload();
      await expect(authedPage.getByText("所有帳款已結清")).toBeVisible();
      await expect(authedPage.getByText(CARD)).toHaveCount(0);
    } finally {
      await db.delete(schema.groups).where(eq(schema.groups.id, groupId));
    }
  });

  test("the card's 新增成員 leads to the invite code, which copies", async ({
    authedPage,
    dbPool,
  }) => {
    const db = drizzle(dbPool, { schema });
    const groupId = await createSoloGroup(authedPage);
    try {
      await authedPage.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      const { code } = await (await authedPage.request.get(`/api/groups/${groupId}/invite`)).json();
      const shown = formatInviteCode(code);

      await authedPage.goto(`/app/groups/${groupId}`);
      await openAddMember(authedPage, "用邀請碼邀請");
      await expect(authedPage.getByText(shown)).toBeVisible();
      await expect(authedPage.getByRole("button", { name: "複製網頁連結" })).toBeVisible();
      await expect(authedPage.getByRole("button", { name: "重設邀請碼" })).toBeVisible();

      await authedPage.getByRole("button", { name: "複製邀請碼" }).click();
      await expect(authedPage.getByText("已複製")).toBeVisible();
      expect(await authedPage.evaluate(() => navigator.clipboard.readText())).toBe(shown);
    } finally {
      await db.delete(schema.groups).where(eq(schema.groups.id, groupId));
    }
  });

  test("a group with two members has no card", async ({ authedPage, seeded }) => {
    await authedPage.goto(`/app/groups/${seeded.groupId}`);
    await expect(authedPage.getByText(seeded.expenseDescription)).toBeVisible();
    await expect(authedPage.getByText(CARD)).toHaveCount(0);
  });
});
