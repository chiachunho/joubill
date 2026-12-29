---
paths:
  - "src/components/**"
  - "src/app/mini/**"
  - "src/app/app/**"
  - "src/app/globals.css"
  - "src/lib/group-list.ts"
  - "src/lib/expense-filter*.ts"
  - "src/lib/expense-cursor.ts"
  - "src/lib/record-sections.ts"
  - "docs/design-system*.md"
---

# Mini App and Web App UI

## Shared page bodies

The Mini App and Web App share the same **lower-level building blocks** — `src/components/**`, `src/lib/**`, and the `/api/**` route handlers — and differ only in how auth/context is supplied (see `auth.md`). **The top-level page bodies are shared too**, in `src/components/pages/**`. Each route's `src/app/mini/**/page.tsx` and `src/app/app/**/page.tsx` is a thin wrapper that passes in a `Platform`. The type is `src/components/pages/platform.ts`; each app implements it in its own module (`platform.mini.tsx`, `platform.web.tsx`), and a wrapper imports only its own, so a route's bundle never carries the other app's fetchers or Telegram code. The `Platform` holds everything that legitimately differs between the apps: the base path for links, the authenticated raw request, the viewer's self-photo hook, and the platform's chrome (header leading control, back navigation, the group-list header, the help row, the sign-out section, and where an unauthenticated viewer is sent, which a body acts on through `useLoginRedirect`: a 401 sends the web to `/login?next=…` and shows the Mini App its error; what counts as a 401 and where it leads live once in `src/lib/auth-redirect.ts`, used by both `useLoginRedirect` and the Web App's store-wide 401 handler). Platform differences belong in that object, so a change to a shared body reaches both apps by construction. `pnpm check:page-pairs` flags a diff that touched one copy and not the other; the `page-pairs` job in `pr-check.yml` posts the same result as an advisory PR comment (it never fails the check, since some one-sided edits are intentional). The pairs are derived from the path, so a new page needs no entry anywhere. Shared, testable logic should live in `src/lib/**` and be imported by both (see `src/lib/expense-view.ts`).

## Mini App (`src/app/mini/`)

Telegram Mini App accessed via the bot's `web_app` button. All pages are client components that call the REST API through the RTK Query store (`client-data.md`), whose requests go through `tmaRawFetch` (`src/lib/tma-fetch.ts`), which attaches `Authorization: tma <initData>`.

**Styling is Tailwind CSS v4 + shadcn/ui** (Radix primitives in `src/components/ui/`). There is no `tailwind.config.ts`: the tokens are the `@theme inline` block in `src/app/globals.css`, and `postcss.config.mjs` loads `@tailwindcss/postcss`; animations come from `tw-animate-css`, and `tailwind-merge` is v3. That `@theme` resets the radius and colour namespaces, and the ESLint rule `design/tokens` (`scripts/eslint-design-tokens.mjs`) fails `pnpm lint` on any radius, colour or font size outside it, so the rule enforces itself. A new token is added to `@theme`, not worked around with `[…]`. `space-y-*` is redefined there to v3's margin-top rule, because v4's margin-bottom version is ignored by an inline child and every label sat flush on its input; a child of `space-y-*` can't use its own `mb-*`. Prettier sorts classes from that stylesheet (`tailwindStylesheet` in `.prettierrc`), inside `cn` / `cva` / `clsx` calls too. v4 needs Safari 16.4+, Chrome 111+ and Firefox 128+; older Telegram webviews (iOS 15's WKWebView, for one) get broken rather than unstyled pages: without `color-mix()` a translucent theme colour such as `bg-primary/10` falls back to the solid colour, and `bg-black/80` to none.

**Before changing any Mini App UI, read [`docs/design-system.md`](docs/design-system.md).** It defines the design tokens and patterns — most importantly: radius has only two tiers (`rounded-2xl` containers / `rounded-lg` controls, both driven by `--radius`; never `rounded-xl` or arbitrary `rounded-[Npx]`), colors must go through the shadcn CSS vars (Telegram themes override them at runtime), financial figures use the `.num` utility, section headers use `.sect`, nothing is smaller than `text-2xs` and no size is written as `text-[Npx]` (pills are `Pill`, pick-one toggles are `SegmentedControl`; the shared building blocks it lists, such as `Section`/`Panel`, `PageHeader`, `ErrorNote`, `EmptyState` and `Button loading`, are used rather than their classes copied), and loading states use the page-shaped skeletons in `components/mini/skeletons.tsx` (not spinners).

## Group list (`GroupsHome`, `src/lib/group-list.ts`, issue #179)

The home page lists each group with its last update and the viewer's balance, sorted by 最近更新 (default) or 名稱, remembered per device (`GROUP_SORT_KEY` via `useLocalPref`). Rules:

