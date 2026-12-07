import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ArchivePrompt, archivePromptKey } from "@/components/mini/ArchivePrompt";
import { fakeRequest, StoreWrapper } from "@/store/test-utils";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn() }) }));

const nets = (a: number) => [
  { userId: 1, amount: a },
  { userId: 2, amount: -a },
];

/** Two records that net to zero: 1 paid 300 for both, then 2 paid 1 back 150. */
const SETTLED = {
  groupTitle: "東京",
  settlementCurrency: "TWD",
  settlementMode: "merged",
  records: [
    {
      id: 10,
      type: "expense",
      refundOf: null,
      spentAt: "2026-07-01",
      nets: nets(150),
      description: "晚餐",
      amount: 300,
      currency: "TWD",
      payerIds: [1],
      debtorIds: [1, 2],
    },
    {
      id: 11,
      type: "settlement",
      refundOf: null,
      spentAt: "2026-07-02",
      nets: nets(-150),
      description: null,
      amount: 150,
      currency: "TWD",
      payerIds: [2],
      debtorIds: [1],
    },
  ],
};

function renderPrompt(routes: Record<string, unknown> = {}) {
  const request = fakeRequest({ "/api/groups/7/archives/candidates": SETTLED, ...routes });
  render(
    <StoreWrapper request={request}>
      <ArchivePrompt groupId="7" recordCount={2} basePath="/mini" />
    </StoreWrapper>,
  );
  return request;
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  push.mockReset();
});

describe("ArchivePrompt", () => {
  it("offers to archive every record once everyone is settled", async () => {
    renderPrompt();
    expect(await screen.findByText(/大家的帳都結清了/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "封存 2 筆" })).toBeInTheDocument();
  });

  it("archives them all and opens the new archive", async () => {
    const request = renderPrompt({
      "/api/groups/7/archives": (init?: RequestInit) => {
        // The suggested name is filled in, and sent as it stands.
        expect(JSON.parse(String(init?.body))).toEqual({
          recordIds: [10, 11],
          name: "東京（07/01–07/02）",
        });
        return { id: 3, name: "東京（07/01–07/02）", recordIds: [10, 11] };
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: "封存 2 筆" }));
    expect(await screen.findByText("封存後不能修改、刪除，也不能取消封存。")).toBeInTheDocument();
    expect(screen.getByText("支出 1 · 還款 1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "封存" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/mini/groups/7/archives/3"));
    expect(request).toHaveBeenCalledWith("/api/groups/7/archives", expect.anything());
  });

  it("remembers 不用 for this record count only", async () => {
    renderPrompt();
    fireEvent.click(await screen.findByRole("button", { name: "不用" }));
    expect(screen.queryByText(/大家的帳都結清了/)).not.toBeInTheDocument();
    expect(localStorage.getItem(archivePromptKey("7", 2))).not.toBeNull();
    expect(localStorage.getItem(archivePromptKey("7", 3))).toBeNull();
  });
});
