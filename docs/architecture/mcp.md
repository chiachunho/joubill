# MCP server (issue #147, phase 1: issue #149)

`POST /api/mcp` is a sixth front end next to the REST API and the bot. It shares
`src/lib/records/` for writes (issue #148), so a linked application's record gets the same audit row,
group message and push as any other.

## Transport

Stateless Streamable HTTP with the SDK's web-standard transport (`sessionIdGenerator:
undefined`, `enableJsonResponse: true`). A new `McpServer` is built per request
(`src/lib/mcp/server.ts`), closed over the caller's `McpAuth`. `GET` and `DELETE` answer
405: there is no session to stream to, and an open SSE stream would pin an invocation.

## Identity

`getMcpAuth` (`src/lib/auth/mcp.ts`) accepts `Authorization: Bearer sbk_…` (a personal token) or
`Bearer sbo_…` (an OAuth access token, see below), hashes it (`src/lib/mcp-token.ts`, sha256) and
looks the hash up in `mcp_connections` / `oauth_tokens`. Revocation and expiry are checked **every
call**. A 401 carries `WWW-Authenticate: Bearer resource_metadata="…"`.
**`getAuth` does not accept either kind**, so REST stays closed to linked applications and a token can't
manage tokens (`mcp-token-not-session.test.ts`).

Every tool runs `openGroup` (`src/lib/mcp/context.ts`): count the call against the rate limit,
`assertGroupMember` (the owner's _current_ membership, so leaving a group ends the token's
access to it), then `assertGrant` (`src/lib/mcp-grant.ts`: the connection's group scope and
`read`/`write`). `all_groups` includes groups joined later.

## OAuth (issue #152)

Claude.ai and ChatGPT can't send a custom header, so `/api/mcp` is also an OAuth 2.1 resource
(MCP authorization spec). A 401 carries `WWW-Authenticate: Bearer resource_metadata="…"`, with
`error="invalid_token"` when a token was sent and refused (the cue to refresh).

- **Discovery**: `/.well-known/oauth-protected-resource` and `oauth-authorization-server` (optional
  catch-all, so the path-suffixed forms resolve too). Documents are built in `oauth-http.ts` from
  `NEXT_PUBLIC_MINI_APP_URL`'s origin, like `appUrl`.
- **Endpoints** (`src/app/api/oauth/`): `register` (RFC 7591, open on purpose), `authorize`, `token`,
  `revoke`, and `consent` (cookie-authenticated, used only by the consent page). `register`, `token`
  and `revoke` answer any origin (browser clients, no cookie); `consent` does not, and its POST
  checks `Origin`.
- **PKCE `S256` is mandatory**; `plain` is refused. Redirect URIs match exactly: https, loopback http,
  or an app's own scheme (`oauth.ts`: `isAcceptableRedirectUri`). A bad `client_id` / `redirect_uri` is
  an error page and **never a redirect**; any other error goes back to the (trusted) redirect URI.
- **Registration grants nothing.** Access exists only after a signed-in person approves on
  `/app/oauth/consent`. The client's name is attacker-controlled and ends up in "透過 X 記錄", so
  `sanitizeClientName` cleans it, and the consent page prints the redirect host. Registration is rate
  limited per address (loosely: hosted connectors share egress addresses), and capped
  (`MAX_CLIENTS`). **Every registration first sweeps abandoned clients**: no connection (even a
  revoked one counts) and no live code after 24 h. A real client authorizes within minutes, so this
  keeps throwaway registrations from filling the cap, and it never touches a client that has a
  connection. `/token` and `/revoke` are counted **per client**, with a far looser per-address
  backstop; only ids that exist are used as keys, so made-up ones can't grow `rate_limit_hits`.
- **The grant travels in the code** (`oauth_codes`: 10 min, single use, claimed with an atomic
  `used_at`). The `mcp_connections` row (`kind = 'oauth'`, `token_hash` NULL) is created when the code
  is **exchanged**, so an abandoned approval leaves nothing in 連結的應用程式. Authorizing the same
  client again revokes its previous connection. A replayed code revokes what it produced.
- **Tokens** (`oauth_tokens`, hashes only): access `sbo_…` 1 h, refresh `sbr_…` 90 d. Refresh rotates;
  presenting a spent refresh token revokes the connection. `getMcpAuth` takes an `sbk_` token or an
  `sbo_` access token and returns the same `Grant`, so no tool changes. A spent refresh token is kept 7
  days (`sweepTokens`) so its replay is still recognised; deleting it on rotation would make the
  revoke-on-reuse rule unreachable. Issuing a grant (revoke the old connection, create the new one,
  its tokens) is one transaction. Revoking in settings,
  `/api/oauth/revoke` and leaving a group all end access through the usual checks.
- Scopes `records:read` / `records:write` only cap what the consent page offers; the group scope and
  the final permission are what the person chose there. **The page starts on 唯讀** even when the
  client asked to write, like the token form: a person who only picks a group and presses 允許 grants
  the narrowest access, and turns write on deliberately. It reads and decides through RTK Query
  (`getOauthConsent`, `decideOauthConsent`), like every other page.
- The consent page is `OAuthConsentPage`; the Mini App's route exists but only says it isn't
  supported (OAuth can't run in Telegram's webview) and offers `openInBrowser`.

## Connections

`mcp_connections` stores the hash and a display prefix, never the token. `POST
/api/me/mcp-connections` returns the plaintext once. `DELETE …/[id]` sets `revoked_at`; the
row stays so `record_audit_log.mcp_connection_id` (`ON DELETE SET NULL`) keeps a name. At
most 20 live connections per user. `mergeAccounts` moves `mcp_connections.user_id`.
`PATCH …/[id]` changes only the permission and the group scope (`updateConnectionSchema`: `allGroups` and
`groupIds` travel together); never the name, which audit entries quote, nor the expiry, since a
longer one is a new token. A revoked connection answers 404. The client side is the
`McpConnections` tag in `src/store/api.ts` (issue #150).

## Tools

Read: `list_groups`, `get_group`, `get_balance`, `list_records`, `get_record`, `list_archives`. Write:
`add_expense`, `add_settlement`, `add_refund`, `update_record`, `delete_record`, `restore_record`, `attach_receipt`. One prompt, `split_receipt` (拆收據).

- **Archives** (issue #210), read-only: `list_archives` lists a group's archives; `list_records`
  takes `archiveId` to read one (an archive of another group is `not_found`); every record carries
  `archiveId`, and `get_record` adds `archive` (name, settlement currency, frozen rate) for an
  archived one. A write to an archived record answers `archived`. Archiving, merging and renaming
  stay in the app, where the selection's balance is shown first.
- **Refunds** (issue #178): `add_refund` records money that came back on an expense (default:
  to the expense's payer, in its split proportions). `get_record` / `list_records` show a refund's
  `refundOfRecordId` and `refundSplit` and an expense's `refundRecordIds`; `update_record` takes
  `receivedBy` / `refundSplit` / `shares` for a refund (a custom refund rescales when only the
  amount changes); `delete_record` on an expense lists the refunds that go with it.
- **結算方式** (issue #201): `list_groups`, `get_group` and `get_balance` return `settlementMode`
  (`merged` / `per_currency`); under `per_currency` `get_group` adds `groupRates` (`{ base, rate,
quote }`, quote = the settlement currency) and `get_balance` adds each balance's `byCurrency`
  (`suggestedTransfers` is unchanged). The write tools report the group rate a write in a new
  currency brings (`ensureGroupRate`) as `newRates: [{ base, quote, rate }]`: a dry run asks
  `plannedGroupRate` (`src/lib/group-rate-auto.ts`, the same check without the insert), a real
  write reports what `createExpense` / `createSettlement` / `createRefund` / the `update*`
  functions return as `newRate`. `rate: null` means the rate was needed but could not be created
  (today's market rate could not be fetched; after a write, also a failed insert). A database error
  in the dry run's check is a tool error, not a missing `newRates`, so a dry run never lists less
  than the write will do. After an App or MCP edit that creates a rate, `updateExpense` redraws the
  card once more (edit only), since `logUpdated` drew it before the rate existed. The key is absent when nothing is involved, so 合併換算 results are as
  before. The sentence (`newRatesNote`, `src/lib/mcp/new-rates.ts`) holds only codes and numbers.
- **Agent-facing text** (issue #151): the server `instructions` live in `src/lib/mcp/instructions.ts`,
  every tool has a description saying when to use it and its defaults, and every write tool takes
  `dryRun` (counted against the read bucket). A name error's `message` lists the candidates and the
  next step (`describeUnresolved`), and `NEXT_STEP` (`result.ts`) appends one to `forbidden`,
  `rate_limited`, `conflict` and the rest, because the agent may see only the message.
- **`update_record`** overlays the arguments on the stored record (`mcp-edit.ts`): a sole payer and
  an equal / shares split follow a new total; several payers or a per-person split must be re-sent
  when the amount moves, never guessed. It needs `expectedUpdatedAt` (from `get_record`). A stale one
  is `conflict` with the current record; the check is repeated inside the row-locked transaction
  (`assertUnchangedSince`), so two writers cannot both pass it. A split with per-person values
  (percent, adjustment, exact) is written back as it was while the amount is unchanged (`keep` in
  `mcp-split.ts`), so a description-only edit cannot flatten it. An active pinned rate is kept while
  the currency stays the same.
- **`delete_record`** is `destructiveHint`, previews with `dryRun`, and goes through `deleteRecord`,
  so the group message becomes the tombstone naming the connection.
- **`restore_record`** goes through `restoreRecord`. Its dry run is `previewRestore`: the real restore
  in a transaction that is rolled back, so it refuses exactly what the write would. No tool lists
  deleted records; the id comes from `delete_record`, otherwise the user restores in the app.

- **Data twice, prose never.** Every result has `structuredContent` and the same data as a
  JSON text block in `content` (`src/lib/mcp/result.ts`), because some clients show a model
  only `content`; without it an error would read as a bare code and a list as a count. The
  first text block stays a fixed sentence of ids and numbers, so free text (descriptions,
  names) is only ever a string value inside the JSON, which the server `instructions` call
  data. The threat model adds no new source: any member can already write any description.
- **Names are matched exactly** (`src/lib/mcp-names.ts`: display name, Telegram name,
  username; NFKC, case-folded, `@` ignored; no prefix matching), only among the group's
  members. No match or several → `member_not_found` / `member_ambiguous` with candidates and
  nothing written. A `memberId` skips matching; `"me"` is the caller.
- `add_expense` amounts accept the bot's `/add` grammar (`parseMcpAmount`); splits are built
  by the pure `buildExpenseInput` and still pass `expenseInputSchema`, so sums can't drift from
  the forms. `dryRun` previews and counts against the read bucket.
- **Idempotency** (`mcp_idempotency`, `UNIQUE(connection_id, key)`, 24 h): the insert is the
  lock. A repeat returns `status: "duplicate"` with the original `recordId`; a repeat while
  the first call runs is `in_progress`. A failed or held call releases its key.
- **Possible duplicates**: same group, amount, currency and sole payer within 10 minutes is
  _not written_; the result is `status: "possible_duplicate"` with `possibleDuplicateOf`.
  Resend with `allowDuplicate: true` to record it anyway.
- **Rate limits** per connection, in Postgres (`rate_limit_hits`): 600 reads and 60 writes an
  hour, fixed windows. A refusal is a `rate_limited` tool error; `retryAfterSeconds` is the
  full window, as with the invite limits.

## Receipts (issue #153)

- **`add_expense` takes `images`** (same shape, up to 5), so an expense and its photos are one write and one group card. The images are validated on `dryRun` too; on a real call they are loaded and uploaded only after the idempotency and duplicate checks, and before `createExpense`, so a bad or unstorable image records nothing and a retry never uploads twice. `receipt-images.ts` holds the shared loading, validation and upload.
- **`attach_receipt`** adds 1–5 photos (base64 or a public https URL) to an _expense_. Upload goes
  through `uploadReceiptPhoto` (`src/lib/receipt-upload.ts`), the same function as `/api/tg-upload`;
  the bytes are identified by `sniffImage` (jpeg/png/webp), never by a client-supplied type.
- **Everything is checked before the first upload**, so a bad second image never leaves a partial
  attach; `dryRun` stops there. The 5-photo limit counts the legacy `receipt_file_id`.
- **URLs are an SSRF door** (`src/lib/receipt-fetch.ts`): https on the default port, no credentials,
  no redirects, 10 MB, 10 s. The DNS answer is checked _in the lookup the socket connects with_
  (`checkedLookup`), so the address that was judged is the one used; every address must be public
  (`isPublicAddress`, IPv4-mapped and NAT64 IPv6 included).
- **`addReceipts`** (`src/lib/records/receipts.ts`) appends under the row lock and goes through
  `logUpdated`, so the audit diff (`receipts: n 張`), the card edit in place and push come with it.
  It moves a bot-uploaded legacy photo into `expense_receipts` first, because the reader prefers that
  table as soon as it has a row. It does not touch payers or splits and needs no `expectedUpdatedAt`.
- Each image beyond the first counts as another write against the connection's rate limit.
- **`split_receipt`** (`src/lib/mcp/prompts.ts`, text from the pure `splitReceiptText`) is the working
  method: one item at a time, running totals, remainder on the largest amount, then an `exact` split
  with `dryRun`, then `attach_receipt`.

## Photos a chat can't send (issue #163)

A chat client such as Claude.ai can't hand an attachment to a tool, and a model writes base64 one
character at a time: a phone photo is millions of characters, so in practice the model shrank,
cropped or greyed the photo until it fit. The bottleneck is the model's output, not the 10 MB cap.

- **The way out is a link, not a smaller limit.** `add_expense` (once created), `attach_receipt` and
  `get_record` (for an expense, since `attach_receipt` needs at least one image) return `uploadUrl`: the Web App's edit form for that expense with `?focus=receipts`
  (`expenseEditPath` / `focusesReceipts` in `src/lib/record-path.ts`, built and read in one file), and
  `telegramUrl` (`expenseReceiptsLink`, `startapp=group_<chatId>_exp_<id>_rcp`) when the group has a
  chat, which opens the same form at the same place in the Mini App. `receipt-links.ts` builds both.
- **No one-time upload link, by decision.** Such a link is a credential, and it would sit in a chat
  transcript; the edit form needs no new authorisation path. The person signs in as usual.
- **The photo is saved with the form**, like any other field: the form says so once the receipts
  differ from the saved ones (收據照片按下「儲存」後才會更新到這筆支出). An immediate attach endpoint was
  considered and left out.
- **The 10 MB base64 cap stays**: n8n and scripts send real bytes and are not limited by a model.
  Instead `imageWarnings` reads each image's pixel size from its header (`src/lib/image-size.ts`)
  and flags one under `LOW_RES_LONG_EDGE` (1000 px) on the long edge as `warnings: low_resolution`,
  with `advice` for the agent. The image is still stored, since it may be all there is.
- **Vercel caps the whole request at 4.5 MB** (issue #199), below that 10 MB: base64 images in one
  call together get about 3.3 MB. A `url` is fetched by the server and isn't affected.
- **By default the agent sends no photo at all** (decision): it records the expense and gives the
  person `uploadUrl`, and the person uploads the original. `images` and `attach_receipt` stay for a
  client that has the original file itself (ChatGPT apps' temporary download url, n8n's bytes). This
  also avoids a shrunk copy sitting next to the original once the person uploads it. The
  instructions, both tool descriptions, `split_receipt` and the plugin skill say so, and never to
  crop, shrink or grayscale a photo.

## Usage log (issue #153)

Each connection has a 使用紀錄 page (`McpConnectionCallsPage`, `/{mini,app}/settings/apps/[id]/calls`,
reached from the connection page, `McpConnectionPage`, `/{mini,app}/settings/apps/[id]`) listing its recent tool calls.

- **One place logs everything**: `logCalls` in `src/lib/mcp/server.ts` wraps every `registerTool`, so a
  tool added later is logged without anyone remembering to. Written in `after()`, errors swallowed: a
  log that fails never fails the call.
- **Ids and a fixed vocabulary only** (`mcp_call_log`: tool, group id, outcome, record id, duration).
  No arguments, descriptions, names or image data, so the page can't leak what was never stored and the
  privacy page needs no change. `callOutcome` (`src/lib/mcp-call-log.ts`) maps a result to `ok` /
  `preview` / `duplicate` / `possible_duplicate` or the `ToolErrorCode`; a new code needs a label in
  `outcomeInfo` (a test lists them).
- 30 days: one write in twenty deletes that connection's older rows (the `(connection_id, id DESC)` index
  serves both the page and the sweep). `group_id` has no FK, so a refused call keeps the id it named;
  the page shows the title only for groups the viewer is in, and a record link only for a write that
  succeeded in such a group.
- `GET /api/me/mcp-connections/[id]/calls?filter=all|write|failed&cursor=<last id>`: owner only (404
  otherwise), revoked connections included (looking back is why one is revoked).

## Saying where a record came from (issue #150)

A person's own entry says nothing; a linked application's says so everywhere the record shows up. The
source is **derived from the audit log**: `loadCreatedVia` (`src/lib/record-via.ts`) joins the
record's `created` row (`source = 'mcp'`) to `mcp_connections.name`, so there is no second
copy on `expenses` to drift. `ActivityEntry.via` does the same join per row for edits.

- Group card and settlement notice: `✦ 小明 透過 Claude 記錄` (`formatMcpLine`), under the
  splits and in every card mode.
- Tombstone: `…，原本由 A 透過 Claude 記錄` and `— B 透過 我的 n8n` for the deleter
  (`logDeleted` looks the connection up from the actor).
- Forms: 由 X 透過 Claude 於 T 記錄 / 最後由 Y 透過 Claude 於 T 修改.
- Push: the actor's name carries the connection (`PushNoticeInput.via`).
- Group feed: the row says 透過 X and its avatar has a corner mark; the filter 全部 / 手動記錄 /
  透過應用程式 is `?source=` on `GET …/activity` (`mcp` = `source = 'mcp'`, `manual` = everything else,
  group events included). It is server-side because a page of 30 that a client filter empties would
  look like the end of the feed.

A connection is revoked, never deleted (except with its account), so the name stays readable.
Records entered before the feature, or by a person, show nothing.

## Claude Code plugin (issue #153)

`plugin/` is a one-plugin marketplace entry (`.claude-plugin/marketplace.json` at the repo root points
at it): an `.mcp.json` with an http server at `${JOUBILL_URL}/api/mcp` and `Bearer ${JOUBILL_TOKEN}`,
and one thin skill. The address and token come from the environment, so nothing deployment-specific is
committed. The skill says only _when_ to use the server; the working method is `MCP_INSTRUCTIONS`, which
every client already receives, and a copy here would drift. `claude-plugin.test.ts` pins the shape;
`claude plugin validate plugin` is the authoritative check. Directory listings (Claude connectors, ChatGPT
apps) are not part of this repo's code.

## Testing

Pure parts are unit-tested (`mcp-*.test.ts`); `src/app/api/__tests__/mcp-route.test.ts`
drives the real SDK transport without a database; `e2e/mcp.spec.ts` covers the database work.