- `lastActivityAt` comes with `GET /api/me/groups`: the newest record write in `record_audit_log` (deletes count, anyone's change counts), else the newest `expenses.updated_at` for records older than the log, else the group's creation. Sorting is client-side (`sortGroups`, zh-Hant collation, ties by the other key then id).
- Balances come from a separate `GET /api/me/groups/balances`, so the list never waits for every group's FX conversion. Only the `MY_BALANCES_LIMIT` (10) most recently updated groups get one (ordered by the shared `lastActivityAt` SQL in `src/lib/group-activity.ts`); the bot's private `/balance` stops at the same constant. `getMyBalances` provides every group's `Balance` tag plus `Me`, and `ledgerTags` includes `Me`, so a record change refreshes both the order and the numbers.
- **The Mini App asks for balances only once it knows it is staying**: a `startapp` deep link redirects straight off the home page, so with `Platform.deepLinks` the query is skipped until `/api/me/groups` answers and no redirect is pending (the web, which never redirects, asks for both at once).
- 應收 / 應付 / 已結清 is `standingOf` + `STANDING_LABEL`, shared with the bot's private `/balance` (`myBalancesView`).

- The list has no pinning, by decision.

## Group card (`GroupCard`, issue #195)

The top of 群組設定 shows the group's picture and name, laid out like the 個人設定 card. Rules:

- **A web group's are its own; a Telegram group's are the chat's.** `GET /api/groups/[id]` returns `hasTelegramChat`; with a chat the card shows no pencils and `PATCH /api/groups/[id]` (rename) and `POST /api/groups/[id]/photo` answer 409, because the bot overwrites the name from the chat title and the photo comes from `getChat`.
- The picture is stored like a receipt: the route uploads it itself through `uploadReceiptPhoto` (never a `file_id` from the client, which could name someone else's photo), checks the bytes with `sniffImage`, and keeps only `groups.photo_file_id`. It is shown through `storedGroupPhotoUrl` (`src/lib/group-photo.ts`), used by both `…/avatars` and `/api/me/groups/photos`; neither caches it (only a chat's photo is cached), so a change shows at once.
- Each of the two saves on its own and logs a group event (`group_renamed`, `group_photo_changed`). The name follows `groupTitleSchema` / `GROUP_TITLE_MAX` (`src/lib/zod.ts`), shared with 建立群組.

## Split inputs in `ExpenseForm` (指定, 比例)

- **A saved value is never rewritten by an edit to someone else's**, nor by a new total: the bar shows 還差 / 超出 until it is fixed. Values loaded from the record count as locked (`lockedParticipants`), as saved payer amounts do.
- An input tapped and left empty takes what the locked ones leave over; while the split adds up it gets its own value back instead, unless it was typed on a split nobody saved, which hands it back to automatic.
- Someone in the saved split stays locked throughout: a number typed over theirs, or filled in after a tap, isn't rewritten by the next edit either.
- On a new expense nobody is locked until typed, so the rest fill in automatically.
- `setValue` doesn't validate: whatever fills values in triggers validation itself, or 儲存 stays disabled on a split that adds up.

## Expense list pagination and filters (`src/lib/expense-cursor.ts`, `src/lib/expense-filter.ts`, `getExpenses` in `src/store/api.ts`)

`GET /api/groups/[id]/expenses?cursor=` returns `{ expenses, nextCursor, total }`, `EXPENSES_PAGE_SIZE = 30` per page, ordered `(spent_date DESC, id DESC)`. The date is user-editable and not unique, so the cursor is the pair `YYYY-MM-DD_<id>`, built and parsed in `expense-cursor.ts`; within one day the order is `id DESC` (entry order), since a date has no time to break the tie. A malformed cursor — wrong shape (including the old microsecond-text form), an impossible date such as Feb 31, or an id beyond int4 — is a 400, not a Postgres error. `expenses_group_list_date_idx` (`group_id, spent_date DESC, id DESC`) matches that order and the row-value cursor comparison, so a deep page seeks instead of sorting the group. `total` (every record in the group, settlements included, whatever the filter) is counted on the first page only and feeds the list header.

**Filters (`src/lib/expense-filter.ts` + `expense-filter-db.ts`).** The list takes 日期 (`date=this_month|last_month` or `from`/`to`), 誰付的 (`payer=`), 誰有分到 (`sharer=`), 幣別 (`currency=`), 類型 (`type=`), 備註 (`note=yes|no`) and 只看我的 (`involves=me`) as query parameters, **applied by the server** (a client-side filter over a paged list could only give a lower bound). Rules that are easy to break:

- One query string is both what the page stores and the API's request, built and parsed in `expense-filter.ts` (`filterQueryString` / `parseFilterParams`; the page reads its stored copy with `parseStoredFilter`, which drops a bad parameter instead of failing). The route answers a malformed one with 400.
- **The filter lives in sessionStorage, one per group** (`expenseFilterKey`, `useSessionPref` in `src/lib/use-local-pref.ts`), not in the URL and not in localStorage, by decision: it survives opening a record and coming back by any route (Telegram back, a card's deep link, a save), and is gone when the tab or Mini App is closed, so a group opened another day isn't silently still filtered. 只看我的 is a standing setting and stays in localStorage.
- OR within a dimension, AND across them. 只看我的 is its own switch (still `EXPENSE_ONLY_MINE_KEY` in localStorage, never in the URL), AND-ed with the panel, not counted on 篩選 and not cleared by 清除篩選; it keeps the meaning of `isRelatedToUser` (paid or owes, a 0 row counts as neither), as do 誰付的 / 誰有分到.
- 本月 / 上個月 resolve in the group's zone (`dateFilterRange` with `todayIn(group.timezone)`) and cover the whole month.
- With a panel filter (只看我的 alone gets none, and the page shows no line for it), the first page adds `summary` (`loadExpenseSummary`): matched count, each kind summed apart (`expenses` / `refunds` / `settlements`, positive) and the viewer's `net` (paid − owed over what matched, what 淨額 shows per row), each converted through `resolveRate` like the balance and per original currency; a rate that can't be fetched leaves only the count. `summaryParts` words it after the list's 總額 / 淨額 switch, every amount in the settlement currency (`converted`; the per-currency sums are not shown): 支出合計 / 退稅合計 / 還款合計 (only the kinds that matched) or one signed 淨額合計, by decision (netting kinds into one 合計 hid what matched). No filter, no summary, and no extra queries.
- `GET …/expenses/facets` (same parameters) gives the panel's counts: each option counted with its own dimension left out (`filterConditions(…, omit)`), plus `matched` for 顯示 N 筆 and `currenciesUsed` (幣別 shows only for two or more). The panel edits a draft and applies it on 顯示, so a tap refetches only the counts.
- Sections are months; a month in which any day has more than `DAY_SECTION_THRESHOLD` (5) loaded records is split, as a whole, into day sections (`recordSections`, `src/lib/record-sections.ts`, pure). A month row shows its day under the amount (`N 日`, no weekday); a day section's rows don't. The count is of loaded records, so a month can switch to days as later pages arrive. A date column on the left (#218) was dropped because it cost every row 48px of description on a phone.

Both the list page and the activity feed load further pages through `useAutoLoadMore` (`IntersectionObserver` on a sentinel, capped at 5 consecutive loads so a "只看我的" filter matching nothing can't drain a big group; the cap resets when the sentinel leaves view) and render `LoadMoreFooter`. Its 載入更多 button appears only as the fallback: no observer, a failed page, or the cap. A tap on the button re-arms auto-loading. A failed page or a failed refresh keeps the loaded list on screen and shows the button as a retry (it refetches when there is no next page).

## UI rules from the owner's reviews

These came up again and again in reviews of mockups and PRs. Quotes are the owner's.

**Process**

- **A UI change starts with a mockup the owner approves** (an artifact), drawn from the real current UI, covering every screen and state the change touches. The build is compared against the approved mockup before it is called done. When a flow is unclear, make a clickable version without annotation frames; put a wording or detail being discussed on the mockup itself. Wording reviews show the current and proposed text side by side in an editable artifact.
- **Look for repeated UI that should be a shared component**, and when two controls of the same kind differ in size, type size or spacing, fix it and make lint catch it if it can.

**Text**

- **As few captions and subtitles as possible.** A short label may stay; anything that needs explaining goes behind a `?` (`InfoPopover`), a link or the help site (「沒必要的小標 不要出現」). Don't explain in advance what the UI will say anyway at the moment it matters.
- **An empty state says what happens now**, not just 未設定 (「未設定，目前所有紀錄根據當日日期使用市場匯率換算」).
- **Option names are fixed text**, never a dynamic value such as a currency code; option cards keep their 適合情境 line.
- **No 「不變」 in options**: use a concrete verb (保留, 固定在, 改用), and say which rate (old or new) is meant. No internal jargon (「休眠中」).
- **Time zones are written `Asia/Tokyo (UTC+9)`.**
- **No emoji or arrow symbols in App buttons and labels**; write the action (「＋ 記一筆退稅」).

**Layout and controls**

- **A value the system filled in is shown as a placeholder**, so it reads as the system's, not the person's.
- **A unit (such as `%`) is a visible suffix that stays after a value is typed**, never placeholder text.
- **A block that appears only because of a conflict** (舊紀錄要用哪個匯率) **has a neutral grey background**, not the look of an ordinary settings section.
- **Nothing that eats row width or wraps awkwardly**; keep rows compact.
- **Rarely used entries are quiet** (one small line, the size of a settlement row) and must not look like the 變更紀錄 link.
- **Details open as their own page, not a modal**; edit in place rather than adding a section (tap the picture to change it, a pencil next to the name); keep related settings behind one entry.
- **Optional features follow the iOS Wi-Fi settings pattern**: a switch and one line of explanation; the rest appears only once it is on. A one-off choice (overwrite old records or not) is a checkbox or option cards, not a switch.
- **`＋` links in a form** (＋ 新增付款人, ＋ 備註) **sit at the top right of their section label, all the same size.**
- **A settings page with several fields has one 儲存 at the bottom.** Inputs are disabled while saving, and success is obvious (for example, going back to the group page).
- **A setting that sends notifications defaults to off**, and a question asked when turning something on is asked when turning it off too.
- **Copy buttons are icon only; edit is a pencil icon.**
- **Data shown on screen comes from the app's own API**, never read client-side from the Telegram SDK (the profile photo comes from `/api/me/profile`).
