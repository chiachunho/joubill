# 封存的帳 (issue #210)

A group's records live either in its **current ledger** (`expenses.archive_id IS NULL`) or in
one of its **archives** (`ledger_archives`). Archiving moves a set of records that nets to zero
for every person out of the current ledger, so balances, stats and rate questions no longer see
them, and freezes each one at the rate it converted at that day. An archive is read-only and
there is no un-archive, by decision ("太麻煩"); two archives can be merged instead, which covers
archiving twice by mistake.

## Data

- `ledger_archives`: `name`, `settlement_currency` and `settlement_mode` (the group's when it was
  archived), `from_day` / `to_day` (first and last record day), `created_by`. Cascades with the
  group; `deleteGroup` deletes the records first, as always.
- `expenses.archive_id` → `ledger_archives.id`, no cascade.
- `expenses.archived_rate`: the rate into the archive's settlement currency at archive time.
  `resolveRate` returns it before anything else whenever it is set, so nothing about the group
  today (a new group rate, a new 結算貨幣 clearing pins, a switch of 結算方式) moves an archived
  record. A per-record pin couldn't serve here: 保留各幣別 skips pins and a new 結算貨幣 clears
  them.

Nothing needed a data migration: `db:push` adds the table and the two nullable columns.

## Which ledger a query means

`src/lib/ledger.ts` is the only place that filters `expenses` by group:

| helper                       | means                                                                   |
| ---------------------------- | ----------------------------------------------------------------------- |
| `currentLedger(groupId)`     | balances, stats, rate locks and counts, pin clearing, the list, exports |
| `archiveLedger(groupId, id)` | one archive (the list's `?archive=<id>`)                                |
| `ledgerOf(groupId, id?)`     | either, for code that serves both                                       |
| `anyLedger(groupId)`         | a record looked up by id, deleting a group, merging people, unlinking   |

`ledger-coverage.test.ts` fails any file that writes `eq(expenses.groupId, …)` itself, because
a query that forgets archived records exist doesn't error, it quietly counts them.

A member who appears only in archived records still can't be removed (`anyLedger` in the
members route): the archive still names them.

## Read-only

`lockUnarchived` (`src/lib/record-mutation.ts`) locks the record's row and throws
`ArchivedRecordError` (a 409) when it is archived. `logUpdated` and `logDeleted` call it first,
and every edit and delete already goes through one of them, so one check covers the REST
routes, the bot's panel and ForceReply edits, receipts and MCP. `createRefund` checks the
expense in `lockParent`. Surfaces word it themselves:

- bot: the panel's `guard()` and ⊗ 刪除 answer `TOAST.archived` before trying; anything else
  that reaches the error is answered by `bot.catch`.
- MCP: the `archived` error code, with its own next step (not `conflict`, whose advice is to
  re-read and retry).

## Archiving

The pure rules are `src/lib/archive-plan.ts`, shared by the server and the selection page:

- A selection must net to zero for everyone within `DUST_CENTS`, the tolerance settle-up uses,
  so a ledger `/settle` calls settled can always be archived whole. Nets are each record's
  paid − owed converted with the rate the balance uses today (`resolveRate`).
- A refund and its expense are one unit; a selection that splits one is refused.
- The page starts with `defaultSelection`: the longest run, oldest first, after which everyone
  was square (a unit sits at its latest record). Records added before anyone archived are left
  out, and a person can tick any other set that balances.
- The period is the first to last record day; with no name given the archive is named after the group and the period, 「東京 2026（03/01–03/12）」 (`defaultArchiveName`, `src/lib/archive-text.ts`), which the confirmation also fills in; a group name too long for `ARCHIVE_NAME_MAX` is cut short with 「…」, so the prefilled name always passes `archiveNameSchema`. A period is written 「2026/03/01 – 03/12」, the end without its year within one year (`archivePeriodText`).

