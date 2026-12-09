---
paths:
  - "src/lib/mcp/**"
  - "src/app/api/mcp/**"
  - "src/app/api/oauth/**"
  - "src/app/api/me/mcp-connections/**"
  - "plugin/**"
  - ".claude-plugin/**"
  - "src/lib/app-ui.ts"
  - "src/lib/record-via.ts"
---

# MCP server (`src/app/api/mcp/`, `src/lib/mcp/`, issues #147/#149)

Stateless Streamable HTTP over `@modelcontextprotocol/sdk`, authenticated by personal `sbk_…` tokens (or OAuth `sbo_…` access tokens, below) kept as a sha256 in `mcp_connections` / `oauth_tokens`. Full design in [`docs/architecture/mcp.md`](docs/architecture/mcp.md). The rules that are easy to break:

- **Naming** (issue #147's 用詞 table): people see **連結的應用程式** (settings page, `LinkedAppsPage`, `/settings/apps`); in code a connection is always `mcp`, never `app_*`, because `'app'` already means the Mini App / Web App: tables `mcp_connections` / `mcp_idempotency`, column `mcp_connection_id`, `getMcpAuth`, `/api/me/mcp-connections`, audit `source = 'mcp'`. "MCP" also names the protocol and server (`/api/mcp`, `src/lib/mcp/`, `mcp-*.ts`). "agent" only means a real AI agent, such as the tool descriptions written for one. `migrations/0005` and `0006` are the renames that got here.
- **`getAuth` must keep refusing `sbk_` tokens and OAuth access tokens (`sbo_`)**, and `getMcpAuth` must keep refusing everything else; REST and MCP are separate doors.
- **OAuth** (issue #152, [`docs/architecture/mcp.md`](docs/architecture/mcp.md)): PKCE `S256` only; an invalid `client_id` / `redirect_uri` is never redirected to; registration is open but grants nothing, access exists only after the consent page (`/app/oauth/consent`, Web App only — `/mini/oauth/consent` just says it is unsupported); the connection is created when the code is exchanged, not when it is approved; a client's name is attacker-controlled and goes through `sanitizeClientName`.
- **Agent-facing text** (issue #151): server `instructions` in `src/lib/mcp/instructions.ts`; every tool description says when to use it and its defaults; every write tool has `dryRun`; an error's `message` names the candidates and the next step, because the agent may see only the message.
- **Archives** (issue #210) are read-only here: `list_archives`, `list_records` with `archiveId` (else the current ledger), `get_record`'s `archive`.
- **Every tool goes through `openGroup`** (rate limit → `assertGroupMember` → `assertGrant`), checked on every call. A new tool never reads a group before it.
- Writes go through `src/lib/records/` with `actor: { source: "mcp", mcpConnectionId }`; never insert expense rows from a tool.
- **Results carry the data as `structuredContent` and as one JSON text block in `content`** (some clients show a model only `content`). The first text block is a fixed sentence of ids and numbers; user-controlled text (descriptions, names) appears only as string values inside the JSON, never in prose.
- People are matched exactly within the group and never guessed (`mcp-names.ts`).
- A new column referencing `users.id` on connection tables is moved in `mergeAccounts` (`mcp_connections` is).
- The settings UI is `LinkedAppsPage` (`src/components/pages/`, routes `/{mini,app}/settings/apps`, row in 個人設定 via `LinkedAppsSection`). One connection is its own page, `McpConnectionPage` (`…/apps/[id]`), not a modal; only the confirmations and the create-token dialog stay dialogs. The forms start on the narrowest grant (唯讀, no group, no "all groups"); the token lives in `CreateAppTokenDialog` state only; `PATCH` changes permission and scope, never name or expiry; wording and scope text come from `src/lib/app-ui.ts`.
- **Where a linked application's record says so** (issue #150): the source is read from the audit log, not a column on `expenses` — `loadCreatedVia` (`src/lib/record-via.ts`) joins the `created` row to `mcp_connections`. `LoadedNotice.createdVia` feeds the settlement notice and the tombstone, `loadCard` feeds `renderCard` (the "✦ 小明 透過 Claude 記錄" line, kept in every `CardMode`), the record GET endpoints return `createdVia` / `lastActivity.via` (required on the forms' `Initial`), and `queueRecordPush` adds the connection name to the actor. The group feed filters on it server-side (`?source=all|manual|mcp`, `src/lib/activity-source.ts`, since a client-side filter would empty whole pages of a cursor-paged list) and marks those rows' avatars. The how-to is the help page `/help/mcp` (`MCP_HELP_PATH`), linked from the settings page. Wording is `viaText` / `formatMcpLine`; a connection is revoked, never deleted, so its name outlives it.
- **Receipts** (issue #153): `add_expense` (`images`) and `attach_receipt` share `receipt-images.ts`; images are validated on `dryRun` and uploaded only after the idempotency and duplicate checks, before the record exists. Uploads go through `uploadReceiptPhoto` (`src/lib/receipt-upload.ts`), the same function as `/api/tg-upload`; never a second `sendPhoto`. Image bytes are identified by `sniffImage`, not a client content type. A URL is an SSRF door: it goes through `fetchReceiptImage` (`receipt-fetch.ts`), which checks the address in the lookup the socket connects with. Appending goes through `addReceipts` (`records/receipts.ts`), never `updateExpense`. **A photo a chat can't send** (issue #163): `add_expense`, `attach_receipt` and `get_record` (expenses) return `uploadUrl` (`receipt-links.ts`: the Web App edit form with `?focus=receipts`, built and read in `src/lib/record-path.ts`; plus `telegramUrl` for a Telegram group), never a one-time upload link, which would be a credential in a chat transcript. The photo is saved with the form. **By default an agent sends no photo**: it records the expense and hands over `uploadUrl` (instructions, tool descriptions, `split_receipt`, plugin skill); `images` / `attach_receipt` are for clients that have the original file. The 10 MB base64 cap stays; an image under `LOW_RES_LONG_EDGE` px on the long edge (`receipt-images.ts`, size read by `src/lib/image-size.ts`) is stored but flagged `warnings: low_resolution`. `get_record` returns the same links for an expense, since `attach_receipt` needs at least one image.
- **結算方式** (issue #201): `list_groups` / `get_group` / `get_balance` return `settlementMode`; under 保留各幣別 `get_group` adds `groupRates` and `get_balance` each balance's `byCurrency`. A write in a currency that brings a group rate reports it as `newRates` (`src/lib/mcp/new-rates.ts`): the dry run from `plannedGroupRate` (which throws on a database error rather than list nothing), the write from the `newRate` the records functions return (both in `src/lib/group-rate-auto.ts`, one check). A new write tool that can bring a currency does the same; never re-derive the rule. The key is left out when there is nothing, so 合併換算 results stay as they were.
- **Every tool call is logged in one place**, `logCalls` in `src/lib/mcp/server.ts` (→ `mcp_call_log`, the 使用紀錄 page): tool, group id, outcome, record id, duration, never arguments or text. A new `ToolErrorCode` needs a label in `outcomeInfo`.
- **The Claude Code plugin** (`plugin/`, `.claude-plugin/marketplace.json`) holds no deployment values; its skill names real tools, and `claude-plugin.test.ts` fails if one is renamed.

## Decisions not to revisit

- No batch `add_expenses` tool.
- Not listed in the Claude connectors directory or as a ChatGPT app; distribution is the plugin.
