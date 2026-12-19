---
name: verify
description: Check a change by running Joubill the way a user would (pages, bot commands, help site) before calling it done or opening a PR. Works from a fresh clone in a cloud session, without real secrets or a database.
---

# Verify a change by running it

Tests prove what they assert; this shows the change itself working. Do it for every change a user could notice, then once more for one case that should fail (an invalid amount, a non-member, an empty list), and show the output or a screenshot in your report.

## 1. Set up a fresh clone

```bash
node -v   # must be 24.x (.nvmrc). If not, in a cloud session:
          #   source "${NVM_DIR:-/opt/nvm}/nvm.sh" && nvm install 24 && nvm use 24
pnpm install --frozen-lockfile   # never rewrite pnpm-lock.yaml here
```

A cloud Project thread does not run `.claude/hooks/session-start.sh` (it reads no `.claude/settings.json`), so do both steps yourself.

## 2. Pick what to run for the area you changed

| Changed                                     | Run                                                                                               |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| A pure function in `src/lib/**`             | `pnpm vitest run <its test file>`, plus one input that should be rejected                         |
| A bot command or bot wording (`src/bot/**`) | A case in `src/bot/__tests__/` through `testBot` (`harness.ts`); print the recorded Bot API calls |
| A page or component (`/app`, `/mini`)       | The app with a fake API and a screenshot (below)                                                  |
| The help site (`src/app/help/**`)           | `pnpm dev`, open the page, screenshot                                                             |
| A route handler or a query                  | `route-guards.test.ts` locally; the database behaviour only in CI's E2E run (read its PR comment) |

There is no local Postgres path: `src/db` uses Neon's WebSocket driver, so anything that needs real rows is verified by E2E in CI (`.claude/rules/testing.md`), not here. Say so in the report instead of mocking the database.

## 3. Run a page against a fake API

Start the app with dummy env (the same values as `vitest.config.ts`); nothing reaches Telegram or Neon as long as every `/api/**` request is answered by the browser script.

```bash
DATABASE_URL=postgres://test:test@localhost:5432/test \
TELEGRAM_BOT_TOKEN=123456:test-bot-token TELEGRAM_WEBHOOK_SECRET=test-secret \
TELEGRAM_MINI_APP_NAME=joubill_test TELEGRAM_STORAGE_CHAT_ID=-1001234567890 \
NEXT_PUBLIC_MINI_APP_URL=http://localhost:3000/mini AUTH_SECRET=local-verify-only \
pnpm dev > /tmp/dev.log 2>&1 &
```

`/app` pages render on the client and read everything through `src/store/api.ts`, so a Playwright script can stand in for the server: answer `/api/auth/**` with `{}` and each other path with JSON of the type its endpoint declares in `src/lib/api-types.ts`, and log every path you didn't answer so you can add it. `/mini` shares the page bodies (`src/components/pages/**`); open `/app` unless the change is in `platform.mini.tsx` or a `/mini` layout.

```js
// /tmp/verify/page.cjs — keep it out of the repo (no one-off scripts in the codebase)
const { chromium } = require("playwright");
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: "zh-TW",
    timezoneId: "Asia/Taipei",
  });
  const fixtures = {
    "/api/me/groups": {
      userId: 1,
      activeGroupId: null,
      activeExpenseId: null,
      activeSettlementId: null,
      groups: [
        {
          id: 10,
          title: "東京五日遊",
          settlementCurrency: "TWD",
          settlementMode: "merged",
          lastActivityAt: "2026-12-06T13:20:00Z",
        },
      ],
    },
    "/api/me/groups/photos": { photos: {} },
    "/api/me/groups/balances": { balances: { 10: { amount: 1200, currency: "TWD" } } },
  };
  await ctx.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/api/auth")) return route.fulfill({ json: {} });
    if (path in fixtures) return route.fulfill({ json: fixtures[path] });
    console.log("no fixture:", route.request().method(), path);
    return route.fulfill({ status: 500, json: { error: "no fixture" } });
  });
  const page = await ctx.newPage();
  await page.goto("http://localhost:3000" + process.argv[2], {
    waitUntil: "networkidle",
    timeout: 120000,
  });
  await page.screenshot({ path: "/tmp/verify/page.png", fullPage: true });
  console.log(await page.innerText("main"));
  await browser.close();
})();
```

```bash
# Cloud session: Playwright and Chromium are preinstalled with the image's own Node, not with the
# Node 24 that step 1 switched to, so `npm root -g` no longer finds them. Locate them from the CLI.
NODE_PATH="$(dirname "$(dirname "$(readlink -f "$(command -v playwright)")")")" node /tmp/verify/page.cjs /app
```

On a laptop, run `pnpm exec playwright install chromium` once and use `NODE_PATH=$PWD/node_modules` with `require("@playwright/test")` instead.

A mutation (a form submit) shows up as a `POST`/`PATCH` in the log: assert on its JSON body, the way `ExpenseForm.test.tsx` does, rather than on what the page shows afterwards.

## 4. Report

Paste the commands you ran, their output, and the screenshots. Name what you could not run and why (for example: needs a database, covered by E2E in CI). Stop the dev server you started.