`createArchive` (`src/lib/archives.ts`) resolves the rates outside the transaction (a market
rate may need fetching), then locks the group row (serialising archives and merges), locks the
picked records, pulls in any refund recorded on them meanwhile, and checks the selection again
on what the rows say now. A record edited in between makes a rate key go missing and answers
409, as does a refund recorded on a picked expense; the page reloads. It then inserts the
archive and sets `archive_id` / `archived_rate`, and logs `ledger_archived` (a group event with
the record ids, so each record's history shows it).

## Merging and renaming

`mergeArchives` moves every record of one archive into another and deletes the first; only
archives in the same settlement currency merge, since each frozen rate converts into its own
archive's currency. The name stays the target's; the period becomes the union. Logged as
`archives_merged` (with the moved ids). `renameArchive` logs `archive_renamed`.

## API

- `GET /api/groups/[id]/archives` — the list, latest period first, with `recordCount` and
  `expenseTotal` (expenses minus refunds at the frozen rates), plus `currentRecordCount` (the
  current ledger's records, for 「目前的帳 · N 筆」 in the 統計 / 匯出 picker).
- `POST /api/groups/[id]/archives` — `{ recordIds, name? }`; 201, or 409 when the selection
  doesn't balance, splits a refund, or changed.
- `GET /api/groups/[id]/archives/candidates` — the current ledger's records with each person's
  net on each, for the selection page.
- `GET` / `PATCH /api/groups/[id]/archives/[archiveId]` — one archive; rename.
- `POST /api/groups/[id]/archives/[archiveId]/merge` — `{ fromArchiveId }`.
- `GET …/expenses` and `…/expenses/facets` take `archive=<id>`; the summary is in the archive's
  currency at the frozen rates.
- The record detail endpoints return `archive: { id, name, currency, rate } | null`.
- `GET …/stats` and `GET / POST …/export(/send)` take `archive=<id>`.

## App

- **The prompt** (`ArchivePrompt`): on the group page once everyone is settled and the ledger has
  records, asked the way `TimezonePrompt` asks. 封存 N 筆 opens the confirmation for every
  record; when they don't pass `selectionProblem` (settled within the balance's rounding but not
  the archive's) it links to the selection page instead. 不用 is remembered on the device per
  group and record count (`archivePromptKey`), so it comes back only once the ledger has
  changed and is settled again.
- **The confirmation** (`ArchiveDialog`, shared by the prompt and the selection page): name
  (filled in with `defaultArchiveName`), counts, period, currency and 結算方式, and that it can't be undone.
- **Pages**: 已封存的帳 (`ArchiveListPage`, `/{mini,app}/groups/[id]/archives`, a row in
  群組設定 and a link under an empty current ledger), 封存紀錄 (`ArchiveSelectPage`,
  `…/archives/new`), one archive (`ArchiveDetailPage`, `…/archives/[archiveId]`, with 改名,
  合併另一本進來 (`ArchiveMergeDialog`, archives in another currency disabled) and 動態紀錄 in
  its ⋯ menu). The detail page reuses the group page's list (`RecordList.tsx`:
  `useRecordList` + `RecordListSection`) with `archive=<id>`, so filters, 總額 / 淨額 and
  只看我的 work there too; its filter is kept under its own sessionStorage key
  (`expenseFilterKey(groupId, archiveId)`).
- **Read-only forms**: the detail endpoints return `archive` (`ArchiveRef`: id, name, currency,
  frozen rate; required on each form's `Initial`). With it, the expense, repayment and refund
  forms put their fields in a disabled `fieldset`, drop 儲存 / 刪除 / 記一筆退稅 and the rate
  field, and show `ArchivedRecordNote` (the archive's name and the converted amount at the
  frozen rate).
- **統計 and CSV**: `LedgerSelect` (目前的帳, or one archive with 「N 筆 · from – to」 and its
  currency when it isn't the group's), shown once the group has an archive. 統計 passes
  `archive=<id>`, reads in the archive's currency and counts presets back from its last day;
  picking an archive starts at 全部. The CSV is one ledger (`?archive=<id>` on the download and
  the send). Beancount always includes archived records (scope `all`), by decision: it is a
  personal ledger that must keep adding up.

Wording shared between these is in `src/lib/archive-text.ts`.

## Chat and MCP

- **Cards.** An archived record's card (`renderCard`) and settlement or refund notice keep their
  text, add 「已封存在「X」，不能再修改」 (`formatArchivedLine`) and keep only one button,
  `BTN.appView` (在 App 中查看), the record's deep link. Converted amounts use the frozen rate in
  the archive's currency. Archiving refreshes only the newest `CLAIM_NOTICE_LIMIT` cards
  (edit-only, for the chat's rate limit); older cards keep their buttons, which answer
  `TOAST.archived`. Renaming an archive refreshes the same newest cards.
- **Notices.** Archiving and merging post one message each (`announceArchive`,
  `src/lib/archive-notice.ts`; text in the pure `archive-notice-text.ts`) through
  `sendToGroupChat`, in `after()`. Archiving's is one line, 「A 封存了 N 筆：X」 (no period, no explanation: the moved cards and
  `/help/archives` say what archiving means), and has
  `BTN.openApp` (開啟揪帳) opening the archive page (`archiveLink`,
  `startapp=group_<chatId>_arc_<id>`, surfaced as `activeArchiveId`); merging's (「A 把「X」併進「Y」」
  and the size and period after) has no button.
- **MCP** reads only: `list_archives`, `list_records` with `archiveId` (without it, the current
  ledger), and `get_record` adds `archive` (id, name, currency, frozen rate). Writes answer
  `archived`. Archiving stays in the App.

There is no bot `/archive` command, by decision.
