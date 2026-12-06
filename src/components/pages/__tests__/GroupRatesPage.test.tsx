import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GroupRatesPage } from "@/components/pages/GroupRatesPage";
import type { Platform } from "@/components/pages/platform";
import { Failure, fakeRequest, StoreWrapper } from "@/store/test-utils";

const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, push: vi.fn() }) }));

beforeEach(() => replace.mockClear());
afterEach(cleanup);

const platform = {
  basePath: "/app",
  HelpAction: ({ path, children }: { path: string; children: React.ReactNode }) => (
    <a href={path}>{children}</a>
  ),
  useBack: () => {},
  BackLink: ({ href }: { href: string }) => <a href={href}>返回</a>,
} as unknown as Platform;

const params = Object.assign(Promise.resolve({ id: "7" }), {
  status: "fulfilled" as const,
  value: { id: "7" },
});

const SETTINGS = { settlementCurrency: "TWD", timezone: "Asia/Taipei" };
const JPY = { id: 1, base: "JPY", quote: "TWD", rate: 0.22, updatedAt: "2026-01-01T00:00:00Z" };
const KRW = { id: 2, base: "KRW", quote: "TWD", rate: 0.024, updatedAt: "2026-01-01T00:00:00Z" };

function effective(marketRate: number, affected = 0, pinned = 0) {
  return {
    rate: marketRate,
    source: "market",
    marketRate,
    affectedExpenses: affected,
    affectedSettlements: 0,
    pinnedRecords: pinned,
  };
}

function renderPage(
  rates: object[],
  extra: Record<string, unknown> = {},
): ReturnType<typeof fakeRequest> {
  const request = fakeRequest({
    "/api/groups/7/settings": SETTINGS,
    "/api/groups/7/rates": (init: RequestInit | undefined) =>
      init?.method && init.method !== "GET" ? { ok: true } : { settlementCurrency: "TWD", rates },
    "/api/groups/7/rates/effective?base=JPY&quote=TWD": effective(0.2087),
    "/api/groups/7/rates/effective?base=KRW&quote=TWD": effective(0.023),
    "/api/groups/7/rates/effective?base=JPY&counts=1": effective(0.2087),
    "/api/groups/7/rates/effective?base=KRW&counts=1": effective(0.023),
    ...extra,
  });
  render(
    <StoreWrapper request={request}>
      <GroupRatesPage params={params} platform={platform} />
    </StoreWrapper>,
  );
  return request;
}

// The balance preview is a POST that writes nothing.
const writes = (request: ReturnType<typeof fakeRequest>) =>
  request.mock.calls
    .filter(
      ([path, init]) =>
        init?.method && init.method !== "GET" && !String(path).endsWith("/settings/preview"),
    )
    .map(([path, init]) => [init?.method, path, init?.body ? JSON.parse(String(init.body)) : null]);

