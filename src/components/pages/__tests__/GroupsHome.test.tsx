import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GroupsHome } from "@/components/pages/GroupsHome";
import type { Platform } from "@/components/pages/platform";
import { miniPlatform } from "@/components/pages/platform.mini";
import { webPlatform } from "@/components/pages/platform.web";
import { Failure, fakeRequest, StoreWrapper } from "@/store/test-utils";

const mockReplace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace, push: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  mockReplace.mockClear();
  vi.unstubAllGlobals();
});

// jsdom cannot navigate, so stand in for window.location and watch what is assigned to it.
function stubLocation(path: string) {
  const location = { href: path, pathname: path, search: "" };
  vi.stubGlobal("location", location);
  return location;
}

const GROUP = {
  id: 7,
  title: "週末旅行",
  settlementCurrency: "TWD",
  lastActivityAt: "2026-11-01T00:00:00Z",
};

function renderHome(
  platform: Platform,
  me: {
    groups?: unknown[];
    activeGroupId?: number;
    activeExpenseId?: number;
    activeFocus?: "receipts";
    activeInviteCode?: string;
  } = {},
  failure?: Failure,
  balances: Record<number, { amount: number; currency: string }> | Failure = {},
) {
  const request = fakeRequest({
    "/api/me/groups": failure ?? {
      groups: [],
      activeGroupId: null,
      activeExpenseId: null,
      activeSettlementId: null,
      activeInviteCode: null,
      ...me,
    },
    "/api/me/groups/photos": { photos: {} },
    "/api/me/groups/balances": balances instanceof Failure ? balances : { balances },
  });
  const view = render(
    <StoreWrapper request={request}>
      <GroupsHome platform={platform} />
    </StoreWrapper>,
  );
  return Object.assign(view, { request });
}

