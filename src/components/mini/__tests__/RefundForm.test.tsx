import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AuthProvider } from "@/components/AuthProvider";
import { RefundForm } from "@/components/mini/RefundForm";
import { localDateToDay } from "@/lib/day";
import { fakeRequest, StoreWrapper } from "@/store/test-utils";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/mini/groups/7/expenses/11/refunds/new",
}));
// Loads @twa-dev/sdk, which has nothing to talk to outside Telegram.
vi.mock("@/lib/use-tg-back-button", () => ({ useTelegramBackButton: () => {} }));

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const MEMBERS = [
  { id: 1, displayName: null, firstName: "Alice", username: null },
  { id: 2, displayName: null, firstName: "Bob", username: null },
];

const PARENT = {
  id: 11,
  description: "晚餐",
  currency: "JPY",
  spentAt: "2026-07-10",
  splits: [
    { userId: 1, amount: 1500 },
    { userId: 2, amount: 1500 },
  ],
  payers: [{ userId: 1, amount: 3000 }],
};

describe("RefundForm", () => {
  it("says each person's share back with its currency, and ≈ in the group's", async () => {
    // A new refund is dated today, and the rate is asked for that day. The clock is pinned so
    // the form's "today" can't roll past midnight after the path below is built.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 6, 15, 12));
    const today = localDateToDay(new Date());
    render(
      <AuthProvider mode="tma">
        <StoreWrapper
          request={fakeRequest({
            [`/api/groups/7/rates/effective?base=JPY&date=${today}`]: {
              rate: 0.2,
              source: "group",
            },
          })}
        >
          <RefundForm
            groupId={7}
            settlementCurrency="TWD"
            currentUserId={1}
            members={MEMBERS}
            parent={PARENT}
            returnPath="/mini/groups/7/expenses/11/edit"
          />
        </StoreWrapper>
      </AuthProvider>,
    );
    fireEvent.change(screen.getByLabelText("金額"), { target: { value: "100" } });

    expect(await screen.findAllByText("≈ NT$10")).toHaveLength(2);
    // Each 原分攤 says what part of the expense it was, since that part is what is shared back.
    expect(screen.getAllByText((_, el) => el?.textContent === "原分攤 ¥1,500（50%）")).toHaveLength(
      2,
    );
    // 50.00 with its currency, not a bare number.
    expect(screen.getAllByText((_, el) => el?.textContent === "¥50")).toHaveLength(2);
  });
});

describe("RefundForm: an archived refund (issue #210)", () => {
  it("opens no picker and offers no note toggle", () => {
    // Radix opens a Select on pointerdown whatever an enclosing disabled fieldset says.
    Element.prototype.hasPointerCapture ??= () => false;
    Element.prototype.releasePointerCapture ??= () => {};
    Element.prototype.scrollIntoView ??= () => {};
    render(
      <AuthProvider mode="tma">
        <StoreWrapper request={fakeRequest({})}>
          <RefundForm
            groupId={7}
            settlementCurrency="JPY"
            currentUserId={1}
            members={MEMBERS}
            parent={PARENT}
            initial={{
              id: 21,
              expenseId: 11,
              expense: PARENT,
              createdBy: 1,
              createdAt: null,
              createdVia: null,
              lastActivity: null,
              amount: 300,
              currency: "JPY",
              fxRate: null,
              fxQuote: null,
              refundedAt: "2026-07-12",
              description: "晚餐 退稅",
              note: null,
              receivedBy: 1,
              split: "ratio",
              shares: [
                { userId: 1, amount: 150 },
                { userId: 2, amount: 150 },
              ],
              receiptFileIds: [],
              receiptUrls: {},
              archive: { id: 5, name: "東京 2026/07", currency: "JPY", rate: 1 },
            }}
            returnPath="/mini/groups/7/expenses/11/edit"
          />
        </StoreWrapper>
      </AuthProvider>,
    );
    const pickers = screen.getAllByRole("combobox");
    expect(pickers.length).toBeGreaterThan(0);
    for (const picker of pickers) {
      fireEvent.pointerDown(picker, { button: 0, ctrlKey: false, pointerType: "mouse" });
    }
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /備註/ })).not.toBeInTheDocument();
  });
});