describe("GroupRatesPage", () => {
  it("explains the market-rate fallback when the group has no custom rate", async () => {
    renderPage([]);
    expect(
      await screen.findByText("未設定：每筆紀錄依它的日期，用當天市場匯率換算"),
    ).toBeInTheDocument();
    expect(screen.getByText("自訂匯率（換成 TWD）")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "儲存" })).toBeDisabled();
  });

  it("saves an edited rate in place, without a box when no old record is affected", async () => {
    const request = renderPage([JPY]);
    const field = await screen.findByRole("textbox", { name: "1 JPY 換多少 TWD" });
    expect(field).toHaveValue("0.22");

    fireEvent.change(field, { target: { value: "0.23" } });
    const save = screen.getByRole("button", { name: "儲存" });
    await waitFor(() => expect(save).toBeEnabled());
    expect(screen.queryByText("舊紀錄要用哪個匯率")).not.toBeInTheDocument();

    fireEvent.click(save);
    await waitFor(() =>
      expect(writes(request)).toEqual([
        [
          "PUT",
          "/api/groups/7/rates",
          { base: "JPY", quote: "TWD", rate: 0.23, followers: "change", pinned: "keep" },
        ],
      ]),
    );
  });

  it("stays on the page with the draft when the save fails", async () => {
    renderPage([JPY], {
      "/api/groups/7/rates": (init: RequestInit | undefined) => {
        if (init?.method === "PUT") return new Failure(500);
        return { settlementCurrency: "TWD", rates: [JPY] };
      },
    });
    const field = await screen.findByRole("textbox", { name: "1 JPY 換多少 TWD" });
    fireEvent.change(field, { target: { value: "0.23" } });
    const save = screen.getByRole("button", { name: "儲存" });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);

    // A failed save keeps the draft on screen for a retry.
    expect(await screen.findByText(/儲存失敗|500/)).toBeInTheDocument();
    expect(field).toHaveValue("0.23");
    expect(replace).not.toHaveBeenCalled();
  });

  it("goes to the group page after a successful save", async () => {
    renderPage([JPY]);
    fireEvent.change(await screen.findByRole("textbox", { name: "1 JPY 換多少 TWD" }), {
      target: { value: "0.23" },
    });
    const save = screen.getByRole("button", { name: "儲存" });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/app/groups/7"));
  });

  it("fills an emptied field back with today's market rate when it is left", async () => {
    renderPage([JPY]);
    const field = await screen.findByRole("textbox", { name: "1 JPY 換多少 TWD" });
    fireEvent.change(field, { target: { value: "" } });
    await waitFor(() => expect(field).toHaveAttribute("placeholder", "0.2087"));

    fireEvent.blur(field);
    expect(field).toHaveValue("0.2087");
    // Filling it back is a change like any other.
    await waitFor(() => expect(screen.getByRole("button", { name: "儲存" })).toBeEnabled());
  });

  it("asks about each group of old records, keeping both until another choice is picked", async () => {
    const request = renderPage([JPY, KRW], {
      "/api/groups/7/rates/effective?base=JPY&counts=1": effective(0.2087, 9, 3),
      "/api/groups/7/rates/effective?base=KRW&counts=1": effective(0.023, 2),
    });
    fireEvent.change(await screen.findByRole("textbox", { name: "1 JPY 換多少 TWD" }), {
      target: { value: "0.23" },
    });
    fireEvent.click(screen.getByRole("button", { name: "刪除 KRW 自訂匯率" }));

    expect(await screen.findByText("舊紀錄要用哪個匯率")).toBeInTheDocument();
    // JPY has both groups; KRW only records without a rate of their own.
    const jpy = await screen.findByRole("group", { name: "JPY 0.22 → 0.23" });
    const jpyFollowers = within(jpy).getByRole("group", { name: /^跟著群組匯率的\s*9 筆/ });
    const jpyPinned = within(jpy).getByRole("group", { name: /^自己填過匯率的\s*3 筆/ });
    expect(within(jpyFollowers).getByRole("radio", { name: /^不變，固定在 0.22/ })).toBeChecked();
    expect(within(jpyFollowers).getByRole("radio", { name: /^改用 0.23/ })).not.toBeChecked();
    expect(within(jpyPinned).getByRole("radio", { name: /^不變，照紀錄上的匯率/ })).toBeChecked();
    const krw = screen.getByRole("group", { name: "KRW 刪除自訂匯率 0.024" });
    expect(within(krw).getByRole("radio", { name: /^不變，固定在 0.024/ })).toBeChecked();
    expect(within(krw).getByRole("radio", { name: /^改用當天市場匯率/ })).not.toBeChecked();
    expect(within(krw).queryByRole("group", { name: /^自己填過匯率的/ })).not.toBeInTheDocument();

    // The records without a rate keep theirs while the ones typed in follow the new rate.
    fireEvent.click(within(jpyPinned).getByRole("radio", { name: /^改用 0.23/ }));

    fireEvent.click(screen.getByRole("button", { name: "儲存" }));
    await waitFor(() =>
      expect(writes(request)).toEqual([
        [
          "PUT",
          "/api/groups/7/rates",
          { base: "JPY", quote: "TWD", rate: 0.23, followers: "keep", pinned: "change" },
        ],
        ["DELETE", "/api/groups/7/rates?base=KRW&quote=TWD&followers=keep&pinned=keep", null],
      ]),
    );
  });

  it("asks only about the records with their own rate when every old record has one", async () => {
    const request = renderPage([JPY], {
      "/api/groups/7/rates/effective?base=JPY&counts=1": effective(0.2087, 0, 3),
    });
    fireEvent.change(await screen.findByRole("textbox", { name: "1 JPY 換多少 TWD" }), {
      target: { value: "0.23" },
    });
    const jpy = await screen.findByRole("group", { name: "JPY 0.22 → 0.23" });
    expect(within(jpy).queryByRole("group", { name: /^跟著群組匯率的/ })).not.toBeInTheDocument();
    fireEvent.click(within(jpy).getByRole("radio", { name: /^改用 0.23/ }));
    fireEvent.click(screen.getByRole("button", { name: "儲存" }));
    await waitFor(() =>
      expect(writes(request)).toEqual([
        [
          "PUT",
          "/api/groups/7/rates",
          { base: "JPY", quote: "TWD", rate: 0.23, followers: "change", pinned: "change" },
        ],
      ]),
    );
  });

  it("strikes a deleted rate through until saved, and 復原 brings it back", async () => {
    const request = renderPage([JPY]);
    fireEvent.click(await screen.findByRole("button", { name: "刪除 JPY 自訂匯率" }));

    // The rate stays on screen, struck through and not editable.
    expect(screen.getByRole("textbox", { name: "1 JPY 換多少 TWD" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "1 JPY 換多少 TWD" })).toHaveValue("0.22");
    expect(screen.queryByRole("button", { name: "刪除 JPY 自訂匯率" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "復原 JPY 自訂匯率" }));

    expect(screen.getByRole("textbox", { name: "1 JPY 換多少 TWD" })).toBeEnabled();
    expect(screen.getByRole("textbox", { name: "1 JPY 換多少 TWD" })).toHaveValue("0.22");
    expect(screen.getByRole("button", { name: "儲存" })).toBeDisabled();
    expect(writes(request)).toEqual([]);
  });
});