describe("GroupsHome", () => {
  it.each([miniPlatform, webPlatform])(
    "links each group under the platform's own base path (%#)",
    async (platform) => {
      renderHome(platform, { groups: [GROUP] });
      expect(await screen.findByRole("link", { name: /週末旅行/ })).toHaveAttribute(
        "href",
        `${platform.basePath}/groups/7`,
      );
    },
  );

  it.each([miniPlatform, webPlatform])(
    "tells an empty list about every way to get a group (%#)",
    async (platform) => {
      renderHome(platform, { groups: [] });
      expect(await screen.findByText(/在這裡建立群組，或輸入邀請碼加入/)).toBeInTheDocument();
      expect(screen.getByText(/輸入 \/start/)).toBeInTheDocument();
    },
  );

  it.each([miniPlatform, webPlatform])(
    "offers creating a group and entering a code under the platform's own base path (%#)",
    async (platform) => {
      renderHome(platform, { groups: [GROUP] });
      expect(await screen.findByRole("link", { name: "建立群組" })).toHaveAttribute(
        "href",
        `${platform.basePath}/groups/new`,
      );
      expect(screen.getByRole("link", { name: "輸入邀請碼" })).toHaveAttribute(
        "href",
        `${platform.basePath}/groups/join`,
      );
    },
  );

  it.each([miniPlatform, webPlatform])(
    "opens a Telegram deep link's expense under the platform's own base path (%#)",
    async (platform) => {
      renderHome(platform, { groups: [GROUP], activeGroupId: 7, activeExpenseId: 11 });
      await waitFor(() =>
        expect(mockReplace).toHaveBeenCalledWith(`${platform.basePath}/groups/7/expenses/11/edit`),
      );
    },
  );

  it("opens a receipts deep link at the expense's receipt photos", async () => {
    renderHome(miniPlatform, {
      groups: [GROUP],
      activeGroupId: 7,
      activeExpenseId: 13,
      activeFocus: "receipts",
    });
    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith("/mini/groups/7/expenses/13/edit?focus=receipts"),
    );
  });

  it.each([miniPlatform, webPlatform])(
    "sends a join deep link to the invite preview under the platform's base path (%#)",
    async (platform) => {
      const code = `JOIN${platform.basePath === "/mini" ? "MINI" : "WEBB"}0`;
      renderHome(platform, { activeInviteCode: code });
      await waitFor(() =>
        expect(mockReplace).toHaveBeenCalledWith(`${platform.basePath}/join/${code}`),
      );
    },
  );

  it("redirects to a join link once, then lets the group list show", async () => {
    const code = "ONCEONLY00";
    const first = renderHome(miniPlatform, { activeInviteCode: code, groups: [GROUP] });
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith(`/mini/join/${code}`));
    first.unmount();
    mockReplace.mockClear();

    // 回首頁 from the invite page: the same start param is still in initData.
    renderHome(miniPlatform, { activeInviteCode: code, groups: [GROUP] });
    expect(await screen.findByText(GROUP.title)).toBeInTheDocument();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("redirects to a group deep link once, then lets the group list show", async () => {
    const first = renderHome(miniPlatform, { activeGroupId: 8, groups: [GROUP] });
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/mini/groups/8"));
    first.unmount();
    mockReplace.mockClear();

    // 我的群組 from the group header: the same start param is still in initData.
    renderHome(miniPlatform, { activeGroupId: 8, groups: [GROUP] });
    expect(await screen.findByText(GROUP.title)).toBeInTheDocument();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("shows the Mini App its load error when the session check fails with 401", async () => {
    const location = stubLocation("/mini");
    renderHome(miniPlatform, {}, new Failure(401));
    expect(await screen.findByText("無法載入群組")).toBeInTheDocument();
    // Telegram authenticates the Mini App, so there is no login page to leave for.
    expect(location.href).toBe("/mini");
  });

  it("sends the web to login on a 401, carrying this page, without flashing an error", async () => {
    const location = stubLocation("/app");
    renderHome(webPlatform, {}, new Failure(401));
    await waitFor(() => expect(location.href).toBe("/login?next=%2Fapp"));
    expect(screen.queryByText("無法載入群組")).not.toBeInTheDocument();
  });

  it("shows the viewer's balance in each group, worded like the bot", async () => {
    const other = { ...GROUP, id: 8, title: "露營", lastActivityAt: "2026-11-02T00:00:00Z" };
    const third = { ...GROUP, id: 9, title: "北海道", settlementCurrency: "JPY" };
    renderHome(webPlatform, { groups: [GROUP, other, third] }, undefined, {
      7: { amount: 1250, currency: "TWD" },
      8: { amount: 0, currency: "TWD" },
      9: { amount: -18300, currency: "JPY" },
    });
    const row = (name: RegExp) => screen.findByRole("link", { name });
    expect(within(await row(/週末旅行/)).getByText("應收")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(screen.getByRole("link", { name: /週末旅行/ })).getByText("NT$1,250"),
      ).toBeVisible(),
    );
    expect(within(await row(/露營/)).getByText("已結清")).toBeInTheDocument();
    expect(within(await row(/北海道/)).getByText("應付")).toBeInTheDocument();
    expect(within(await row(/北海道/)).getByText("¥18,300")).toBeInTheDocument();
  });

  it("still lists the groups when the balances fail to load", async () => {
    renderHome(webPlatform, { groups: [GROUP] }, undefined, new Failure(500));
    expect(await screen.findByRole("link", { name: /週末旅行/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("應收")).not.toBeInTheDocument());
  });

  it("lists the most recently changed group first, and by name once switched", async () => {
    const older = { ...GROUP, id: 8, title: "北海道", lastActivityAt: "2026-01-01T00:00:00Z" };
    renderHome(webPlatform, { groups: [older, GROUP] });
    const titles = () =>
      screen.getAllByRole("link", { name: /週末旅行|北海道/ }).map((a) => a.textContent ?? "");
    await screen.findByRole("link", { name: /週末旅行/ });
    expect(titles()[0]).toContain("週末旅行");

    fireEvent.click(screen.getByRole("radio", { name: "名稱" }));
    // 北 (5 strokes) before 週 (12).
    await waitFor(() => expect(titles()[0]).toContain("北海道"));
    expect(screen.getByRole("radio", { name: "名稱" })).toHaveAttribute("aria-checked", "true");
  });

  const askedForBalances = (request: { mock: { calls: unknown[][] } }) =>
    request.mock.calls.some(([path]) => path === "/api/me/groups/balances");

  it("does not ask for balances when a Telegram deep link leaves the page", async () => {
    const { request } = renderHome(miniPlatform, {
      groups: [GROUP],
      activeGroupId: 7,
      activeExpenseId: 12,
    });
    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith("/mini/groups/7/expenses/12/edit"),
    );
    // Let anything queued by the redirect's render settle before checking.
    await new Promise((r) => setTimeout(r, 20));
    expect(askedForBalances(request)).toBe(false);
  });

  it("does not ask for balances when a join link leaves the page", async () => {
    const { request } = renderHome(miniPlatform, { activeInviteCode: "NOBALANCE0" });
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/mini/join/NOBALANCE0"));
    await new Promise((r) => setTimeout(r, 20));
    expect(askedForBalances(request)).toBe(false);
  });

  it("asks for balances in the Mini App once it knows it is staying", async () => {
    renderHome(miniPlatform, { groups: [GROUP] }, undefined, {
      7: { amount: 1250, currency: "TWD" },
    });
    expect(await screen.findByText("應收")).toBeInTheDocument();
  });

  it("shows no balance for a group past the most recently updated ones", async () => {
    const old = { ...GROUP, id: 30, title: "很久以前" };
    renderHome(webPlatform, { groups: [GROUP, old] }, undefined, {
      7: { amount: 1250, currency: "TWD" },
    });
    expect(await screen.findByText("應收")).toBeInTheDocument();
    const row = screen.getByRole("link", { name: /很久以前/ });
    expect(row).not.toHaveTextContent(/應收|應付|已結清/);
  });
});
