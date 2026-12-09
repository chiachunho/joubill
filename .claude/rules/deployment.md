---
paths:
  - "scripts/**"
  - "vercel.json"
  - ".github/**"
  - "next.config.mjs"
  - "package.json"
  - ".nvmrc"
  - "src/lib/env.ts"
  - ".env*"
  - "docs/DEPLOYMENT*.md"
---

# Environment and deployment

## Environment variables

Validated at runtime (not build time) via `serverEnv()` in `src/lib/env.ts`:

- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_WEBHOOK_SECRET`
- `TELEGRAM_MINI_APP_NAME` — short name from BotFather `/newapp`
- `TELEGRAM_STORAGE_CHAT_ID` — `chat_id` of the private Telegram channel used as photo storage (bot must be admin with "Post Messages" permission)
- `DATABASE_URL` — Neon pooled connection string
- `NEXT_PUBLIC_MINI_APP_URL` — public URL of the `/mini` route

The web-auth (Auth.js) vars are **not** in `serverEnv()` — Auth.js reads them directly from `process.env`:

- `AUTH_SECRET` — required; signs Auth.js sessions (`openssl rand -base64 32`)
- `AUTH_TELEGRAM_CLIENT_ID` / `AUTH_TELEGRAM_CLIENT_SECRET` — from BotFather → Bot Settings → Web Login
- `AUTH_GITHUB_ID` / `AUTH_GITHUB_SECRET`, `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET`, `AUTH_LINE_ID` / `AUTH_LINE_SECRET` — optional; each provider is enabled only when its pair is present

Push notifications (issue #67) are optional too, read from `process.env` by `pushConfigured()` (`src/lib/push.ts`), enabled only when all three are set:

- `NEXT_PUBLIC_VAPID_PUBLIC_KEY` — baked at build time; a new key pair invalidates every existing subscription
- `VAPID_PRIVATE_KEY`
- `VAPID_SUBJECT` — `mailto:` address or https URL

Optional, read from `process.env` by `contactEmail()` (`src/lib/contact.ts`):

- `CONTACT_EMAIL` — shown on `/help/privacy`, `/help/terms` and `/help/troubleshooting`; unset, they read 尚未設定聯絡信箱. The pages are prerendered, so a change takes effect at the next deploy

All route handlers must set `export const runtime = "nodejs"` and `export const dynamic = "force-dynamic"` because they use the Neon serverless driver.

## Deployment

Production runs on **Vercel** (frontend + bot webhook + API in one deploy), served from a **custom domain** (not the default `*.vercel.app`), backed by **Neon Postgres**, with the Mini App registered in **BotFather**. The repo is `chiachunho/joubill` (public); `origin` is HTTPS. The **default branch is `dev`** — open all PRs against `dev`, not `main`. Pushing to the default branch triggers Vercel auto-deploy. Full step-by-step in [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

Node runtime is **24.x**, pinned in two places that must agree: `engines.node` in `package.json` (Vercel reads this and it overrides the dashboard's Node.js Version setting) and `.nvmrc` (CI's `setup-node` reads it via `node-version-file`). Vercel only honours the major version and patches it on its own, so a security release on that line is picked up on the next deploy, not by editing the pin. CI mirrors that with `check-latest: true`; without it `setup-node` uses whatever 24.x the runner image has cached.

Baseline security headers (`nosniff`, `Referrer-Policy`, and `X-Frame-Options: DENY` on `/app`, `/login`, `/join`) are set in `next.config.mjs`; `/mini` is deliberately frameable because Telegram embeds it, so don't add a site-wide `frame-ancestors`. The same file gives the icons, `logo.svg` and `site.webmanifest` in `public/` a day of `Cache-Control` (Vercel's default, `max-age=0, must-revalidate`, made every page load ask for each again); `static-file-headers.test.ts` fails for a new file in `public/` until it is covered or listed as an exception, and `/sw.js` stays `no-store`. Links in the expense list use `prefetch={false}` (`GroupDetailPage`): every row in view would otherwise prefetch its edit page, about six requests per visit.

Things that bite, in priority order:

- `TELEGRAM_WEBHOOK_SECRET` must be **identical** in Vercel and in local `.env.local` — `/api/telegram` rejects mismatched `X-Telegram-Bot-Api-Secret-Token` headers.
- `NEXT_PUBLIC_MINI_APP_URL` is baked at **build time**; changing it requires a redeploy.
- The build re-runs `pnpm bot:set-webhook` and `pnpm bot:set-commands` on every production deploy and on the `dev` preview (`scripts/vercel-build.sh`), so they are not run by hand. Both are retried three times (`scripts/retry.sh`, sourced by the build script, because the build machine sometimes can't reach `api.telegram.org`, which failed a release once); if the command menu still can't be set the build warns and continues, but a webhook that can't be set fails it. The webhook call passes `drop_pending_updates: true`, so every run also discards updates Telegram is still holding. `allowed_updates` lives on Telegram's side: an edit to the array in `scripts/set-webhook.ts` takes effect only at the next production deploy, and an update type missing from it stops arriving silently after that.
- `chat_member` additionally requires the bot to be a **group administrator**. Without that it's simply never delivered — membership tracking quietly falls back to the narrower `new_chat_members` and invite-link joins go unrecorded.
- Both `NEXT_PUBLIC_MINI_APP_URL` (private-chat button) and the BotFather-registered Web App URL (group direct-link) must point at the production `/mini`.
- Schema and data migrations run in the Vercel build (`pnpm db:migrate` → `pnpm db:push`, see `database.md`), on production and the `dev` preview (E2E branches are migrated by `e2e.yml`), so no manual step is needed for a deploy.
- **When a schema change requires a data migration**, add a file under `migrations/` (see `database.md`). The build runs it before `db:push`, and a throwing migration fails the build, so the release does not ship. New data migrations go in `migrations/`, not `scripts/`.
- `TELEGRAM_STORAGE_CHAT_ID` must be set before deploying the receipt-photo feature. Create a private channel, add the bot as admin, get the `chat_id` (a large negative number), and add it to Vercel env vars + local `.env.local`.

## Cost

Hosting is chosen for the lowest cost (Vercel and Neon free tiers). That is why PR branches get no Vercel preview and E2E runs against a copy started inside the CI job (`testing.md`).

## Releasing

The Conventional Commits prefix is for humans only: the release workflow's semver bump is a manual `workflow_dispatch` input (`.github/workflows/merge-dev-to-main.yml`), **not** parsed from commit types, so a wrong prefix can't mis-release anything. `dev` and `main` are protected by rulesets that require a pull request, so changes land through PRs; only that release workflow pushes directly, with the `RELEASE_DEPLOY_KEY` deploy key on the rulesets' bypass list (`GITHUB_TOKEN` can't be a bypass actor; setup in `docs/DEPLOYMENT.md` → Releasing).
