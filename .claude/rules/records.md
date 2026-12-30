---
paths:
  - "src/lib/records/**"
  - "src/lib/record-*.ts"
  - "src/lib/refund.ts"
  - "src/lib/archive*.ts"
  - "src/lib/ledger.ts"
  - "src/lib/archives.ts"
  - "src/bot/expenseEdits.ts"
  - "src/bot/commands/deleteExpense.ts"
  - "src/components/**/ExpenseForm.tsx"
  - "src/components/**/SettlementForm.tsx"
  - "src/components/**/RefundForm.tsx"
  - "src/components/**/Archive*.tsx"
---

# Records: permissions, writes, refunds, notes, archives, audit log

## Who may edit or delete a record

**Group membership is the only gate — there is no per-record owner lock, and adding one back is a decision to re-open, not a cleanup.** Any member can edit or delete any expense or settlement in a group they belong to; `assertGroupMember` is the whole check.

The case that decides it is "A recorded 800 as 300 and B is standing right there": with an owner lock B can only ask A to fix it, and A may be asleep, driving, or already out of the group. [Splitwise has taken the same position for over a decade](https://kb.splitwise.com/groups/can-i-prevent-group-members-from-changing-expenses-or-set-permissions) — _anyone involved should be able to correct mistakes and fix errors_ — against steady requests for permissions.

What replaces the lock is **attribution**:

- `expenses.createdBy` is returned by the expense and settlement endpoints — **including the `[expenseId]` / `[settlementId]` detail ones, which is where the edit forms actually read it from** — and the shared `ExpenseForm` / `SettlementForm` render 由 X 記錄 next to the destructive actions. `Initial.createdBy` is deliberately required rather than optional: it shipped optional once and the whole feature silently rendered nothing because only the list endpoints had been updated.
- Deleting someone else's record names them in the confirm dialog; the bot's ⊗ 刪除 leaves a message saying what went, who recorded it and who removed it, so the chat itself is the audit trail.

- **Every change is logged** (`record_audit_log`), which is what makes "anyone may edit" answerable after the fact rather than just permissive. See "Audit log" below.

A **group-level** role (Settle Up's read-only vs edit) was proposed as #123 and closed as not needed (2026-11-10). It remains the sane way to add restriction if it's ever wanted again — permission belonging to a person's standing in the group, not to who typed a given row. Don't reintroduce `createdBy` gating for it.

`group_members.status` (`active` / `inactive`) is unrelated: that controls _who is counted in a split_, not who may change records.

**404 on delete is now an ordinary outcome**, not an anomaly — two people can have the same record open. `deleteErrorMessage` (`src/lib/api-error.ts`) maps a status to a message and must never tell the user to retry something that cannot succeed.

**Refunds are expenses too (issue #178).** Money that came back on an expense (a tax refund, 退稅) is a `type='refund'` row with `refund_of_expense_id` pointing at its expense (`type='expense'`, same group). Its payers are the people it is shared back to (what each gets back) and its one split is the person who received it, so balance / FX / settle-up need nothing new. Rules that are easy to break:

- **Writes go through `src/lib/records/refund.ts`** (`createRefund` / `updateRefund`, delete via `deleteRecord(…, "refund")`). Pure math is `src/lib/refund.ts` (`ratioShares`: whole cents, largest remainder, ties by user id).
- `refund_split` `'ratio'` (default) is shared back in the expense's split proportions and **recomputed whenever that split changes**: `syncRefundsOf` runs after `updateExpense` and after the bot's `writeSplits` / `setExpenseAmount`. A new path that changes an expense's splits calls it too. `'custom'` is left alone.
- **`refund_of_expense_id` has no cascade, by decision.** Deleting an expense runs `deleteRefundsOf` first (in `deleteRecord` and the bot's `del_exp`), so each refund gets its own audit row (`cause: "parent_deleted"`) and tombstone; a path that forgets fails on the key instead of erasing them silently. Deleting a whole group in one statement is fine.
- An expense's own history (`loadRecordHistory`) includes its refunds' rows, found by `refundOf` in their snapshots (so a deleted refund still shows); `ActivityList` marks them and links them to the refund's history (`currentRecordId`). An expense never edited but with refunds shows a grey 變更紀錄（含 N 筆退稅） link where 最後由…修改 would be.
- A cascade write is logged with a cause (`logUpdated` / `logDeleted` `opts.cause`, stored on the snapshot as `cause`), which the history shows as 隨支出的分攤重算 / 隨支出一起刪除 / 隨支出一起復原.
- FX: a refund follows the same rules as any record (typed pin, else group rate, else the market rate on its own day; a pin paused under 保留各幣別 kept on edit through `resolveUpdateFx`). It is **not** tied to its expense's rate, by decision. Rate locks and their counts treat refunds like expenses.
- Deleting an expense locks it and re-checks inside its delete transaction (`assertNoRefundsLeft`), and `createRefund` locks the expense before inserting, so a refund recorded mid-delete answers 409 (bot: an alert to press again) instead of failing on the key.
- Kind wording comes from `RECORD_KIND_LABEL` / `recordKind` (`src/lib/record-notice.ts`); never `type === "settlement" ? … : 支出`, which reads a refund as an expense. The group notice is `formatRefundNotice` (no emoji), deep link `…_rfd_<id>` (`refundLink`).
- Stats count a refund against the group total and against each member's share (their payer leg); the 誰付得最多 ranking ignores refunds. Beancount: `recordPostings` has its own refund branch (Expenses down, Cash in for the recipient).
- UI: the expense form's quiet green 「＋ 記一筆退稅」 under 參與者 (not next to the grey 最後由…修改 › link) and an 已退稅 card per refund; `RefundForm` (`/{mini,app}/groups/[id]/expenses/[expenseId]/refunds/new`, `/{mini,app}/groups/[id]/refunds/[refundId]`); the list row marks it with `RefundIcon`. The receipt field is the shared `ReceiptPhotos`. Bot: `⊕ 退稅` in the ☰ 調整 panel (`exp:rfd`), a ForceReply for the amount; MCP: `add_refund`, and `update_record` takes `receivedBy` / `refundSplit` / `shares` for a refund. A new refund lands with the expense's payer (largest share) unless told otherwise, on every surface.

**備註** (`expenses.note`, nullable text, ≤ `NOTE_MAX` = 1000) is optional free text on both expenses and settlements, beside the one-line `description`. In the forms it is folded behind a ＋ 備註 link in the 說明 (expense) or 日期 (settlement) label row and opens by itself when the record has one; folding keeps the text (`src/components/mini/NoteField.tsx`, shared by both forms). In a request body it goes through `noteSchema` (`src/lib/zod.ts`): **absent means keep the stored note**, `null` or blank clears it, and it is trimmed, so the column never holds `""`. That "absent = keep" rule is what lets the bot's panel, older clients and MCP edits that don't mention it leave it alone; don't make the field required or default it to null on update. The card and the settlement / refund notice only **mark** it with a ✎ after the description, like the App list's pencil, and never write the text out (`noteMark`, `src/lib/record-notice.ts`), by decision: a 1,000-character note made a card long. It is marked in the group list, diffed in the audit log (`key: "note"`; snapshots from before it have no key and read as none), searched by MCP `list_records`' keyword, written as the CSV's last column and as beancount `note` metadata. `/add` has no syntax for it, by the one-line-grammar rule above.

## Record writes (`src/lib/records/`, issue #148)

Creating, editing and deleting an expense or settlement lives in one place: `createExpense` / `updateExpense` / `createSettlement` / `updateSettlement` / `deleteRecord`. Each takes already-validated input (`expenseInputSchema` / `settlementInputSchema`) and a `RecordContext` (`{ actor, api? }`), and does the membership check on the people involved, the FX pin (`resolveRecordFx`, `resolveUpdateFx`, which keeps a pin paused under 保留各幣別 (`keepsDormantPin`, `src/lib/records/shared.ts`)), the transaction and the `logCreated` / `logUpdated` / `logDeleted` call. The REST route handlers only do auth, `requireId`, `safeParse` and one call; the MCP server (issue #147) is a second caller. Two copies of this logic would drift without an error (payer/split sums, `SUPPORTED_CURRENCIES`, pinned rates, the date and the group's zone), which is the sharing rule's test. The functions throw `HttpError`s (`BadRequestError`, `NotFoundError`) that `withAuth` already answers, and keep the order the routes always had: body 400, record 404, from≠to 400, users-not-in-group 400. `api` defaults to the bot's; `null` means the caller renders the group message itself. The bot's panel edits stay in `src/bot/expenseEdits.ts`, since they render the card in modes this layer must not flatten.

## Restoring a deleted record (`src/lib/records/restore.ts`)

`logDeleted` copies the whole record into `deleted_records` in the transaction that deletes it; `restoreRecord` puts it back under the same id and removes the copy. Any member may, with no time limit (Jeffery's decisions, 2026-12). A table rather than `expenses.deleted_at`, so no query of `expenses` has to remember deleted rows.

- **Delete a record only through `logDeleted`**: a bare `tx.delete(expenses)` can't be undone by anyone. (`deleteGroup` is the exception: nothing is left to restore into.)
- `data` (`src/lib/deleted-record.ts`) carries every `expenses` column the table doesn't hold itself, so a new column is kept without a change; one stored as a `Date` must be parsed on the way back, and a new child table of `expenses` must be added to both `saveDeletedRecord` and `insertRecord`. `e2e/app-restore.spec.ts` compares whole rows.
- `with_parent` marks a refund deleted by its expense's delete: those come back with the expense, one deleted on its own doesn't. A lone refund needs its expense live and unarchived, and a `'ratio'` one is recomputed from the expense's current split.
- Refused (409) with `RESTORE_REFUSED` / `membersLeftText`, whose text every surface shows as is. People are ids in JSON with no foreign key: merging rewrites them (`repointDeletedRecord`, called by `repointUserReferences`), and a removed placeholder's name is read from the audit log.
- A group rate change treats deleted records like live ones (`rate-lock.ts`: `deletedUpdates`, `clearPins`), so one restored later converts like its neighbours. A pin for another 結算貨幣 is dropped on restore. `ensureGroupRate` runs, as for a new record.
- Bot: ↺ 復原 on the tombstone (`restoreKeyboard`, `src/bot/commands/restoreRecord.ts`), checked by `groupForButton` like ⊗ 刪除. MCP: `restore_record`, whose dry run (`previewRestore`) is the real restore rolled back.
- UI: `GET …/activity?record=` answers `restorable`, and the 變更紀錄 page shows 復原這筆… while it is set; records deleted before the table existed have none.

## Audit log (`src/lib/record-mutation.ts` + `record-audit.ts` + `record-history.ts`)

Every create, edit, delete and restore of a record is logged to `record_audit_log` with
who did it, from which surface (`bot` / `app` / `mcp`; an `mcp` write also carries `mcp_connection_id`, `ON DELETE SET NULL`), and a full before/after snapshot. This is the
accounting half of "any member may edit anything" — without it, relaxing the
owner lock would mean changes are both unrestricted _and_ untraceable.

**Audit, the group message and push are one layer, on purpose. Do not split them.**
`logCreated` / `logUpdated` / `logDeleted` / `logRestored` write the log _and_ drive
`src/lib/notify.ts`. The mutation sites are spread across many route
handlers and bot callbacks; a standalone `logAudit()` next to each would
eventually be forgotten somewhere, and a missing audit row is invisible.
Fusing it to the one thing those sites already cannot skip — keeping the
Telegram message in sync — means forgetting shows up the same day, as a message
that stops matching the record. `actor` is a required argument for the same
reason: the compiler asks "who did this?" at every call site. Push notifications
(`queueRecordPush`, see `push-exports.md`) ride on the same calls, so a
mutation site can't forget them either.

Passing `api: null` says the caller owns the group message and will render it
itself (the bot's panel buttons, which re-render the card in a mode this layer
must not flatten; and `/add`, which posts the card it just built). **The log is
written either way** — there is no call shape that logs nothing.

Other things to know:

- **`record_id` has no foreign key, deliberately.** `ON DELETE CASCADE` would
  erase "who deleted this" at the exact moment that row becomes the only
  evidence. `group_id` _does_ cascade — deleting the group should take its log.
- **`src/bot/expenseEdits.ts` exists because of an import cycle.** `notify.ts`
  imports `expenseCard.ts` to render a card from a route handler, so that module
  has to stay a dependency-free leaf. Every bot write to an existing expense
  therefore lives in `expenseEdits.ts`, which may import `record-mutation.ts`.
- **Group-level membership events** use `recordType: 'group'` with no record id: `timezone_changed` (`{kind:'timezoneChanged', from, to}`), `group_renamed` (`{kind:'groupRenamed', from, to}`) and `group_photo_changed` (`{kind:'groupPhotoChanged'}`, web groups only), `member_joined` (payload `{kind:'memberJoined', inviterId, inviterName}`, name captured as it was then), `invite_reset` and `member_claimed` (`memberClaimed`: the placeholder's name, claimer, and the rewritten `recordIds`, so `loadRecordHistory` can show it on each of those records via a `@>` check, like rate locks; the feed reads "X 認領了 Y", or "把 Y 合併到 Z" when the merger isn't the claimer). `GroupEventPayload` has its own guard (`isGroupEventPayload`); `record-history.ts` must branch on it before `summariseRecord`, which would otherwise read the payload as an expense snapshot.
- **A rate lock is logged once for the group, not once per rewritten record**
  (`recordType: 'group'`, `record_id: NULL`) — fanning fifty rows out would bury
  the day's real edits. The affected ids ride in the JSONB payload so a single
  record's history can still explain why its converted amount moved;
  `loadRecordHistory` matches them with a `@>` containment check. Clearing records'
  own pins (`rate_pins_cleared`, `RatePinsClearedPayload`: cause, the cleared
  rates and ids) is logged the same way. `record_audit_log.actor_id` is nullable
  for the one writer with no person behind it (`migrations/0011` relaxes it;
  `migrations/0012` writes it); the feed shows 系統. **A new payload kind
  reaches the previous release's feed during the deploy**, so a migration that writes
  one waits a release.
- **A new action goes in `AUDIT_ACTIONS`** (`record-audit.ts`), and must fit
  `record_audit_log.action` (`varchar(32)`; `record-audit.test.ts` checks): `writeLog`
  swallows a failed insert, so a too-long action is an event that is never written.
- **An empty diff writes no row.** The expense PATCH replaces payers and splits
  wholesale on every save, so `diffRecords` (pure, unit-tested) decides whether
  anything a reader cares about actually moved.
- Snapshots reuse `NoticeRecord` plus a few columns, so the log can't drift into
  describing records differently from the chat message. Names are captured as
  they were then — that is the point of a log.
- Retention is unbounded. At this app's scale that's fine; if it ever isn't, null
  out `before`/`after` on old rows rather than deleting them, since the row
  itself is the evidence.

Surfaces: both record forms show 由 X 於 T 記錄 and, once edited, a tappable
最後由 Y 於 T 修改; `/{mini,app}/groups/[id]/activity` is the group feed, and the
same page with `?record=<id>` is one record's history. Rows there (including a deleted record's) link to that history through `recordHistoryHref` (`src/lib/activity-link.ts`), which also carries a `from` page, so 返回 goes back to the edit form or the feed that opened it; the same file parses `from` and accepts only a page inside the same group and front end (anything else falls back to the group home). A row shows its time top-right and `›` bottom-right in a column of fixed width, so rows without a link keep their time aligned.

## 封存的帳 (`src/lib/ledger.ts`, `src/lib/archives.ts`, `src/lib/archive-plan.ts`, issue #210)

Records that net to zero for everyone can be moved out of the group's current ledger into an archive (`ledger_archives`, `expenses.archive_id`), frozen at that day's rates (`expenses.archived_rate`). Full design in [`docs/architecture/archives.md`](docs/architecture/archives.md). The rules that are easy to break:

- **No query filters `expenses` by group itself**: it picks `currentLedger` / `archiveLedger` / `ledgerOf` / `anyLedger` from `src/lib/ledger.ts` (`ledger-coverage.test.ts`). Balances, stats, rate locks, pin clearing, record counts and the list mean the current ledger; a lookup by id, deleting a group, merging people and the member-removal check mean any.
- **An archived record is read-only on every surface through one check**: `lockUnarchived`, called by `logUpdated` / `logDeleted` after the row lock, and `createRefund`'s `lockParent`. A new write path to an existing record goes through those, as it already must for the audit log. The error is `ArchivedRecordError` (409); the bot answers `TOAST.archived`, MCP the `archived` code.
- `resolveRate` returns `archived_rate` first when it is set; read an archive's amounts in its own `settlement_currency`, never the group's current one.
- A selection must balance within `DUST_CENTS` and keep each refund with its expense (`selectionProblem`), checked again after the locks in `createArchive`. There is no un-archive, by decision; `mergeArchives` (same settlement currency only) is the remedy for archiving twice.
- `ledger_archives.created_by` is moved in `repointUserReferences`.
- **App**: the group page asks to archive once everyone is settled (`ArchivePrompt`, 不用 kept per group and record count); 已封存的帳 / 封存紀錄 / one archive are `ArchiveListPage` / `ArchiveSelectPage` / `ArchiveDetailPage`, sharing `ArchiveDialog`. The archive page reuses the group page's list through `RecordList.tsx` (`useRecordList({ groupId, archiveId })` + `RecordListSection`), never a copy of it. A record's form is read-only when its detail's `archive` (required on `Initial`) is set: fields in a disabled `fieldset`, no 儲存 / 刪除 / 記一筆退稅 / rate field. 統計 and the CSV take one ledger through `LedgerSelect` (`archive=<id>`); Beancount always includes archived records. Wording is `src/lib/archive-text.ts`. No bot `/archive` command, by decision.
- **Chat and MCP**: an archived record's card and notice keep only `BTN.appView` plus `formatArchivedLine`; archiving and merging post a notice through `announceArchive` (`src/lib/archive-notice.ts`; archiving's carries `BTN.openApp` with deep link `archiveLink`, `…_arc_<id>`, merging's no button) and refresh only the newest `CLAIM_NOTICE_LIMIT` cards. MCP reads only (`list_archives`, `list_records` `archiveId`, `get_record` `archive`).

## No admin role

There is no admin anywhere in a group, by decision: any member, including one who was set inactive, may set any member (themselves included) active again. Don't add admin-only gates on member status or group settings.
