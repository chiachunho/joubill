import "@testing-library/jest-dom/vitest";

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GroupDetailPage } from "@/components/pages/GroupDetailPage";
import type { Platform } from "@/components/pages/platform";
import { TooltipProvider } from "@/components/ui/tooltip";
import { expenseFilterKey } from "@/lib/expense-filter";
import { EXPENSE_ONLY_MINE_KEY, EXPENSE_VIEW_MODE_KEY } from "@/lib/expense-view";
import { Failure, fakeRequest, StoreWrapper } from "@/store/test-utils";

// Child components (the delete-request banner) navigate; the list itself doesn't.
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));

// The list's filter is kept per group in sessionStorage.
const FILTER_KEY = expenseFilterKey(7);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

const NO_TOTALS = {
  matched: 0,
  currency: "TWD",
  expenses: null,
  refunds: null,
  settlements: null,
  net: null,
};

const ME = {
  userId: 1,
  groups: [{ id: 7, title: "週末旅行", settlementCurrency: "TWD" }],
};

const EXPENSES = {
  expenses: [
    {
      // No payers at all: the row must still render a placeholder avatar.
      id: 11,
      type: "expense",
      amount: 300,
      currency: "TWD",
      description: "午餐",
      spentAt: "2026-07-10",
      payers: [],
      splits: [],
    },
  ],
  nextCursor: null,
};

// The viewer (userId 1) owes Bob, so the single transfer has the viewer on the `from` side.
const BALANCE = {
  currency: "TWD",
  balances: [
    { userId: 1, amount: -50, firstName: "Alice", lastName: null, username: null },
    { userId: 2, amount: 50, firstName: "Bob", lastName: null, username: null },
  ],
};

const AVATARS = { groupPhoto: null, userPhotos: {} };

function fakePlatform(basePath: "/mini" | "/app"): Platform {
  return {
    basePath,
    rawRequest: vi.fn() as Platform["rawRequest"],
    useSelfPhoto: () => null,
    HeaderLeading: () => <span>leading</span>,
    useBack: () => {},
    BackLink: () => null,
    // Used only by the group list and personal settings bodies.
    HomeHeader: () => null,
    loginPath: null,
    HelpAction: () => null,
    canDownloadExport: false,
    deepLinks: false,
    linkIdentity: null,
    openInBrowser: null,
    inviteHint: () => `hint for ${basePath}`,
    DeviceSettings: () => null,
    GroupPrompt: () => null,
    GroupNotificationSetting: () => null,
    AccountSection: () => null,
  };
}

/** What the page reads, plus whatever else a test wants to answer (or watch). */
function pageRequest(extra: Parameters<typeof fakeRequest>[0] = {}) {
  return fakeRequest({
    "/api/me/groups": ME,
    "/api/groups/7/expenses": EXPENSES,
    // 只看我的 is applied by the server; the sample expense has no payer or split.
    "/api/groups/7/expenses?involves=me": {
      expenses: [],
      nextCursor: null,
      total: 1,
      summary: NO_TOTALS,
    },
    "/api/groups/7/balance": BALANCE,
    "/api/groups/7/avatars": AVATARS,
    ...extra,
  });
}

/** Renders the page and waits for its data: the transfer card is the last thing to appear. */
async function renderPage(platform: Platform, request = pageRequest()) {
  // A thenable already marked fulfilled, so `use(params)` resolves without suspending.
  const params = Object.assign(Promise.resolve({ id: "7" }), {
    status: "fulfilled" as const,
    value: { id: "7" },
  });
  render(
    <TooltipProvider>
      <StoreWrapper request={request}>
        <GroupDetailPage params={params} platform={platform} />
      </StoreWrapper>
    </TooltipProvider>,
  );
  await screen.findByRole("button", { name: "標記已還" });
}

describe("GroupDetailPage: 餘額", () => {
  it("says who receives and who pays, in the settlement currency, without a sign", async () => {
    await renderPage(fakePlatform("/app"), pageRequest());
    const section = screen.getByRole("region", { name: "餘額" });
    expect(within(section).getByText("應收")).toBeInTheDocument();
    expect(within(section).getByText("應付")).toBeInTheDocument();
    expect(within(section).getAllByText("NT$50")).toHaveLength(2);
    expect(within(section).queryByText(/[+-]\s*(NT\$)?50/)).not.toBeInTheDocument();
  });
});

