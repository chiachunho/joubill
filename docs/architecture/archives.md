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
- The period is the first to last record day; with no name given the archive is named after it.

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
  `expenseTotal` (expenses minus refunds at the frozen rates).
- `POST /api/groups/[id]/archives` — `{ recordIds, name? }`; 201, or 409 when the selection
  doesn't balance, splits a refund, or changed.
- `GET /api/groups/[id]/archives/candidates` — the current ledger's records with each person's
  net on each, for the selection page.
- `GET` / `PATCH /api/groups/[id]/archives/[archiveId]` — one archive; rename.
- `POST /api/groups/[id]/archives/[archiveId]/merge` — `{ fromArchiveId }`.
- `GET …/expenses` and `…/expenses/facets` take `archive=<id>`; the summary is in the archive's
  currency at the frozen rates.
- The record detail endpoints return `archive: { id, name } | null`.

## Not done yet

The App pages (list, selection, archive view, read-only forms), archived cards in the chat, MCP
reading archives, and which archives the CSV / beancount exports include. Still to decide:
whether stats can show an archive, and a bot `/archive` command.
