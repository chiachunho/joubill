# CLAUDE.md

Guidance for Claude Code in this repository. This file holds what every session needs. Rules for one area live in `.claude/rules/*.md` and load when you read or edit a file in that area (see "Area rules" at the end). Long design write-ups live in `docs/architecture/*.md`.

> **Maintenance rule:** a change to architecture, env vars, DB schema or testing conventions updates the matching rule file in the same PR (this file only when the rule is cross-cutting), and `docs/architecture/*.md` too when it covers that feature. A change to anything a user sees (bot reply, button label, form field, permission) also updates the help site, `src/app/help/**`, which otherwise goes stale silently.

## Commands

```bash
pnpm dev            # Next.js dev server on http://localhost:3000
pnpm build          # Production build
pnpm typecheck      # tsc --noEmit
pnpm lint           # ESLint: also import order (`--fix` sorts), promise rules, import-x/no-cycle, design/tokens
pnpm format         # Prettier (writes)
pnpm format:check   # Prettier (read-only; what the PR check runs)

pnpm test           # Vitest, all tests once
pnpm vitest run src/lib/__tests__/settlement.test.ts   # one file
pnpm e2e            # Playwright against $E2E_BASE_URL (.claude/rules/testing.md)

pnpm db:migrate     # Apply pending migrations/ files (recorded in schema_migrations)
pnpm db:push        # Sync the Drizzle schema to Neon
pnpm db:studio      # Drizzle Studio
pnpm check:page-pairs   # Warn when a diff edits one Mini App / Web App page copy and not the other
```

The package manager is **pnpm**; never npm or yarn. `db:migrate`, `db:push` and the bot's webhook and command menu run in the Vercel build, not by hand.

## Architecture

One Next.js 15 (App Router) app serves six things:

1. **Telegram bot**: grammY webhook at `POST /api/telegram` (`src/bot/`).
2. **Mini App**: `/mini/**`, inside Telegram, `initData` auth.
3. **Web App**: `/app/**` and `/login`, in a browser, Auth.js session cookie.
4. **REST API**: `/api/**`, shared by both front ends.
5. **Help site**: public MDX at `/help/**`.
6. **MCP server**: `POST /api/mcp` for AI assistants, bearer tokens.

**The two front ends share their page bodies** (`src/components/pages/**`). Each `src/app/mini/**/page.tsx` and `src/app/app/**/page.tsx` is a thin wrapper that passes a `Platform` (`src/components/pages/platform.ts`, implemented in `platform.mini.tsx` / `platform.web.tsx`). Everything that legitimately differs between the apps (base path, raw request, chrome, where a signed-out viewer goes) belongs in that object, so a change to a body reaches both apps. A UI change is never made in only one of them; `pnpm check:page-pairs` and the advisory `page-pairs` PR comment flag one-sided edits of the files that are still per-app (`layout.tsx`, `loading.tsx`).

Stack: Drizzle on Neon Postgres, RTK Query on the client (`src/store/api.ts` is the only client data layer), Tailwind v4 + shadcn/ui, Vitest and Playwright, Node 24.x, deployed on Vercel.

### What to share, and what to leave duplicated

**The test is not "is this written twice" but "when the copies drift, does anything fail loudly?"** Duplication that breaks a build or a test can wait; duplication that quietly produces a wrong result gets a shared module:

- **Both ends of a wire contract live in one file** and are round-trip tested against each other: a URL payload, a `callback_data` shape, a stored format (`src/lib/deep-link.ts`, `src/lib/expense-filter.ts`). Six builders and one parser once sent deep links to the group list for weeks without an error.
- **A query shape whose omission degrades output instead of failing** (`USER_COLUMNS`, `src/bot/profiles.ts`).
- **One thing drawn by two renderers** (button labels in `BTN`, `src/lib/buttons.ts`; prose that names a button interpolates it).

Leave it duplicated when sharing costs more than drift: the per-app `layout.tsx` / `loading.tsx`, a toast with a single caller (kept next to its condition), and code that only looks alike today. Shared code goes in `src/lib/**` when the bot and the API or a front end both need it (keep it pure and unit-tested), in `src/bot/**` when only the bot does. `src/lib` may import a dependency-free leaf from `src/bot`, never anything that forms a cycle (`import-x/no-cycle` fails lint).

## Rules that cut across areas

Each of these fails silently when broken. Details are in the rule file named.

- **Permission is group membership, nothing else.** Any member may edit or delete any record; `assertGroupMember` is the whole check, and there is no admin role. Attribution, the chat tombstone and the audit log replace an owner lock. Don't add one back (`records.md`).
- **Settlements and refunds are `expenses` rows** (`type = 'settlement' | 'refund'`), so balance, FX and settle-up need no branches. Kind wording comes from `recordKind`, never `type === "settlement" ? … : 支出` (`database.md`, `records.md`).
- **Record writes go through `src/lib/records/`**, and every create, edit, delete or restore goes through `logCreated` / `logUpdated` / `logDeleted` / `logRestored`, which write the audit log, keep the record's one chat message in sync and send push. Never split those apart (`records.md`).
- **A group's chat is read only through `src/lib/chat.ts`**, never `chat_type` / `chat_id` directly; **queries of `expenses` by group go through `src/lib/ledger.ts`**; **sends into a group chat go through `sendToGroupChat`** (`database.md`, `chat-notices.md`).
- **Names go through `displayName()`, amounts through `formatMoney`** (symbol + amount, never `1,200 TWD`), and both are checked by tests (`auth.md`, `bot.md`).
- **A record's date is a `YYYY-MM-DD` string with no zone.** Never derive one with `toISOString().slice(0, 10)`; helpers are in `src/lib/day.ts` (`database.md`).
- **Every conversion goes through `resolveRate` with a `GroupRateContext`**, and every path that can bring a new currency into a group calls `ensureGroupRate` (`money.md`).
- **Route handlers** wrap in `withAuth`, read ids with `requireId` (`src/lib/route-params.ts`, never `Number(x)`), check membership before any query, and export `runtime = "nodejs"` and `dynamic = "force-dynamic"`. `route-guards.test.ts` checks the last two points across the tree.
- **A new column referencing `users.id`** is moved in `mergeAccounts`, or in `repointUserReferences` when it doesn't cascade (`auth.md`).
- **Migrations run while the previous release still serves traffic**: each is idempotent and works with old and new code; add in one release, drop in a later one (`database.md`).
- **Renames:** fields of the public REST API and MCP keep the old name alongside the new one for three months (as `legacy-currency.ts` does). Internal names (code identifiers, the repo, the plugin) can be renamed outright, since there are few users.
- **Don't guard against what nobody does** (for example, someone running `db:push` by hand against production).

