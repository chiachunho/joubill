import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { GroupCard } from "@/components/mini/GroupCard";
import { MAX_UPLOAD_BYTES } from "@/lib/photo-shrink";
import { fakeRequest, StoreWrapper } from "@/store/test-utils";

afterEach(cleanup);

const AVATARS = { groupPhoto: null, userPhotos: {} };

function renderCard(hasTelegramChat: boolean, extra: Record<string, unknown> = {}) {
  let title = "日本行";
  const request = fakeRequest({
    "/api/groups/7": (init: RequestInit | undefined) => {
      if (init?.method === "PATCH") title = JSON.parse(String(init.body)).title;
      return { id: 7, title, hasTelegramChat };
    },
    "/api/groups/7/avatars": AVATARS,
    ...extra,
  });
  render(
    <StoreWrapper request={request}>
      <GroupCard groupId="7" />
    </StoreWrapper>,
  );
  return request;
}

describe("GroupCard", () => {
  it("offers a web group's name and picture to change", async () => {
    renderCard(false);
    expect(await screen.findByText("日本行")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "編輯群組名稱" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "更換群組頭貼" })).toBeInTheDocument();
  });

  it("only shows a Telegram group's, which are the chat's", async () => {
    renderCard(true);
    expect(await screen.findByText("日本行")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "編輯群組名稱" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "更換群組頭貼" })).not.toBeInTheDocument();
  });

  it("saves a new name and shows it", async () => {
    const request = renderCard(false);
    fireEvent.click(await screen.findByRole("button", { name: "編輯群組名稱" }));
    fireEvent.change(screen.getByRole("textbox", { name: "群組名稱" }), {
      target: { value: "  北海道  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "儲存" }));

    expect(await screen.findByText("北海道")).toBeInTheDocument();
    const patch = request.mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ title: "北海道" });
  });

  it("uploads a picked picture to the group", async () => {
    const request = renderCard(false, {
      "/api/groups/7/photo": { photoUrl: "/api/tg-photo?fileId=x&sig=y" },
    });
    await screen.findByText("日本行");
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], "a.jpg", { type: "image/jpeg" });
    fireEvent.change(screen.getByLabelText("群組頭貼檔案"), { target: { files: [file] } });

    await waitFor(() =>
      expect(
        request.mock.calls.some(
          ([path, init]) =>
            path === "/api/groups/7/photo" &&
            init?.method === "POST" &&
            init.body instanceof FormData,
        ),
      ).toBe(true),
    );
  });

  it("says a picture is too large instead of sending it", async () => {
    const request = renderCard(false);
    await screen.findByText("日本行");
    const file = new File([new Uint8Array(MAX_UPLOAD_BYTES + 1)], "a.jpg", { type: "image/jpeg" });
    fireEvent.change(screen.getByLabelText("群組頭貼檔案"), { target: { files: [file] } });

    expect(await screen.findByText("照片太大，請換小一點的")).toBeInTheDocument();
    expect(request.mock.calls.some(([path]) => path === "/api/groups/7/photo")).toBe(false);
    expect(screen.getByRole("button", { name: "更換群組頭貼" })).toBeEnabled();
  });
});