describe("GroupRatesPage: the settlement currency's advice", () => {
  it("says what the settlement currency is for", async () => {
    renderPage([]);
    expect(await screen.findByText("大家最後用來還錢的貨幣")).toBeInTheDocument();
    expect(screen.getByText("決定 /add 記在哪一天")).toBeInTheDocument();
  });
});

const MEMBERS = {
  members: [
    {
      id: 1,
      displayName: "小明",
      firstName: "小明",
      lastName: null,
      username: null,
      status: "active",
      isPlaceholder: false,
    },
    {
      id: 2,
      displayName: "小華",
      firstName: "小華",
      lastName: null,
      username: null,
      status: "active",
      isPlaceholder: false,
    },
  ],
};

const PREVIEW = {
  from: { settlementCurrency: "TWD", settlementMode: "merged" },
  to: { settlementCurrency: "TWD", settlementMode: "per_currency" },
  balances: [
    { userId: 1, before: 2400, after: 2300 },
    { userId: 2, before: -2400, after: -2300 },
  ],
  newRates: [{ base: "JPY", quote: "TWD", rate: 0.2087 }],
  unavailableRates: [],
  pins: { before: 1, after: 0 },
};

describe("GroupRatesPage: 結算方式", () => {
  it("marks the saved mode and switches the tile on a tap", async () => {
    renderPage([]);
    const merged = await screen.findByRole("radio", { name: /合併換算/ });
    const kept = screen.getByRole("radio", { name: /保留各幣別/ });
    expect(merged).toHaveAttribute("aria-checked", "true");
    expect(kept).toHaveAttribute("aria-checked", "false");

    fireEvent.click(kept);
    expect(kept).toHaveAttribute("aria-checked", "true");
    expect(merged).toHaveAttribute("aria-checked", "false");
  });

  it("moves the choice with the arrow keys, one Tab stop for the group", async () => {
    renderPage([], {
      "/api/groups/7/settings/preview": PREVIEW,
      "/api/groups/7/members": MEMBERS,
    });
    const merged = await screen.findByRole("radio", { name: /合併換算/ });
    const kept = screen.getByRole("radio", { name: /保留各幣別/ });
    expect(merged).toHaveAttribute("tabindex", "0");
    expect(kept).toHaveAttribute("tabindex", "-1");

    fireEvent.keyDown(merged, { key: "ArrowRight" });
    expect(kept).toHaveAttribute("aria-checked", "true");
    expect(kept).toHaveFocus();
  });

  it("shows each balance before and after, adds the currency in use, and saves them together", async () => {
    const request = renderPage([], {
      "/api/groups/7/settings/preview": PREVIEW,
      "/api/groups/7/members": MEMBERS,
    });
    expect(screen.queryByText(/儲存後，餘額會這樣變/)).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("radio", { name: /保留各幣別/ }));

    expect(await screen.findByText("儲存後，餘額會這樣變（TWD）")).toBeInTheDocument();
    expect(await screen.findByText("小明")).toBeInTheDocument();
    expect(screen.getByText("+2,400 TWD")).toBeInTheDocument();
    expect(screen.getByText("+2,300 TWD")).toBeInTheDocument();

    // JPY is in use with no rate: a row is added, empty, with today's market rate shown.
    const field = await screen.findByRole("textbox", { name: "1 JPY 換多少 TWD" });
    expect(field).toHaveValue("");
    await waitFor(() => expect(field).toHaveAttribute("placeholder", "0.2087"));

    const save = screen.getByRole("button", { name: "儲存" });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    // Left empty, the rate is the server's to fill; only the mode is sent.
    await waitFor(() =>
      expect(writes(request)).toContainEqual([
        "PATCH",
        "/api/groups/7/settings",
        { settlementMode: "per_currency" },
      ]),
    );
    expect(writes(request).filter(([m]) => m === "PUT")).toEqual([]);
  });

  it("still lets the switch be saved when the preview fails", async () => {
    const request = renderPage([], {
      "/api/groups/7/settings/preview": new Failure(502),
      "/api/groups/7/members": MEMBERS,
    });
    fireEvent.click(await screen.findByRole("radio", { name: /保留各幣別/ }));
    expect(await screen.findByText(/無法預覽餘額變化/)).toBeInTheDocument();
    const save = screen.getByRole("button", { name: "儲存" });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() =>
      expect(writes(request)).toContainEqual([
        "PATCH",
        "/api/groups/7/settings",
        { settlementMode: "per_currency" },
      ]),
    );
  });

  it("brings back a struck rate whose currency has records when 保留各幣別 is picked", async () => {
    renderPage([JPY], {
      "/api/groups/7/rates": (init: RequestInit | undefined) =>
        init?.method && init.method !== "GET"
          ? { ok: true }
          : {
              settlementCurrency: "TWD",
              settlementMode: "merged",
              recordCounts: { JPY: 9 },
              rates: [{ ...JPY, recordCount: 9 }],
            },
      "/api/groups/7/settings/preview": { ...PREVIEW, newRates: [] },
      "/api/groups/7/members": MEMBERS,
    });
    fireEvent.click(await screen.findByRole("button", { name: "刪除 JPY 自訂匯率" }));
    expect(screen.getByRole("button", { name: "復原 JPY 自訂匯率" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: /保留各幣別/ }));
    // It can't be deleted there: the count stands where 刪除 was, and the field is editable.
    expect(await screen.findByText("9 筆")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "1 JPY 換多少 TWD" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "復原 JPY 自訂匯率" })).not.toBeInTheDocument();
  });

  it("sends a typed rate with the switch", async () => {
    const request = renderPage([], {
      "/api/groups/7/settings/preview": PREVIEW,
      "/api/groups/7/members": MEMBERS,
    });
    fireEvent.click(await screen.findByRole("radio", { name: /保留各幣別/ }));
    const field = await screen.findByRole("textbox", { name: "1 JPY 換多少 TWD" });
    fireEvent.change(field, { target: { value: "0.21" } });

    const save = screen.getByRole("button", { name: "儲存" });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() =>
      expect(writes(request)).toContainEqual([
        "PATCH",
        "/api/groups/7/settings",
        { settlementMode: "per_currency", rates: [{ base: "JPY", rate: 0.21 }] },
      ]),
    );
  });
});