## How the owner wants work done

These come from the owner's own words across past sessions.

**Talking to the owner**

- Reply in Traditional Chinese. Back facts with a source (`file:line` or a link). Say 不知道 when you don't know. No flattery.
- Explain decisions plainly. When something can't be done, say so in one line; don't re-explain a limit the owner already knows.
- When asked for an opinion, give advice and don't change anything.

**Before writing code**

- For an issue, first give an implementation plan (with a mockup for any UI change, `ui.md`) and say what you will do. Answer the owner's open questions before implementing. When the plan changes, write it back into the issue.
- Before settling a product rule, check how established apps handle it (Splitwise, Settle Up); the permission model came from that.
- A new kind of record or record feature works on all three surfaces (bot, App, MCP) and is in the audit log.
- Work is split by scope: out-of-scope findings become a new issue or sub-issue; each agreed follow-up gets its own PR.

**Before opening a PR**

- Follow the `open-pr` skill (`.claude/skills/open-pr/SKILL.md`): rebase on `dev` and check for design conflicts, run the change (`verify` skill), `/code-review high --fix` with every finding fixed, and `pnpm typecheck`, `lint`, `format:check` and `test` passing, with results reported truthfully.
- Lint has zero warnings: never silence a rule with `warn` or `off`, fix the code. A design rule that can be a lint rule becomes one. A big lint upgrade is two commits in one PR: upgrade with temporary `warn`, then fix and restore `error`.
- No one-off investigation scripts in the codebase; delete dead code instead of keeping it.
- Before saying it is done, check that everything you said you would do is done.

**The PR**

- Title and commits follow Conventional Commits, in English: `type(scope): imperative description`, lowercase after the colon, no trailing period, ≤72 chars. Types: `feat`, `fix`, `chore`, `ci`, `docs`, `refactor`; the scope names an area (`bot`, `mini`, `deps`). The body carries the why.
- The description names its issue on its own line: `Closes #N`, `Part of #N` or `No-issue`. Keep the description up to date as the code changes; a UI change includes screenshots of every affected screen.
- When the PR has merged, don't push to its branch again: start a new branch and PR from the latest `dev`. While a PR is open, fixes for it go on the same branch.

**Production and releases**

- Production is read-only for Claude. Never print or store `DATABASE_URL`; stop and report before any write; before any destructive step, confirm a backup exists and get the owner's go-ahead.
- `.claude/settings.json` denies the commands that write to production or can't be undone (`db:push`, `db:migrate`, `bot:set-*`, `git reset --hard`, merges, starting a workflow such as the release, reading `.env` / `.env*.local`), because a wrong one can't be taken back. A cloud Project thread doesn't load that file, so there the line above is the only guard.
- Before a change that moves existing balances ships, measure its effect on production: write the query prompt, and the owner runs it in a read-only production session.
- `dev` → `main` happens only through the release workflow (`.github/workflows/merge-dev-to-main.yml`), which the owner triggers when a stretch of work is done. The semver bump is a manual input; the version lives only in `package.json`.

**The help site** stays simple: when a feature changes, reread every related help page and cut explanations that grew too complex (`help-site.md`).

## Area rules (`.claude/rules/`)

| File              | Loaded for                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------ |
| `bot.md`          | `src/bot/**`, `/add` parsing, buttons, deep links, bot wording                                   |
| `ui.md`           | `src/components/**`, `/mini` and `/app` pages, design system, the owner's UI rules, list filters |
| `client-data.md`  | `src/store/**`, RTK Query                                                                        |
| `records.md`      | record writes, permissions, refunds, 備註, archives, audit log                                   |
| `money.md`        | 結算貨幣, 結算方式, time zone, FX, settle-up, stats                                              |
| `chat-notices.md` | a record's chat message, 記帳通知發送位置, receipt photos                                        |
| `database.md`     | `src/db/**`, `migrations/**`, groups, invites, placeholders                                      |
| `auth.md`         | Mini App and web auth, identities, merging                                                       |
| `mcp.md`          | MCP server, OAuth, plugin                                                                        |
| `help-site.md`    | help site, SEO, landing page                                                                     |
| `push-exports.md` | push notifications, CSV and Beancount exports                                                    |
| `deployment.md`   | env vars, Vercel, scripts, CI                                                                    |
| `testing.md`      | unit, component, bot and E2E tests                                                               |

When a task spans an area whose files you haven't opened yet, read that rule file first.
