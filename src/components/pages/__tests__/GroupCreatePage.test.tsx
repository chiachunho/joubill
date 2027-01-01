import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GroupCreatePage } from "@/components/pages/GroupCreatePage";
import { webPlatform } from "@/components/pages/platform.web";
import { Failure, fakeRequest, StoreWrapper } from "@/store/test-utils";

const mockReplace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace, push: vi.fn() }),
}));

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  mockReplace.mockClear();
  vi.unstubAllGlobals();
});

function renderCreate(answer: object = { id: 9 }) {
  const request = fakeRequest({ "/api/groups": answer });
  render(
    <StoreWrapper request={request}>
      <GroupCreatePage platform={webPlatform} />
    </StoreWrapper>,
  );
  fireEvent.change(screen.getByPlaceholderText("例如：東京旅行"), {
    target: { value: "東京旅行" },
  });
  return request;
}

const input = () => screen.getByRole("textbox", { name: "成員名字" });
const type = (value: string) => fireEvent.change(input(), { target: { value } });
const create = () => fireEvent.click(screen.getByRole("button", { name: "建立群組" }));
const sentNames = (request: ReturnType<typeof fakeRequest>) =>
  JSON.parse(String(request.mock.calls[0][1]?.body)).memberNames;

describe("GroupCreatePage members", () => {
  it("adds a name on each Enter without creating the group, and sends them all", async () => {
    const request = renderCreate();
    type("阿華");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(input()).toHaveValue("");
    type("Kelly、大文");
    fireEvent.keyDown(input(), { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "移除 Kelly" }));
    expect(request).not.toHaveBeenCalled();

    create();
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/app/groups/9"));
    expect(sentNames(request)).toEqual(["阿華", "大文"]);
  });

  it("counts a name that was typed but not added", async () => {
    const request = renderCreate();
    type("阿華");
    create();
    await waitFor(() => expect(mockReplace).toHaveBeenCalled());
    expect(sentNames(request)).toEqual(["阿華"]);
  });

  it("creates a group with nobody else", async () => {
    const request = renderCreate();
    create();
    await waitFor(() => expect(mockReplace).toHaveBeenCalled());
    expect(sentNames(request)).toEqual([]);
  });

  it("leaves the Enter that picks a Chinese candidate to the input method", () => {
    renderCreate();
    type("阿華");
    fireEvent.keyDown(input(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(input(), { key: "Enter", keyCode: 229 });
    expect(input()).toHaveValue("阿華");
  });

  it("splits a list pasted on several lines", () => {
    renderCreate();
    fireEvent.paste(input(), { clipboardData: { getData: () => "阿華\nKelly\n" } });
    fireEvent.click(screen.getByRole("button", { name: "加入名單" }));
    expect(screen.getByRole("button", { name: "移除 阿華" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "移除 Kelly" })).toBeInTheDocument();
  });

  it("replaces the selected text when a list on several lines is pasted over it", () => {
    renderCreate();
    type("小明");
    (input() as HTMLInputElement).setSelectionRange(0, 2);
    fireEvent.paste(input(), { clipboardData: { getData: () => "阿華\nKelly" } });
    expect(input()).toHaveValue("阿華、Kelly");
  });

  it("says which name is repeated and doesn't create the group", () => {
    const request = renderCreate();
    type("阿華");
    fireEvent.keyDown(input(), { key: "Enter" });
    type("阿華");
    create();
    expect(screen.getByText("「阿華」已經在名單裡")).toBeInTheDocument();
    expect(request).not.toHaveBeenCalled();
  });

  it("shows the server's refusal and keeps the names", async () => {
    renderCreate(new Failure(409, { error: "「小明」和你的名字相同" }));
    type("小明");
    create();
    expect(await screen.findByText("「小明」和你的名字相同")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "移除 小明" })).toBeInTheDocument();
  });
});
