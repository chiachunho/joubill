---
paths:
  - "public/sw.js"
  - "src/lib/pwa.ts"
  - "src/lib/push*.ts"
  - "src/lib/csv.ts"
  - "src/lib/export.ts"
  - "src/lib/beancount*.ts"
---

# Push notifications and exports

## Home screen and push (`public/sw.js`, `src/lib/pwa.ts`, `src/lib/push*.ts`, issue #67)

Web App only; the Mini App fills these `Platform` slots with nothing. Full design in [`docs/architecture/push.md`](docs/architecture/push.md). The rules that are easy to break:

- The interface says **加到主畫面, never 安裝 App**.
- `public/sw.js` is hand-written and push-only: no fetch handler, no offline cache, no build plugin (keeps `next dev --turbopack` working). `AuthProvider mode="web"` registers it.
- The manifest's `scope` is `/`, not `/app`, so `/login`, the OAuth callbacks and `/join/<code>` stay inside the home-screen app. `LAUNCH_SCRIPT` (`src/lib/pwa.ts`) is a **string, not a function**, because the bundler rewrites function bodies; `pwa.test.ts` runs that string.
- Recipients come from the pure `pushRecipients` (`src/lib/push-plan.ts`) and **never include the actor**. Pushes ride on `logCreated` / `logUpdated` / `logDeleted` / `logRestored` and are delivered in `after()`, swallowing errors; a 404/410 from the push service deletes that subscription.
- **What a person is pushed about is theirs to set** (個人設定 → 通知, one page `/app/settings/notifications`): four kinds of change (`pushKind`, `users.push_on_*`, default on) and 預設設定 for groups with a Telegram chat (`users.push_telegram_default`, default off). A group's mute is `group_members.push_muted` only once `push_follows_default` is FALSE; read it through `isGroupMuted` / `loadMyGroupNotifications`, and write it only through `src/lib/push-settings.ts` so the flag flips. Details in [`docs/architecture/push.md`](docs/architecture/push.md).
- **Signing out deletes and unsubscribes this browser's subscription first** (`useForgetPushDevice`), so a signed-out device stops receiving the account's records.
- `requestPermission()` is the first call in the tap handler, before any `await` (iOS refuses it otherwise). Subscription endpoints must pass `isPushServiceUrl`, because the server POSTs to them.
- Optional: without all three VAPID variables nothing is sent and the UI hides itself. Headless Chromium has no push service, so delivery isn't E2E-tested.

## CSV 匯出 (`src/lib/csv.ts` + `src/lib/export.ts`)

Three entry points share `buildGroupExport`: the bot's `/export`, `GET /api/groups/[id]/export?format=csv` (Web App download) and `POST /api/groups/[id]/export/send` (the bot posts the file to the group chat). Details in [`docs/architecture/exports.md`](docs/architecture/exports.md).

- The Mini App can't download directly (Telegram fetches the URL itself, without the `tma` header), so it posts to the chat instead.
- 換算金額 stays at 4 dp (`FX_DP`) through `resolveRate`, so the column sums to `/balance`.
- Text starting with `= + - @` gets a `'` prefix (formula injection).

## Beancount 匯出 (`src/lib/beancount.ts` + `beancount-export.ts`, issue #117)

A member's personal export, from their own ledger's point of view; it never goes to the group chat. Three accounts: Expenses, Cash, and **one** event account per group whose balance equals the member's `/balance`. Details in [`docs/architecture/exports.md`](docs/architecture/exports.md).

- One event account instead of one receivable per person, on purpose: min-transfer settle-ups would leave per-person receivables that never return to zero.
- `recordPostings` / `recordToBeancount` / `groupToBeancount` are pure. Loading is shared with the CSV (`loadGroupRecords`), so the two exports agree on rates.
- Range `new` also writes **corrections** for records edited or deleted since the last export (issue #124; `beancount-corrections.ts`, rules in `docs/architecture/exports.md`): the exported version is the `before` of the first audit row after `user_beancount_configs.corrections_since` (the file's build time, **not** `last_exported_at`, which is a record's `created_at`). A NULL `corrections_since` writes none once. Don't derive "already exported" from `last_exported_at`.
- Range `new` compares `created_at` (not the spending date) with the `last_exported_at` watermark at millisecond precision; only `new` and `all` advance it, through `greatest()`.
- The first export pins an unsaved `event_account` to the default it used, because the default follows the group title and a rename would otherwise move later 上次匯出後 files to an account the ledger never opened.
