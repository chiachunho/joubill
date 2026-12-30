import { expect, test } from "./fixtures";
import { png } from "./helpers";

// Issue #199: Vercel refuses a request body over 4.5 MB before the route runs, so the App
// shrinks a photo first. The upload is answered here: storing one needs a real channel, and the
// limit itself doesn't exist on the local app this suite tests.
test("a receipt photo over the platform's limit is shrunk before it is sent", async ({
  authedPage,
  seeded,
}) => {
  const original = png({ size: 1400, noise: true });
  expect(original.length).toBeGreaterThan(4.5 * 1024 * 1024);

  const sent: Buffer[] = [];
  await authedPage.route("**/api/tg-upload", async (route) => {
    sent.push(route.request().postDataBuffer() ?? Buffer.alloc(0));
    await route.fulfill({ json: { fileId: "e2e-photo", url: "/logo.svg" } });
  });
  await authedPage.goto(`/app/groups/${seeded.groupId}/expenses/new`);
  await expect(authedPage.getByRole("button", { name: "附上收據照片" })).toBeVisible();
  await authedPage
    .locator('input[type="file"]')
    .setInputFiles({ name: "receipt.png", mimeType: "image/png", buffer: original });

  await expect(authedPage.getByRole("img", { name: "收據 1" })).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(sent[0].includes('filename="receipt.jpg"')).toBe(true);
  expect(sent[0].length).toBeLessThan(4.5 * 1024 * 1024);
});
