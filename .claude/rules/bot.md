---
paths:
  - "src/bot/**"
  - "src/lib/parseAdd.ts"
  - "src/lib/parseMentions.ts"
  - "src/lib/buttons.ts"
  - "src/lib/expense-card-text.ts"
  - "src/lib/deep-link.ts"
  - "src/lib/money.ts"
  - "src/lib/group-delete-notice.ts"
  - "src/lib/topic-text.ts"
  - "src/app/api/telegram/**"
  - "scripts/set-*.ts"
---

# Telegram bot (`src/bot/`)

`src/bot/index.ts` exports a lazy singleton `getBot()` — the bot instance is not created until the first webhook hit, so `TELEGRAM_BOT_TOKEN` doesn't need to exist at build time. Middleware runs in registration order: `chatMigration` → `registerUser` → `trackMembership` → commands.

Two middleware layers auto-populate the DB:

- `registerUser` — upserts the `users` row for any message sender
- `trackMembership` — upserts the `group_members` row

## Membership tracking is event-sourced, and cannot be backfilled

The Bot API has **no "list chat members" endpoint** (only `getChatMemberCount`, `getChatAdministrators`, and `getChatMember` for an id you already have), so `group_members` is assembled from whatever events happen to arrive. Four sources, in the order a person is most likely to hit them:

1. `registerUser` — the sender of any group message or callback query the bot actually receives, which under **privacy mode** (BotFather's default) is only slash commands, @mentions of the bot, and replies to the bot's own messages. So this is "anyone who has used the bot", _not_ "anyone who has talked in the group" — turning privacy mode off widens it to every message at the cost of the bot reading all group chat. Explicitly **not** `chat_member` updates: there `ctx.from` is whoever caused a status change, so seating them would add a lurker the moment they leave, or an admin for kicking someone. A spurious `group_members` row silently enlarges every equal split.
2. `trackMembership` on `new_chat_members` — the service message for someone added after the bot joined.
3. `trackMembership` on `chat_member` — every member status change, including invite-link joins; registers the _target_, and only on an absent → present transition. **Not delivered by default**: requires `chat_member` in `setWebhook`'s `allowed_updates` (`scripts/set-webhook.ts`) _and_ the bot being a group administrator.
4. `/join` (`src/bot/commands/join.ts`) and `forwardJoin` — manual, for people none of the above caught. **`/join` means "reply to their message, then type `/join`"** — that is the only form the help text, the usage message and the command menu mention. One person per reply, and privacy mode means it must be the `/join` command carrying the reply; a bare reply to another user never reaches the bot.

Two limits worth knowing before trying to "just add everyone":

- **Group creation emits no roster.** MTProto's `messageActionChatCreate` carries the initial participant list, but the Bot API flattens it to `Message.group_chat_created = true` and drops the users. Adding the bot while creating the group registers only the creator.
- **Mentioning can't identify anyone who has a username.** The two mention entity kinds are not equivalent: `text_mention` carries the full `User` object, while `mention` is the bare text `@handle` and there is no username → id lookup. Which one you get is not your choice — Telegram rewrites an @-list pick into a plain `@username` for any account that has one, leaving `text_mention` for the handle-less few. `src/lib/parseMentions.ts` splits them; `/join` still accepts `text_mention` because it costs nothing, but **does not advertise it**, since instructing users to "pick from the @ list" mostly sends them down a path that silently produces the unusable kind.

**`/join` deliberately does not resolve a typed-out `@handle` at all.** The only available guess is a match against `users.username`, which is neither unique nor live — it refreshes only when its owner next touches the bot — so a handle that has changed hands quietly seats the wrong person, and `getChatMember` can't catch it because the stale account is usually still in the chat. `parseMentions` still returns the handles, but purely so `/join` can tell the sender they did nothing and point at the reply form. Everything `/join` _does_ resolve goes through `getChatMember` before being seated, so it can't put a non-member into balances.

`/add` is a separate case and still accepts `@handle` (`src/lib/parseAdd.ts` → `resolveParticipants` in `src/bot/commands/add.ts`): its lookup is scoped to the group's **existing members** rather than all users, and a miss is a visible error rather than a silent wrong-person insert.

**Anything that seats someone in `group_members` from message content goes through `verifyInChat` (`src/bot/membership.ts`) first** — that's `/join`, and `/add`'s `text_mention` auto-registration. A `text_mention` entity survives copy/paste and forwarding, so it can name a person who was never in the chat, and only `getChatMember` can tell. Presence is three-valued: a transient API failure is indistinguishable from "never a member", so `unknown` does **not** seat.

**`getChatMember` is only trustworthy about other people when the bot is an administrator.** The Bot API guarantees it "for other users if the bot is an administrator in the chat"; a non-admin bot doesn't fail loudly, it can answer `left` for someone who really is a member — a confident wrong answer the call site can't detect. Since admin rights are optional for this bot (see `docs/DEPLOYMENT.md`), **any code that would refuse an action on a negative result must gate on `canVerifyMembership` first**. Both callers do, and both resolve the same way when the answer is untrustworthy: seat the person and rely on the user's intent. `/join`'s sender deliberately replied to someone and typed the command, and `/add`'s job is to record the expense — either signal beats an answer known to be unreliable. The spurious-member risk this guards against needs a copy-pasted or forwarded `text_mention`, which is far rarer than a group that never promoted the bot.

The reply form is the escape hatch from both limits, and its guards live in `replyTargetUser` (`src/lib/parseMentions.ts`): messages posted on behalf of a chat (anonymous admin, channel) have no personal account behind them and resolve to nothing, while a reply to a forwarded message resolves to the member who posted it here, not the original author.

`src/bot/handlers/chatMigration.ts` follows the chat-id rewrite when a basic group is upgraded to a supergroup (`migrate_to_chat_id` / `migrate_from_chat_id`), repointing `groups.(chat_type, chat_id)` so the existing members and expenses aren't orphaned under the dead id. It **must stay registered before `registerUser`**, which would otherwise upsert an empty duplicate group row under the new id first. When a duplicate does exist, whichever side has no expenses is folded into the other (`absorbGroup` carries over members and rates rather than letting the cascade drop them); if both hold expenses it logs and bails, since merging two real ledgers can't be done safely without a human.

## `/add` and the expense card

**The text grammar is one line and that's on purpose: `/add <金額> [幣別] [說明] [@人 …]`.** Anything that would need memorising — who splits, per-person shares, changing the currency — is a _button_ on the expense card, not syntax. Don't grow the grammar; add a button.

- `src/lib/parseAdd.ts` — pure, unit-tested. Its job is **forgiveness**, not expressiveness: full-width characters, thousands separators (`1,200`), currency decorations (`$300`, `300元`, `€50`), `k`/`千`/`萬` multipliers and arithmetic (`150+200`, `(300+150)/3`) all parse. The arithmetic evaluator is a hand-written recursive-descent parser — **never `eval`**. Currency codes match `SUPPORTED_CURRENCIES` from `src/lib/zod.ts` and **nothing wider** — the bot must not create a record the Mini App form can't render or save (its `currency` is a `z.enum` over that same constant), and an unknown code makes `getRate` throw, which takes `/balance` and `/settle` down for the whole group. Amounts must end on whitespace, so `3杯咖啡` is rejected rather than read as 3. Error strings are plain text (no HTML) so the bot can echo user input without escaping.
- `src/bot/expenseCard.ts` — renders the card (text + keyboard) for any `CardMode` (`default` / `adjust` / `who` / `shares` / `currency` / `payer`) and owns split writing. The text itself is the pure `src/lib/expense-card-text.ts` (unit-tested): a headline `<b>說明</b>　誰 付 <b>金額</b>`, then **one person per line** (a long name in "A、B、C 各 200" wraps into something unreadable); with several payers each line reads `・小明 付 NT$3,000，分 NT$1,250`; every amount on the card carries the currency symbol. Panel hints are italic. The headline's `≈` amount converts through `resolveRate` (`cardConverted`), so it is the rate the balance uses: the record's own pin under 合併換算, the group rate under 保留各幣別. 份數 is a ⊖ / ⊕ pair per person (`exp:shrd` / `exp:shri`; the old cycling `exp:shrc` is kept for cards already in chats), because Telegram splits a row evenly and has no button width. `writeSplits` stores `share_type='equal'` when every weight is 1 and `share_type='shares'` + `split_value` otherwise, so the Mini App form round-trips the same input.
- `src/bot/commands/expensePanel.ts` — the ☰ 調整 callbacks. **The panel keeps no state of its own** — every tap re-reads the expense from the DB and re-renders, so old cards keep working and concurrent taps converge. **Every callback that names an expense id must check it belongs to `ctx.dbGroup`** (`guard()`, plus `del_exp`, `upload_receipt` and the ForceReply replies): callback data is just a string the client sends, so an id on its own would reach across groups. That check is the bot-side counterpart of the REST layer's `assertGroupMember` — it is _not_ an ownership check, see below. `editMessageText` is `.catch()`-ed because re-selecting the current value renders identical output, which Telegram rejects.
- **`selective` targets nobody on a prompt that replies to the bot's own message** (Telegram only targets @mentioned users and the sender of the replied-to message), so every prompt raised from a callback mentions the requester in its text instead of setting `reply_to_message_id`.
- 誰分 / 份數 recompute every share from weights, so they are only offered when `panelEditable` — i.e. every split is `equal` or `shares`.
- 誰付 (`payer` mode, `exp:pay` / `exp:payt`) replaces the sole payer, so it is only offered when `payerEditable` — exactly one `expense_payers` row. Multi-payer expenses keep their per-person contributions and are edited in the App. A Mini-App `exact`/`percent`/`adjustment` split carries per-person intent the panel can't express, so the buttons are hidden and ± 金額 rescales those amounts proportionally rather than flattening them.
- **A double tap delivers the callback twice.** A button that creates or sends something (a private pick) first claims its message — `deleteMessage` / `editMessageText` succeeding — and stops when that fails, or it runs twice.
- **grammY's `command()` also matches photo captions**, and `receiptUpload` runs before `addCommand` without calling `next()`, so a captioned `/add` only reaches `receiptUpload`; anything it returns early on is never answered.
- `src/bot/commands/add.ts` — the command, expense creation (`handleAddParsed`, also used by the photo-caption path in `receiptUpload.ts` and by a private-chat `/add`) and the ForceReply replies. Parse failures reply _with_ a ForceReply prompt so a mistake is one tap from a retry; so does a rejected ± 金額 / 其他… reply.

## Commands in a private chat

`/add`, `/balance`, `/settle`, `/list`, `/export` and `/app` also work in a private chat with the bot; `/join`, `/link`, `/topic`, `/unlink` and `/timezone` answer `GROUP_ONLY` there (they need the chat itself, or a change there would be invisible to the group). Rules:

- A private chat belongs to no group, so `pickGroup` (`src/bot/groupPicker.ts`) settles which: one group → that group; several → buttons `pick:<kind>:<group id>` (built and parsed in that file), handled in `commands/privatePick.ts`; none → `replyNoGroups` with ⊕ 加到群組. The group queries live in `src/bot/myGroups.ts` so tests can stand them in.
- **Every button that names a group goes through `groupForButton`**: in a group's chat it must be that chat's group, in a private chat the presser must be a member. That covers the pick buttons, 怎麼還 (`settle:<id>`), ⊗ 刪除 and the forwarded-message join (`fwd_join`), which previously checked nothing about the presser.
- A private `/add` is parsed before asking, and the picker replies to the command so the pick reads the text back off `reply_to_message` (nothing is stored). The record is created with `logCreated(ctx.api, …)`, so its card goes to the group's chat like an App-made record; the private chat gets "✓ 已記到「X」" plus the card text, with App 編輯 and ⊗ 刪除 but no ☰ 調整 (the panel works out its group from the chat). A delete from there uses `logDeleted(ctx.api, …)` so the group's card becomes the tombstone.
- A private `/balance` lists the person's own balance in each group (`myBalancesView`), each in that group's currency, never summed, and without the per-currency make-up (by decision; the group's button opens `balanceView`, which has it, and a person in only one group gets that group's `balanceView` straight away). A group's `/balance` under 保留各幣別 puts each person's make-up on a line of its own under them (`byCurrencyText`, read in the direction of 應收 / 應付); under 合併換算 it is unchanged. A private `/export` sends the CSV to the person, not the group.
- `/list`, `/balance` and `/settle` render through `src/bot/groupViews.ts` for both places, so the two can't drift. `/list` shows repayments as `💸 A → B` (it used to list them as unlabelled expenses).

## Bot wording

The owner's standing requirement (2026-11-09, the bot wording review that PR #166 applied): bot replies must be **clear, but not so wordy that they take over the chat**, since Telegram has no font sizes, only bold (「清楚明瞭的，但字不要太多佔版面，尤其 telegram 不支援 font-size 只有粗體」). The full explanation lives on the help site, one tap away.

1. **The first line is bold and says what this is and how much** (`<b>晚餐</b>　小明 付 <b>NT$600</b>`).
2. **The result first, then the next step, and only one path.** Alternatives go on the help site, not into the message.
3. **What can be a button is not taught in text** (開啟揪帳, ⊕ 加到群組, 怎麼還).
4. **A hint that must stay in the message is italic**, set apart from the record's own content (the ☰ 調整 panel hints).
5. **Buttons follow `BTN`** (monochrome symbols and colours, see "Shared bot pieces").
6. **Never only an emoji or an arrow**; a message or label always has words.
7. **Don't summarise what the lines below already show** (no 「3 人分」 above three names).
8. **Related buttons that fit share a row.**
9. **Copy the owner wrote is used as written** (the `/start` welcomes, the slogan).
10. **A prompt describes the mechanism that actually runs**: don't say 「回覆這則訊息」 when no reply is needed. A ForceReply prompt is deleted once it has been answered (`src/bot/commands/add.ts`), and must be checked in a real group to target the sender.

**Say nothing a reader can't act on.** Why something happens, what it means for the ledger, or a rule that already shows elsewhere belongs in the commit body or `/help`, not in the chat; a notice nobody asked for (the archive notice, the settlement notice) is one or two lines. When a message is longer than it looks like it needs to be, cut it before adding to it. The exception is state a reader needs to act correctly, such as an archived record's `formatArchivedLine` (see `records.md`).

**Before a new bot flow is accepted, show the owner the exact messages it sends, simulated end to end** (「你模擬一次給我看」).

## Shared bot pieces

The inventory for the bot side of "What to share" in CLAUDE.md — each of these was collapsed because its duplicate failed silently, not loudly:

- `src/lib/deep-link.ts` — the `startapp` payload, **built and parsed here**.
  `groupLink` / `expenseLink` / `settlementLink` produce `group_<chatId>`,
  `…_exp_<id>` and `…_stl_<id>`; `parseStartParam` reads them back in
  `src/lib/auth/index.ts`. A builder that drifts from the parser doesn't throw —
  the link just lands on the group list and nobody notices. Round-trip tested.
- `src/lib/buttons.ts` — `BTN` (every inline-keyboard label), the button colours,
  and `TOAST` (only the callback answers with more than one caller). Prose that
  _names_ a button interpolates `BTN` too, so `/help` can't start describing a
  button that was renamed. Single-caller toasts stay inline next to their condition.
  Labels use **monochrome symbols, never colour emoji** (☰ ⊕ ⊗ ± ← ↺ ✓ ✗ □; ☑ carries
  U+FE0E so it stays monochrome). Build a button with `button(key)` (label + colour)
  and a picker option with `choice(label, selected, "multi" | "single")`, never a bare
  label, so a colour can't be forgotten at one call site. Colours (Bot API `style`):
  red `danger` only for what deletes or detaches (⊗ 刪除, ✗ 解除綁定, ✓ 同意刪除),
  blue `primary` for 開啟揪帳 / ⊕ 加到群組 and the current choice in a picker; green is
  never used. `GROUP_ONLY` is the one reply to a group-only command in a private chat.
- `src/lib/money.ts` — `formatMoney` and `CURRENCY_SYMBOLS` (issue #217): every
  amount a person reads, in the App, the bot, a push or the audit log, is written
  as symbol + amount (`NT$1,200`, `¥333.34`, `-US$33.50`), never `1,200 TWD` and
  never through `toFixed` / `toLocaleString` at the call site. `parseAdd.ts` builds
  its prefix symbols from the same table, so whatever is shown can be typed back
  into `/add`; `money.test.ts` round-trips every currency. Machine-readable output
  (CSV, beancount, MCP, DB writes) keeps codes and plain numbers, and text that
  names a currency rather than an amount (pickers, 「1 JPY =」) keeps the code.
- `src/lib/group-delete-notice.ts` — the group-deletion request message, its
  outcomes and its callback data, shared by `DELETE /api/groups/[id]`, the
  `delete-request` route and the bot's buttons (the route used to keep its own copy
  of the wording).
- `src/bot/profiles.ts` — `USER_COLUMNS` (the select shape every bot query
  needs, so one can't forget `telegramId` and silently degrade its mentions to
  plain text) and `loadMentionMap`, shared by `/balance` and `/settle`.
- `src/bot/awaiting.ts` — the 24 h expiry shared by `add_awaiting` and
  `receipt_awaiting`.

## Decisions not to revisit

- The original `/link` magic link (a signed `/g/<token>` URL that opened a group) was removed on purpose: it still needed a login and it was unclear whose identity it used. Don't bring back a group magic link of that kind. Today's `/link <邀請碼>` is a different feature (`database.md`).
- A separate `/joinlink` was removed too: the `/start` 開啟揪帳 link already joins whoever opens it.
- LINE, if it is ever added, is LIFF only (verify the person, add them to the group); a LINE bot gets no commands.
