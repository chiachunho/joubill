---
paths:
  - "src/lib/auth/**"
  - "src/auth.ts"
  - "src/lib/account-merge*.ts"
  - "src/lib/member-merge*.ts"
  - "src/lib/avatars.ts"
  - "src/app/login/**"
  - "src/app/api/**"
---

# Auth

## API Auth (`src/lib/auth/`)

Every API route handler wraps with `withAuth` (`src/lib/auth/route.ts`), which turns any thrown `HttpError` (`AuthError`, `BadRequestError`) into its status; the handler calls `getAuth(req)`. `getAuth` accepts **two** auth sources and returns the same `Auth { user, groupFromParam? }` shape regardless:

1. **Mini App** — `Authorization: tma <raw>` header → HMAC-verify the Telegram `initData` string (`src/lib/auth/initData.ts`) → upsert user + resolve `start_param` → group (`groupFromParam` set).
2. **Web App** — `session` cookie → look up a non-expired row in `sessions` → user (`groupFromParam` is `null`; the web frontend picks the group itself).

Group membership is enforced separately via `assertGroupMember`.

**Route ids go through `requireId`** (`src/lib/route-params.ts`): a route segment or query id is read with `requireId(raw, "group id")`, which throws a `BadRequestError` (`src/lib/auth/errors.ts`) that `withAuth` answers as `400 invalid <label>`. It accepts only plain positive int4 digits; the `Number(x)` + `Number.isFinite` it replaced let `""`, `"1.5"` and ids past int4 through to Postgres. A new route that takes an id uses it instead of parsing by hand.

## Web Auth (`src/auth.ts`, `src/lib/auth/`)

Standalone web login runs on **Auth.js (NextAuth v5)** with a Drizzle adapter (`src/lib/auth/nextAuthAdapter.ts`). Providers: **Telegram** (custom OAuth2 + PKCE — see [`docs/telegram-oauth-spec.md`](docs/telegram-oauth-spec.md) for the protocol quirks), plus optional **GitHub** / **Google** / **LINE** (enabled only when their env vars are set; the flags live in `src/lib/auth/providers.ts`, which route handlers can import without pulling in NextAuth). Handler routes live at `/api/auth/[...nextauth]` and `/api/auth/logout`.

Identity is **multi-provider**: one `users` row can have many `auth_identities` (`provider`, `providerUid`). Both the Mini App (`initData`) and Telegram web login key on the **numeric Telegram user id** (not the OIDC `sub`), so the same person resolves to one user across both paths. The bot's user-upsert path goes through `src/lib/auth/upsertTelegramUser.ts`.

Linking, display names, avatars and account merging are described in full in [`docs/architecture/auth.md`](docs/architecture/auth.md). The rules that are easy to break:

- **Email auto-linking is on for GitHub and Google only, deliberately off for LINE**: LINE doesn't promise the email is verified, so matching on it would allow account takeover. Telegram has no email, so a Telegram user who signs in with Google/LINE without linking first gets a new, empty user.
- **Two users are only ever merged by the explicit, confirmed merge flow** (`src/lib/account-merge.ts` + `account-merge-db.ts`). Signing in with an identity that belongs to another user, while signed in, turns into a merge offer (`mergeRedirect`); the ticket id travels only in the httpOnly `merge_ticket` cookie, never a URL. Linking and merging are web-only (`Platform.linkIdentity` / `openInBrowser`), since OAuth can't run in Telegram's webview.
- **A new column referencing `users.id` must be moved in `mergeAccounts`**; a non-cascading one goes in `repointUserReferences` (`member-merge-db.ts`), which claiming a placeholder shares. The people inside `deleted_records.data` have no key to fail on; the same function rewrites them.
- **Telegram is linkable from the web too**: the adapter's `linkAccount` sets `users.telegram_id` (what the bot and Mini App key on) in the same transaction as the identity insert, and becomes a merge offer when another account already owns that id.
- Unlink only through `DELETE /api/me/identities/[provider]` (409s on the last method, `canUnlink`). **Never call the adapter's `unlinkAccount`**, which has no guard. Telegram can't be unlinked.
- **Names**: `first_name` / `last_name` are the provider's and `upsertTelegramUser` overwrites them on every update; `display_name` is the person's own choice and only `PATCH /api/me/profile` writes it. **Every rendered name goes through `displayName()`** (usually via `labelUser` / `labelMember`); `display-name-coverage.test.ts` fails any file that selects `users.firstName` without `users.displayName`. Names aren't unique; `memberLabels` disambiguates them.
- **Avatars** are resolved per request by `pickAvatar` / `resolveAvatars` (`src/lib/avatars.ts`) from `users.avatar_source` (null = automatic) and each login's `auth_identities.picture_url`. `upsertTelegramUser` writes `avatar_url` only when Telegram sent a photo.
- Google answers `403 disallowed_useragent` inside LINE's / Telegram's in-app browser, so `/login` disables the button there (`isInAppBrowser`).

Requests: the Mini App's store uses `tmaRawFetch` (`src/lib/tma-fetch.ts`, attaches the `tma` header); the Web App's uses `webRawFetch` (`src/lib/web-fetch.ts`, `credentials: "include"`, cookie-based).