describe("GroupRatesPage: balance preview for a rate change", () => {
  const previewBodies = (request: ReturnType<typeof fakeRequest>) =>
    request.mock.calls
      .filter(([path]) => path === "/api/groups/7/settings/preview")
      .map(([, init]) => JSON.parse(String(init?.body)));
  const MERGED_PREVIEW = {
    ...PREVIEW,
    to: { settlementCurrency: "TWD", settlementMode: "merged" },
    newRates: [],
  };

  it("previews each group's choice, keeping both by default", async () => {
    const request = renderPage([JPY], {
      "/api/groups/7/rates/effective?base=JPY&counts=1": effective(0.2087, 9, 3),
      "/api/groups/7/settings/preview": MERGED_PREVIEW,
      "/api/groups/7/members": MEMBERS,
    });
    fireEvent.change(await screen.findByRole("textbox", { name: "1 JPY 換多少 TWD" }), {
      target: { value: "0.23" },
    });
    expect(await screen.findByText("儲存後，餘額會這樣變（TWD）")).toBeInTheDocument();

    const edits = { put: [{ base: "JPY", rate: 0.23 }], remove: [] };
    const jpy = await screen.findByRole("group", { name: "JPY 0.22 → 0.23" });
    await waitFor(() =>
      expect(previewBodies(request).at(-1)).toEqual({
        rateEdits: edits,
        oldRecords: [{ base: "JPY", followers: "keep", pinned: "keep" }],
      }),
    );
    const followers = within(jpy).getByRole("group", { name: /^跟著群組匯率的/ });
    fireEvent.click(within(followers).getByRole("radio", { name: /^改用 0.23/ }));
    await waitFor(() =>
      expect(previewBodies(request).at(-1)).toEqual({
        rateEdits: edits,
        oldRecords: [{ base: "JPY", followers: "change", pinned: "keep" }],
      }),
    );
    const pinned = within(jpy).getByRole("group", { name: /^自己填過匯率的/ });
    fireEvent.click(within(pinned).getByRole("radio", { name: /^改用 0.23/ }));
    await waitFor(() =>
      expect(previewBodies(request).at(-1)).toEqual({
        rateEdits: edits,
        oldRecords: [{ base: "JPY", followers: "change", pinned: "change" }],
      }),
    );
    expect(await screen.findByText("小明")).toBeInTheDocument();
  });

  it("previews a changed rate under 保留各幣別, where it applies to every record", async () => {
    const request = renderPage([], {
      "/api/groups/7/settings": { ...SETTINGS, settlementMode: "per_currency" },
      "/api/groups/7/rates": (init: RequestInit | undefined) =>
        init?.method && init.method !== "GET"
          ? { ok: true }
          : {
              settlementCurrency: "TWD",
              settlementMode: "per_currency",
              recordCounts: { JPY: 9 },
              rates: [{ ...JPY, recordCount: 9 }],
            },
      "/api/groups/7/settings/preview": PREVIEW,
      "/api/groups/7/members": MEMBERS,
    });
    fireEvent.change(await screen.findByRole("textbox", { name: "1 JPY 換多少 TWD" }), {
      target: { value: "0.23" },
    });
    await waitFor(() =>
      expect(previewBodies(request).at(-1)).toEqual({
        rateEdits: { put: [{ base: "JPY", rate: 0.23 }], remove: [] },
      }),
    );
    expect(await screen.findByText("儲存後，餘額會這樣變（TWD）")).toBeInTheDocument();
  });

  it("shows no box while the rate list is as saved", async () => {
    const request = renderPage([JPY]);
    await screen.findByRole("textbox", { name: "1 JPY 換多少 TWD" });
    expect(screen.queryByText(/儲存後，餘額會這樣變/)).not.toBeInTheDocument();
    expect(previewBodies(request)).toEqual([]);
  });
});

