---
paths:
  - "src/lib/notify.ts"
  - "src/lib/notice-thread.ts"
  - "src/lib/group-notice-thread.ts"
  - "src/lib/record-notice.ts"
  - "src/lib/receipt-*.ts"
  - "src/lib/tg-photo-sign.ts"
  - "src/app/api/tg-photo/**"
  - "src/app/api/tg-upload/**"
  - "src/lib/photo-shrink.ts"
  - "src/bot/expenseCard.ts"
  - "src/bot/commands/topic.ts"
  - "src/bot/commands/receiptUpload.ts"
---

# Group chat messages and receipts

**記帳通知發送位置** (`groups.notice_thread_id` / `notice_thread_name`) is the forum topic of the chat that messages with **no conversation to answer** go to: cards and notices for records made in the App, Web App or MCP, a CSV sent from the App, the group-deletion notices, the unlink farewell. A command typed in the chat is still answered where it was typed (grammY's `ctx.reply` keeps the topic), by decision. Rules:

- **Every send into a group's chat that isn't a `ctx.reply` goes through `sendToGroupChat` (`src/lib/notice-thread.ts`)** with a `ChatTarget` from `chatTargetOf(group)`. A send that forgets it doesn't fail, it lands in General. When Telegram says the topic is gone (`isThreadGoneError`: deleted, closed, topics off), it clears the setting only if it is still that topic, tells General once (`threadGoneNotice`) and sends there; no audit row, since there is no actor. Edits and deletes use `message_id` only, so an old card stays where it was.
- Changing it goes through `changeNoticeThread` (`src/lib/group-notice-thread.ts`), shared by the bot's `/topic` buttons and `DELETE /api/groups/[id]/chat/topic`; it logs `notice_thread_changed` (`{kind:'noticeThreadChanged', from, to}`, topic names, null = General) and logs nothing for a no-op. It lives apart from `notice-thread.ts` because `notify.ts` imports that module and `record-mutation.ts` imports `notify.ts`.
- The Bot API can't list a chat's topics, so a topic is **chosen only in Telegram**: `/topic` typed inside it (`src/bot/commands/topic.ts`) shows a panel, and its button reads the topic and name from the message it sits on (`topicOf`: the name comes from the topic's creation message, which every topic message replies to). The App can only show it and put it back to General. A `forum_topic_edited` service message keeps the stored name in step.
- The setting belongs to the chat: `noChatColumns()` and `telegramChatColumns()` reset it, so unlinking, `/link` and a supergroup migration never carry a thread id into another chat (`/link` then copies over the topic the chat's own row had, since that is the same chat). Don't spread `telegramChatColumns` into an upsert that only touches an existing group.
- Wording that appears in both the bot and the App (`NOTICE_THREAD_PURPOSE`, `topicName`, `threadGoneNotice`) is in the pure `src/lib/topic-text.ts`, which the client can import.
- The App side is the Telegram 群組 page (`GroupTelegramPage` + `TelegramChatSettings`, `/{mini,app}/groups/[id]/settings/telegram`), the single entry in 群組設定 for binding, unlinking and this setting. `GET /api/groups/[id]/chat` asks Telegram for `is_forum` on every read (topics can be switched on any time); the section shows when the chat is a forum or a topic is still set.

## Receipt photos (`src/app/api/tg-photo/` and `src/app/api/tg-upload/`)

Receipts are stored on Telegram's servers — only the permanent `file_id` is persisted. An expense can have **up to 5 receipt photos**, stored as rows in `expense_receipts` (`position` sets display order). The legacy single-photo column `expenses.receipt_file_id` still exists and is written by the bot's `/add`; the expenses API merges it with `expense_receipts` rows. Serving goes through the `/api/tg-photo` proxy (accepts `?fileId=` or `?path=`) so the bot token never appears in client URLs. **Every proxy link is signed** (`src/lib/tg-photo-sign.ts`: HMAC keyed off the bot token over the file id or path, built and verified in one file): `<img>` can't send the Mini App's `Authorization` header, so the proxy can't ask for a login, and the signature is what stops a leaked `fileId` or a guessed `photos/file_N.jpg` path from reading receipts. Authenticated routes mint the links (`receiptUrls` on the expense detail response, `url` from `/api/tg-upload`, avatar and group-photo URLs); a new place that shows a Telegram photo must use `receiptPhotoUrl` / `pathPhotoUrl`, never build `/api/tg-photo?…` by hand. The proxy rejects `..` in paths, forces an image content type, sets `nosniff` and caches `private`.

Upload flow (Mini App and Web App): `shrinkPhoto` in the browser (`src/lib/photo-shrink.ts`, issue #199: Vercel refuses a body over 4.5 MB before the route runs; a new upload path goes through it too, as the group picture does) → `POST /api/tg-upload` (auth-protected) → `sendPhoto` to the private storage channel → returns `file_id` → saved with the expense.

Upload flow (bot): photo sent as a caption `/add …` stores `file_id` directly — the caption path goes through the same `handleAddParsed` as a text `/add`, so mentions and the ☰ 調整 panel work identically (only multi-photo albums are refused). The "⊕ 收據" inline button on the card triggers a ForceReply prompt; the reply photo is matched via `receipt_awaiting`.

Upload flow (MCP): `add_expense` `images` or `attach_receipt` → the same `uploadReceiptPhoto` → `addReceipts`; see `mcp.md`.

## Group messages for records (`src/lib/notify.ts` + `src/lib/record-notice.ts`)

Every record — **expense and settlement alike** — owns exactly **one** message in the Telegram group chat for its whole life, tracked by `expenses.notice_message_id`. A new one is posted in the group's 記帳通知發送位置 topic through `sendToGroupChat` (see `database.md`):

- **created** → send it, remember the `message_id`
- **edited** → `editMessageText` that same message in place (never a second message)
- **deleted** → the message is **kept** and edited into the struck-through `🗑 <s>晚餐　600 TWD</s>` / `X 記錄 · Y 刪除` tombstone, with its inline keyboard dropped
- **restored** → the tombstone is edited back into the record's message (`logRestored`), or a new one is posted when it can't be

This is what connects the two front ends to the chat: editing an expense in the Mini App refreshes the **same card** `/add` posted, and deleting it from either side leaves the same tombstone.

**There is exactly one renderer per message, and that matters more than it looks.** An expense renders as the expense card (`renderCard`, `src/bot/expenseCard.ts`) — the same text and buttons `/add` posts. A second, simpler renderer for "the notification" would silently downgrade a card into a plain line (losing ☰ 調整, the `≈` conversion line and the `×n` weights) the first time someone edited from the app. So `renderCard` takes a `CardOrigin` (`{ botUsername, chatId }`) rather than a `BotContext`, which is what lets an API route handler render the identical card without an update to hang off. `src/lib/record-notice.ts` holds only what the card doesn't cover: `formatSettlementNotice` (settlements have no card) and `formatDeletedNotice` (shared by both kinds); both are pure and unit-tested.

`/add` binds its own card with `rememberNoticeMessage` right after `ctx.reply`, so a bot-created expense never gets a duplicate — and since `receiptUpload.ts`'s photo-caption path delegates to `handleAddParsed`, that one call site covers every bot-created expense. Everything created from the Mini App / Web App is sent by the API route handler.

`src/lib/notify.ts` does the delivery: `loadNoticeRecord` / `sendRecordNotice` / `updateRecordNotice` / `markNoticeDeleted`, all of which swallow their errors — a kicked bot or a manually deleted message must never fail the API request. An edit falls back to posting a fresh message (and re-remembering it) when there is nothing editable; Telegram's `message is not modified` rejection is treated as success, not a reason to re-post. An edited card re-renders in `default` mode, so a card left open on the ☰ panel collapses back to the summary — the panel mode is UI state, not part of the record.

Three things to keep in mind when touching this:

- **Deletes must snapshot first.** Call `loadNoticeRecord` _before_ deleting the row — the record, its creator and its `notice_message_id` are gone afterwards. Both the bot's `del_exp` callback and the API's `DELETE` do this.
- **The tombstone's attribution is load-bearing.** `formatDeletedNotice` names what went, who recorded it and who removed it. That is what stands in for the per-record owner lock this app deliberately doesn't have (see `records.md`) — don't quietly reduce it to "已刪除".
- **Silence is inherited.** Messages are silent because `silenceSends` (`src/bot/api.ts`) stamps `disable_notification: true` on every `send*` call, both on the bot's own api and on `getBotApi()` (the handler-free api the records layer sends through, kept in a leaf module so the records layer never imports the bot's commands; `import-x/no-cycle` in `pnpm lint` fails a loop). Nothing in `notify.ts` sets it explicitly, so removing that transformer would un-silence every one of them.

Deep links: the card's App 編輯 uses `?startapp=group_<chatId>_exp_<id>`, a settlement notice `_stl_<id>` — both parsed in `src/lib/auth/index.ts`, surfaced as `activeExpenseId` / `activeSettlementId` by `/api/me/groups`, and redirected in `GroupsHome` (`src/components/pages/GroupsHome.tsx`, shared by `/mini` and `/app`). An expense payload ending in `_rcp` (`expenseReceiptsLink`, the MCP tools' `telegramUrl`) also sets `activeFocus: "receipts"`, which opens the form at the receipt photos. A `startapp=join_<code>` link (`joinLink` in `deep-link.ts`) is the third payload: `parseStartParam` returns a `kind: "join"` result, `getAuth` carries only the normalised code as `inviteFromParam` (surfaced as `activeInviteCode`) and **never joins at auth time**, and `GroupsHome` sends the viewer to `<basePath>/join/<code>` so they see the preview and confirm. The ⊗ 刪除 button on both is the same `del_exp:<id>` callback, group-scoped and (per the policy above) not owner-gated.
