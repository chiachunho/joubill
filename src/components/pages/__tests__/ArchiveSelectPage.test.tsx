import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ArchiveSelectPage } from "@/components/pages/ArchiveSelectPage";
import type { Platform } from "@/components/pages/platform";
import { fakeRequest, StoreWrapper } from "@/store/test-utils";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
// Radix's Checkbox measures itself; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

afterEach(cleanup);

const legs = (a: number) => [
  { userId: 1, amount: a },
  { userId: 2, amount: -a },
];
const row = (over: Record<string, unknown>) => ({
  refundOf: null,
  description: null,
  currency: "TWD",
  payerIds: [1],
  debtorIds: [2],
  ...over,
});

/**
 * 晚餐 (1 paid, 2 owes 200), its refund (2 gets 50 back), and 2 paying 1 back 150: all three
 * net to zero. A later 午餐 leaves 2 owing 100, so it is not ticked at first.
 */
const CANDIDATES = {
  groupTitle: "東京",
  settlementCurrency: "TWD",
  settlementMode: "merged",
  records: [
    row({
      id: 1,
      type: "expense",
      spentAt: "2026-07-01",
      nets: legs(200),
      description: "晚餐",
      amount: 400,
    }),
    row({
      id: 2,
      type: "refund",
      refundOf: 1,
      spentAt: "2026-07-03",
      nets: legs(-50),
      amount: 100,
    }),
    row({
      id: 3,
      type: "settlement",
      spentAt: "2026-07-04",
      nets: legs(-150),
      amount: 150,
      payerIds: [2],
      debtorIds: [1],
    }),
    row({
      id: 4,
      type: "expense",
      spentAt: "2026-07-05",
      nets: legs(100),
      description: "午餐",
      amount: 200,
    }),
  ],
};

function renderPage() {
  const params = Object.assign(Promise.resolve({ id: "7" }), {
    status: "fulfilled" as const,
    value: { id: "7" },
  });
  const request = fakeRequest({
    "/api/groups/7/archives/candidates": CANDIDATES,
    "/api/groups/7/members": {
      members: [
        {
          id: 1,
          displayName: null,
          firstName: "小明",
          lastName: null,
          username: null,
          status: "active",
          isPlaceholder: false,
        },
        {
          id: 2,
          displayName: null,
          firstName: "小華",
          lastName: null,
          username: null,
          status: "active",
          isPlaceholder: false,
        },
      ],
    },
    "/api/groups/7/avatars": { groupPhoto: null, userPhotos: {} },
    "/api/me/groups": { userId: 1, groups: [] },
  });
  const platform = {
    basePath: "/mini",
    useBack: () => {},
    useSelfPhoto: () => null,
    BackLink: ({ href }: { href: string }) => <a href={href}>返回</a>,
  } as unknown as Platform;
  render(
    <StoreWrapper request={request}>
      <ArchiveSelectPage params={params} platform={platform} />
    </StoreWrapper>,
  );
}

/** The footer's line for one person (after the avatar's initials), e.g. "小華應付 NT$100". */
const personLine = (name: string) =>
  within(screen.getByRole("list", { name: "勾選的紀錄合起來每人的金額" }))
    .getAllByRole("listitem")
    .find((li) => li.textContent?.includes(name))?.textContent;

const archiveButton = () => screen.getByRole("button", { name: /^封存 \d+ 筆$/ });

describe("ArchiveSelectPage", () => {
  it("starts with everything up to the last time everyone was square", async () => {
    renderPage();
    expect(await screen.findByText("已選 3 / 4 筆")).toBeInTheDocument();
    expect(screen.getByText("每人都是 0")).toBeInTheDocument();
    expect(archiveButton()).toBeEnabled();
    expect(screen.getByRole("checkbox", { name: "午餐" })).not.toBeChecked();
    // Everyone stays in the footer at 0, rather than dropping out once balanced.
    expect(personLine("你")).toMatch(/你0$/);
    expect(personLine("小華")).toMatch(/小華0$/);
  });

  it("marks a section's 全選 as partly ticked", async () => {
    renderPage();
    const all = await screen.findByRole("checkbox", { name: "2026/07 全選" });
    expect(all).toHaveAttribute("aria-checked", "mixed");
    fireEvent.click(all);
    expect(all).toBeChecked();
    expect(screen.getByText("已選 4 / 4 筆")).toBeInTheDocument();
  });

  it("lists a refund right under its expense", async () => {
    renderPage();
    const names = (await screen.findAllByRole("checkbox"))
      .map((c) => c.getAttribute("aria-label"))
      .filter((n) => !n?.endsWith("全選"));
    expect(names).toEqual(["午餐", "小華 → 你", "晚餐", "晚餐 退稅"]);
  });

  it("says who is not at 0 and refuses a pick that doesn't balance", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("checkbox", { name: "午餐" }));
    expect(screen.getByText("還有 2 人不是 0")).toBeInTheDocument();
    expect(personLine("小華")).toMatch(/小華應付 NT\$100$/);
    expect(personLine("你")).toMatch(/你應收 NT\$100$/);
    expect(archiveButton()).toBeDisabled();
  });

  it("moves a refund with its expense", async () => {
    renderPage();
    expect(await screen.findByRole("checkbox", { name: "晚餐 退稅" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "晚餐" }));
    expect(screen.getByRole("checkbox", { name: "晚餐 退稅" })).not.toBeChecked();
    expect(screen.getByText("已選 1 / 4 筆")).toBeInTheDocument();
  });
});