describe("GroupRatesPage: under 保留各幣別", () => {
  function renderKept(rates: object[], recordCounts: Record<string, number>) {
    return renderPage([], {
      "/api/groups/7/settings": { ...SETTINGS, settlementMode: "per_currency" },
      "/api/groups/7/rates": (init: RequestInit | undefined) =>
        init?.method && init.method !== "GET"
          ? { ok: true }
          : {
              settlementCurrency: "TWD",
              settlementMode: "per_currency",
              recordCounts,
              rates: rates.map((r) => ({ ...r, recordCount: 0 })),
            },
    });
  }

  it("shows the record count instead of 刪除 for a currency in use", async () => {
    renderKept([JPY, KRW], { JPY: 9, TWD: 3 });
    expect(await screen.findByText("9 筆")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "刪除 JPY 自訂匯率" })).not.toBeInTheDocument();
    // An unused currency's rate can still go.
    expect(screen.getByRole("button", { name: "刪除 KRW 自訂匯率" })).toBeInTheDocument();
  });

  const keptGroup = {
    "/api/groups/7/settings": { ...SETTINGS, settlementMode: "per_currency" },
    "/api/groups/7/rates": (init: RequestInit | undefined) =>
      init?.method && init.method !== "GET"
        ? { ok: true }
        : {
            settlementCurrency: "TWD",
            settlementMode: "per_currency",
            recordCounts: { JPY: 9 },
            rates: [{ ...JPY, recordCount: 9 }],
          },
    "/api/groups/7/settings/preview": PREVIEW,
    "/api/groups/7/members": MEMBERS,
  };
  const previewBodiesOf = (request: ReturnType<typeof fakeRequest>) =>
    request.mock.calls
      .filter(([path]) => path === "/api/groups/7/settings/preview")
      .map(([, init]) => JSON.parse(String(init?.body)));

  it("keeps every rate on a switch back to 合併換算, and saves them with the switch", async () => {
    const request = renderPage([], keptGroup);
    fireEvent.click(await screen.findByRole("radio", { name: /合併換算/ }));

    // The list stays as it was (issue #208): nothing is struck.
    expect(await screen.findByRole("textbox", { name: "1 JPY 換多少 TWD" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "復原 JPY 自訂匯率" })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(previewBodiesOf(request).at(-1)).toEqual({
        settlementMode: "merged",
        rates: [{ base: "JPY", rate: 0.22 }],
      }),
    );
    // No record has its own rate and the rate is kept: nothing to ask.
    expect(screen.queryByText("舊紀錄要用哪個匯率")).not.toBeInTheDocument();

    const save = screen.getByRole("button", { name: "儲存" });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() =>
      expect(writes(request)).toEqual([
        [
          "PATCH",
          "/api/groups/7/settings",
          { settlementMode: "merged", rates: [{ base: "JPY", rate: 0.22 }] },
        ],
      ]),
    );
  });

  it("asks whether the paused own rates come back on a switch back", async () => {
    const request = renderPage([], {
      ...keptGroup,
      "/api/groups/7/rates/effective?base=JPY&counts=1": effective(0.2087, 6, 2),
    });
    fireEvent.click(await screen.findByRole("radio", { name: /合併換算/ }));

    const jpy = await screen.findByRole("group", { name: "JPY 0.22 留著" });
    // The records without a rate of their own go on using the kept rate: not asked.
    expect(within(jpy).queryByRole("group", { name: /^跟著群組匯率的/ })).not.toBeInTheDocument();
    const pinned = within(jpy).getByRole("group", {
      name: /^自己填過匯率的（保留各幣別時暫停）\s*2 筆/,
    });
    expect(within(pinned).getByRole("radio", { name: /^不變，繼續用 0.22/ })).toBeChecked();
    await waitFor(() =>
      expect(previewBodiesOf(request).at(-1)).toEqual({
        settlementMode: "merged",
        rates: [{ base: "JPY", rate: 0.22 }],
        oldRecords: [{ base: "JPY", followers: "change", pinned: "keep" }],
      }),
    );
    fireEvent.click(within(pinned).getByRole("radio", { name: /^恢復紀錄上的匯率/ }));
    await waitFor(() =>
      expect(previewBodiesOf(request).at(-1)).toEqual({
        settlementMode: "merged",
        rates: [{ base: "JPY", rate: 0.22 }],
        oldRecords: [{ base: "JPY", followers: "change", pinned: "change" }],
      }),
    );

    const save = screen.getByRole("button", { name: "儲存" });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() =>
      expect(writes(request)).toEqual([
        [
          "PATCH",
          "/api/groups/7/settings",
          {
            settlementMode: "merged",
            rates: [{ base: "JPY", rate: 0.22 }],
            oldRecords: [{ base: "JPY", followers: "change", pinned: "change" }],
          },
        ],
      ]),
    );
  });

  it("asks about every group when a rate is deleted on the switch back", async () => {
    const request = renderPage([], {
      ...keptGroup,
      "/api/groups/7/rates/effective?base=JPY&counts=1": effective(0.2087, 6, 2),
    });
    fireEvent.click(await screen.findByRole("radio", { name: /合併換算/ }));
    fireEvent.click(await screen.findByRole("button", { name: "刪除 JPY 自訂匯率" }));

    const jpy = await screen.findByRole("group", { name: "JPY 刪除自訂匯率 0.22" });
    const followers = within(jpy).getByRole("group", { name: /^跟著群組匯率的\s*6 筆/ });
    expect(within(followers).getByRole("radio", { name: /^不變，固定在 0.22/ })).toBeChecked();
    expect(within(followers).getByRole("radio", { name: /^改用當天市場匯率/ })).not.toBeChecked();
    const pinned = within(jpy).getByRole("group", { name: /^自己填過匯率的/ });
    expect(within(pinned).getByRole("radio", { name: /^不變，固定在 0.22/ })).toBeChecked();

    const save = screen.getByRole("button", { name: "儲存" });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() =>
      expect(writes(request)).toEqual([
        [
          "PATCH",
          "/api/groups/7/settings",
          {
            settlementMode: "merged",
            oldRecords: [{ base: "JPY", followers: "keep", pinned: "keep" }],
          },
        ],
      ]),
    );
  });

  it("has nothing to save when 保留各幣別 is picked again", async () => {
    renderPage([], keptGroup);
    fireEvent.click(await screen.findByRole("radio", { name: /合併換算/ }));
    fireEvent.click(screen.getByRole("radio", { name: /保留各幣別/ }));
    expect(screen.getByRole("button", { name: "儲存" })).toBeDisabled();
  });

  it("applies a changed rate to every record, without asking about old ones", async () => {
    const request = renderKept([JPY], { JPY: 9 });
    fireEvent.change(await screen.findByRole("textbox", { name: "1 JPY 換多少 TWD" }), {
      target: { value: "0.23" },
    });
    const save = screen.getByRole("button", { name: "儲存" });
    await waitFor(() => expect(save).toBeEnabled());
    expect(screen.queryByText("舊紀錄要用哪個匯率")).not.toBeInTheDocument();
    fireEvent.click(save);
    await waitFor(() =>
      expect(writes(request)).toEqual([
        [
          "PUT",
          "/api/groups/7/rates",
          { base: "JPY", quote: "TWD", rate: 0.23, followers: "change", pinned: "keep" },
        ],
      ]),
    );
  });
});