describe("GroupDetailPage: 保留各幣別", () => {
  const withParts = (mode: string) => ({
    currency: "TWD",
    settlementMode: mode,
    balances: [
      {
        ...BALANCE.balances[0],
        byCurrency: [
          { currency: "TWD", amount: -1220 },
          { currency: "JPY", amount: 5500 },
        ],
      },
      {
        ...BALANCE.balances[1],
        byCurrency: [
          { currency: "TWD", amount: 1220 },
          { currency: "JPY", amount: -5500 },
        ],
      },
    ],
  });

  it("lists what each balance is made of, per currency", async () => {
    await renderPage(
      fakePlatform("/app"),
      pageRequest({ "/api/groups/7/balance": withParts("per_currency") }),
    );
    expect(screen.getByText("-NT$1,220 + ¥5,500")).toBeInTheDocument();
    expect(screen.getByText("NT$1,220 - ¥5,500")).toBeInTheDocument();
  });

  it("lists nothing under 合併換算", async () => {
    await renderPage(
      fakePlatform("/app"),
      pageRequest({ "/api/groups/7/balance": withParts("merged") }),
    );
    expect(screen.queryByText(/JPY/)).not.toBeInTheDocument();
  });
});

describe("GroupDetailPage", () => {
  it.each([
    ["/mini", "/app"],
    ["/app", "/mini"],
  ])("links only under the platform's own base path (%s)", async (basePath, otherBasePath) => {
    await renderPage(fakePlatform(basePath as "/mini" | "/app"));

    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href") ?? "");
    const groupHrefs = hrefs.filter((href) => href.includes("/groups/7"));
    expect(groupHrefs.length).toBeGreaterThan(0);
    for (const href of groupHrefs) expect(href.startsWith(`${basePath}/groups/7`)).toBe(true);
    expect(hrefs.some((href) => href.startsWith(otherBasePath))).toBe(false);
  });

  it("renders the platform's header leading control", async () => {
    await renderPage(fakePlatform("/app"));
    expect(screen.getByText("leading")).toBeInTheDocument();
  });

  it("names the viewer 你 in the settle-up confirmation", async () => {
    await renderPage(fakePlatform("/app"));

    fireEvent.click(screen.getByRole("button", { name: "標記已還" }));

    expect(document.body.textContent).toContain("你 → Bob");
  });

  it("shows a placeholder avatar for an expense with no payers", async () => {
    await renderPage(fakePlatform("/mini"));
    expect(screen.getByText("?")).toBeInTheDocument();
  });

  it("settles through the store's request function", async () => {
    const request = pageRequest({ "/api/groups/7/settlements": { id: 99 } });
    await renderPage(fakePlatform("/app"), request);

    fireEvent.click(screen.getByRole("button", { name: "標記已還" }));
    fireEvent.click(screen.getByRole("button", { name: "記一筆還款" }));

    await waitFor(() => {
      const post = request.mock.calls.find(([path]) => path === "/api/groups/7/settlements");
      expect(post).toBeDefined();
      const init = post![1]!;
      expect(init.method).toBe("POST");
      expect(JSON.parse(init.body as string)).toEqual({
        fromUserId: 1,
        toUserId: 2,
        amount: 50,
        currency: "TWD",
      });
    });
  });

  it("re-reads the balance and the list after a settlement is saved", async () => {
    const request = pageRequest({ "/api/groups/7/settlements": { id: 99 } });
    await renderPage(fakePlatform("/app"), request);
    const reads = (path: string) => request.mock.calls.filter(([p]) => p === path).length;
    expect(reads("/api/groups/7/balance")).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "標記已還" }));
    fireEvent.click(screen.getByRole("button", { name: "記一筆還款" }));

    await waitFor(() => expect(reads("/api/groups/7/balance")).toBeGreaterThan(1));
    expect(reads("/api/groups/7/expenses")).toBeGreaterThan(1);
  });

  it("offers 載入更多 only while the expense list has another page", async () => {
    // jsdom has no IntersectionObserver, so the manual button is the fallback.
    await renderPage(fakePlatform("/app"));
    expect(screen.queryByRole("button", { name: "載入更多" })).toBeNull();
    cleanup();

    const more = { ...EXPENSES, nextCursor: "2026-07-10T04:00:00.000000Z_11" };
    const request = pageRequest({
      "/api/groups/7/expenses": more,
      "/api/groups/7/expenses?cursor=2026-07-10T04%3A00%3A00.000000Z_11": {
        expenses: [{ ...EXPENSES.expenses[0], id: 10, description: "早餐" }],
        nextCursor: null,
      },
    });
    await renderPage(fakePlatform("/app"), request);
    fireEvent.click(await screen.findByRole("button", { name: "載入更多" }));

    expect(await screen.findByText("早餐")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "載入更多" })).toBeNull();
  });

  describe("pending group deletion", () => {
    const REQUEST = (requestedBy: number) => ({
      "/api/groups/7/delete-request": {
        request: {
          id: 1,
          requestedBy,
          requestedByName: "Bob",
          createdAt: "2026-10-28T00:00:00Z",
          expiresAt: "2026-10-30T00:00:00Z",
        },
      },
    });

    it("asks another member to approve or reject", async () => {
      await renderPage(fakePlatform("/app"), pageRequest(REQUEST(2)));
      expect(await screen.findByText("Bob 申請刪除此群組")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "同意刪除" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "拒絕" })).toBeInTheDocument();
    });

    it("leaves the requester's own request to the settings page", async () => {
      await renderPage(fakePlatform("/app"), pageRequest(REQUEST(1)));
      expect(screen.queryByText("Bob 申請刪除此群組")).not.toBeInTheDocument();
    });
  });
  describe("a group with only the viewer", () => {
    const ALONE = {
      members: [
        {
          id: 1,
          firstName: "Alice",
          lastName: null,
          username: null,
          status: "active",
          isPlaceholder: false,
        },
      ],
    };
    const WITH_GHOST = {
      members: [
        ...ALONE.members,
        {
          id: 5,
          firstName: "小明",
          lastName: null,
          username: null,
          status: "active",
          isPlaceholder: true,
        },
      ],
    };
    const INVITE = { code: "K7M2QX9PAB", miniLink: null };

    function soloRequest(extra: Parameters<typeof fakeRequest>[0] = {}) {
      return pageRequest({
        "/api/groups/7/balance": { currency: "TWD", balances: [] },
        "/api/groups/7/members": ALONE,
        "/api/groups/7/invite": INVITE,
        ...extra,
      });
    }

    async function renderSolo(platform: Platform, request = soloRequest()) {
      const params = Object.assign(Promise.resolve({ id: "7" }), {
        status: "fulfilled" as const,
        value: { id: "7" },
      });
      render(
        <TooltipProvider>
          <StoreWrapper request={request}>
            <GroupDetailPage params={params} platform={platform} />
          </StoreWrapper>
        </TooltipProvider>,
      );
      await screen.findByText("紀錄 (", { exact: false });
    }

    /** The card's one button, then one of the two ways to add someone. */
    async function openAdd(option: "新增沒有帳號的成員" | "用邀請碼邀請") {
      fireEvent.click(await screen.findByRole("button", { name: "新增成員" }));
      fireEvent.click(await screen.findByRole("button", { name: new RegExp(option) }));
    }

    it("shows the card, with one 新增成員 button, instead of 所有帳款已結清", async () => {
      await renderSolo(
        fakePlatform("/app"),
        soloRequest({ "/api/groups/7/expenses": { expenses: [], nextCursor: null, total: 0 } }),
      );

      expect(await screen.findByText("還沒有其他成員")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "新增成員" })).toBeInTheDocument();
      // The invite panel lives in the dialog now, not on the card.
      expect(screen.queryByText("K7M2Q-X9PAB")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "複製邀請碼" })).not.toBeInTheDocument();
      expect(screen.queryByText("所有帳款已結清")).not.toBeInTheDocument();
      expect(screen.getByText("先加入成員，再記第一筆支出")).toBeInTheDocument();
    });

    it("still shows the card when the group already has expenses", async () => {
      await renderSolo(fakePlatform("/app"));
      expect(await screen.findByText("還沒有其他成員")).toBeInTheDocument();
      expect(screen.getByText("午餐")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /支出/ })).toBeInTheDocument();
    });

    it("has no card, and keeps 所有帳款已結清, once a second member exists", async () => {
      await renderSolo(fakePlatform("/app"), soloRequest({ "/api/groups/7/members": WITH_GHOST }));

      expect(await screen.findByText("所有帳款已結清")).toBeInTheDocument();
      expect(screen.queryByText("還沒有其他成員")).not.toBeInTheDocument();
    });

    it("does not look up members when balances already show someone else", async () => {
      const request = pageRequest();
      await renderPage(fakePlatform("/app"), request);
      expect(request.mock.calls.some(([path]) => path === "/api/groups/7/members")).toBe(false);
      expect(screen.queryByText("還沒有其他成員")).not.toBeInTheDocument();
    });

    it("offers 產生邀請碼 for an old group and never issues one on read", async () => {
      const request = soloRequest({ "/api/groups/7/invite": { code: null, miniLink: null } });
      await renderSolo(fakePlatform("/app"), request);
      await openAdd("用邀請碼邀請");

      expect(await screen.findByRole("button", { name: "產生邀請碼" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^(複製|分享)/ })).not.toBeInTheDocument();
      expect(
        request.mock.calls.some(
          ([path, init]) => path === "/api/groups/7/invite" && init?.method === "POST",
        ),
      ).toBe(false);
    });

    it("shows the code, its copy buttons and 重設邀請碼 once 用邀請碼邀請 is picked", async () => {
      await renderSolo(fakePlatform("/app"));
      await openAdd("用邀請碼邀請");
      expect(await screen.findByText("K7M2Q-X9PAB")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "複製邀請碼" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "重設邀請碼" })).toBeInTheDocument();
    });

    it("shows each platform's own invite hint", async () => {
      await renderSolo(fakePlatform("/mini"));
      await openAdd("用邀請碼邀請");
      expect(await screen.findByText("hint for /mini")).toBeInTheDocument();
      cleanup();
      await renderSolo(fakePlatform("/app"));
      await openAdd("用邀請碼邀請");
      expect(await screen.findByText("hint for /app")).toBeInTheDocument();
      expect(screen.queryByText("hint for /mini")).not.toBeInTheDocument();
    });

    it("counts an inactive member as a member: no card, because they can be switched back on", async () => {
      const inactive = {
        members: [
          { ...WITH_GHOST.members[1], status: "inactive", isPlaceholder: false },
          ...ALONE.members,
        ],
      };
      await renderSolo(fakePlatform("/app"), soloRequest({ "/api/groups/7/members": inactive }));

      expect(await screen.findByText("所有帳款已結清")).toBeInTheDocument();
      expect(screen.queryByText("還沒有其他成員")).not.toBeInTheDocument();
    });

    it("makes the card disappear right after a member without an account is added", async () => {
      let members = ALONE;
      const request = soloRequest({
        "/api/groups/7/members": () => members,
        "/api/groups/7/members/placeholder": (init) => {
          expect(JSON.parse(init!.body as string)).toEqual({ firstName: "小明" });
          members = WITH_GHOST;
          return { id: 5 };
        },
      });
      await renderSolo(fakePlatform("/app"), request);

      await openAdd("新增沒有帳號的成員");
      fireEvent.change(screen.getByLabelText("名字"), { target: { value: "小明" } });
      fireEvent.click(screen.getByRole("button", { name: "新增" }));

      await waitFor(() => expect(screen.queryByText("還沒有其他成員")).not.toBeInTheDocument());
      expect(await screen.findByText("所有帳款已結清")).toBeInTheDocument();
    });

    it("shows the server's error when the name is taken", async () => {
      const request = soloRequest({
        "/api/groups/7/members/placeholder": new Failure(409, { error: "名字已被群組成員使用" }),
      });
      await renderSolo(fakePlatform("/app"), request);

      await openAdd("新增沒有帳號的成員");
      fireEvent.change(screen.getByLabelText("名字"), { target: { value: "小明" } });
      fireEvent.click(screen.getByRole("button", { name: "新增" }));

      expect(await screen.findByText("名字已被群組成員使用")).toBeInTheDocument();
      expect(screen.getByText("還沒有其他成員")).toBeInTheDocument();
    });

    it.each(["/mini", "/app"] as const)("links to settings under %s", async (basePath) => {
      await renderSolo(fakePlatform(basePath));
      const link = await screen.findByRole("link", { name: /到群組設定/ });
      expect(link).toHaveAttribute("href", `${basePath}/groups/7/settings`);
    });
  });

  // The "only mine" filter is the one preference with a visible effect that doesn't depend on
  // styling: the server answers it with no records, since the sample has no payer or split.
  describe("the 只看我的 preference", () => {
    const NOT_MINE = "沒有和你有關的紀錄";

    it("is restored from storage and saved when toggled", async () => {
      localStorage.setItem(EXPENSE_ONLY_MINE_KEY, "1");
      await renderPage(fakePlatform("/app"));
      expect(await screen.findByText(NOT_MINE)).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "只看我的" }));

      await waitFor(() => expect(screen.queryByText(NOT_MINE)).not.toBeInTheDocument());
      expect(localStorage.getItem(EXPENSE_ONLY_MINE_KEY)).toBe("0");
    });

    it("still toggles when storage refuses the write", async () => {
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("quota", "QuotaExceededError");
      });
      await renderPage(fakePlatform("/app"));

      fireEvent.click(screen.getByRole("button", { name: "只看我的" }));
      expect(await screen.findByText(NOT_MINE)).toBeInTheDocument();

      // Storage works again: the next toggle persists, and the in-memory copy stops overriding.
      vi.restoreAllMocks();
      fireEvent.click(screen.getByRole("button", { name: "只看我的" }));
      await waitFor(() => expect(screen.queryByText(NOT_MINE)).not.toBeInTheDocument());
      expect(localStorage.getItem(EXPENSE_ONLY_MINE_KEY)).toBe("0");
    });

    it("takes another tab's change over the copy kept after a refused write", async () => {
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("quota", "QuotaExceededError");
      });
      await renderPage(fakePlatform("/app"));
      fireEvent.click(screen.getByRole("button", { name: "只看我的" }));
      expect(await screen.findByText(NOT_MINE)).toBeInTheDocument();

      // Another tab turns the filter off; storage works there, and that value is newer.
      vi.restoreAllMocks();
      localStorage.setItem(EXPENSE_ONLY_MINE_KEY, "0");
      act(() => {
        window.dispatchEvent(new StorageEvent("storage", { key: EXPENSE_ONLY_MINE_KEY }));
      });

      await waitFor(() => expect(screen.queryByText(NOT_MINE)).not.toBeInTheDocument());
    });

    it("keeps 已封存的帳 under an empty ledger", async () => {
      localStorage.setItem(EXPENSE_ONLY_MINE_KEY, "1");
      const empty = { expenses: [], nextCursor: null, total: 0, summary: NO_TOTALS };
      await renderPage(
        fakePlatform("/app"),
        pageRequest({
          "/api/groups/7/expenses?involves=me": empty,
          "/api/groups/7/archives": { archives: [{ id: 3 }] },
        }),
      );
      expect(await screen.findByRole("link", { name: "已封存的帳" })).toHaveAttribute(
        "href",
        "/app/groups/7/archives",
      );
    });

    it("adds no totals line on its own", async () => {
      localStorage.setItem(EXPENSE_ONLY_MINE_KEY, "1");
      await renderPage(fakePlatform("/app"));
      await screen.findByRole("button", { name: /只看我的/, pressed: true });
      expect(screen.queryByText(/符合/)).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "清除篩選" })).not.toBeInTheDocument();
    });
  });

  describe("the date", () => {
    it("dates every record beside its amount", async () => {
      const request = pageRequest({
        "/api/groups/7/expenses": {
          nextCursor: null,
          expenses: [
            { ...EXPENSES.expenses[0], id: 1, description: "晚餐" },
            { ...EXPENSES.expenses[0], id: 2, description: "午餐" },
            { ...EXPENSES.expenses[0], id: 3, description: "早餐", spentAt: "2026-07-09" },
          ],
        },
      });
      await renderPage(fakePlatform("/app"), request);
      expect(screen.getAllByText("10 日")).toHaveLength(2);
      expect(screen.getAllByText("9 日")).toHaveLength(1);
    });

    it("splits a month with a busy day into days, without repeating the day", async () => {
      const busy = Array.from({ length: 7 }, (_, i) => ({
        ...EXPENSES.expenses[0],
        id: 100 + i,
        description: `第 ${i} 筆`,
        spentAt: i < 6 ? "2026-07-10" : "2026-07-09",
      }));
      const request = pageRequest({
        "/api/groups/7/expenses": { nextCursor: null, expenses: busy },
      });
      await renderPage(fakePlatform("/app"), request);
      expect(screen.getByText("2026/07/10")).toBeInTheDocument();
      expect(screen.getByText("2026/07/09")).toBeInTheDocument();
      expect(screen.queryByText("2026/07")).not.toBeInTheDocument();
      expect(screen.queryByText("10 日")).not.toBeInTheDocument();
    });
  });

  describe("the filter", () => {
    const FILTERED = {
      expenses: [{ ...EXPENSES.expenses[0], currency: "JPY", amount: 1000 }],
      nextCursor: null,
      total: 5,
      summary: {
        matched: 1,
        currency: "TWD",
        expenses: { converted: 213.4, byCurrency: [{ currency: "JPY", amount: 1000 }] },
        refunds: null,
        settlements: null,
        net: { converted: -53.35, byCurrency: [{ currency: "JPY", amount: -250 }] },
      },
    };

    it("asks the server with the stored filter and shows it as removable chips", async () => {
      sessionStorage.setItem(FILTER_KEY, "currency=JPY&note=yes");
      await renderPage(
        fakePlatform("/app"),
        pageRequest({ "/api/groups/7/expenses?currency=JPY&note=yes": FILTERED }),
      );
      expect(screen.getByText(/符合/)).toHaveTextContent("符合 1 筆 · 支出合計 NT$213.40");
      // The header still counts the whole group.
      expect(screen.getByText("紀錄 (5)")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "移除篩選：JPY" }));
      expect(sessionStorage.getItem(FILTER_KEY)).toBe("note=yes");

      fireEvent.click(screen.getByRole("button", { name: "清除篩選" }));
      expect(sessionStorage.getItem(FILTER_KEY)).toBe("");
    });

    it("totals the viewer's net under 淨額", async () => {
      localStorage.setItem(EXPENSE_VIEW_MODE_KEY, "balance");
      sessionStorage.setItem(FILTER_KEY, "currency=JPY&note=yes");
      await renderPage(
        fakePlatform("/app"),
        pageRequest({ "/api/groups/7/expenses?currency=JPY&note=yes": FILTERED }),
      );
      expect(screen.getByText(/符合/)).toHaveTextContent("符合 1 筆 · 淨額合計 -NT$53.35");
    });

    it("applies what the panel picked, counted with 只看我的", async () => {
      localStorage.setItem(EXPENSE_ONLY_MINE_KEY, "1");
      const facets = {
        matched: 4,
        currenciesUsed: ["JPY", "TWD"],
        date: { all: 4, this_month: 2, last_month: 0 },
        payer: { "1": 3 },
        sharer: { "1": 4 },
        currency: { JPY: 3, TWD: 1 },
        type: { expense: 4, settlement: 0, refund: 0 },
        note: { all: 4, yes: 1, no: 3 },
      };
      await renderPage(
        fakePlatform("/app"),
        pageRequest({
          "/api/groups/7/members": {
            members: [
              {
                id: 1,
                displayName: null,
                firstName: "Alice",
                lastName: null,
                username: null,
                status: "active",
                isPlaceholder: false,
              },
            ],
          },
          "/api/groups/7/expenses/facets?involves=me": facets,
          "/api/groups/7/expenses/facets?currency=JPY&involves=me": { ...facets, matched: 3 },
        }),
      );

      fireEvent.click(screen.getByRole("button", { name: "篩選" }));
      fireEvent.click(await screen.findByRole("button", { name: /^JPY/ }));
      const show = await screen.findByRole("button", { name: "顯示 3 筆" });
      fireEvent.click(show);
      // Stored without 只看我的, which keeps its own setting.
      expect(sessionStorage.getItem(FILTER_KEY)).toBe("currency=JPY");
      expect(localStorage.getItem(FILTER_KEY)).toBeNull();
    });

    it("says nothing matched and offers to clear", async () => {
      sessionStorage.setItem(FILTER_KEY, "type=refund");
      await renderPage(
        fakePlatform("/app"),
        pageRequest({
          "/api/groups/7/expenses?type=refund": {
            expenses: [],
            nextCursor: null,
            total: 5,
            summary: NO_TOTALS,
          },
        }),
      );
      expect(screen.getByText("沒有符合這些條件的紀錄")).toBeInTheDocument();
      expect(screen.getAllByRole("button", { name: "清除篩選" }).length).toBeGreaterThan(0);
    });
  });
});
