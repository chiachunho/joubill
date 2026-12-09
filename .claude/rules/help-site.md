---
paths:
  - "src/app/help/**"
  - "src/lib/help-*.ts"
  - "src/lib/seo.ts"
  - "src/app/page.tsx"
  - "src/app/robots.ts"
  - "src/app/sitemap.ts"
  - "src/components/landing/**"
  - "src/components/help/**"
  - "mdx-components.tsx"
  - "src/lib/github-repo.ts"
---

# Help site, SEO and landing page

## Help site (`src/app/help/`)

Public Traditional-Chinese documentation, rendered from `.mdx` page files via
`@next/mdx` (`pageExtensions` + `withMDX` in `next.config.mjs`; `remark-gfm` for
tables, `rehype-slug` for heading anchors). Every MDX element is mapped to a
design-system-styled React component in the **root-level** `mdx-components.tsx`.
Tailwind v4 finds its classes by scanning the project itself (there is no `content`
list any more); keep that file outside anything `.gitignore`d, which the scan skips.

The remark/rehype plugins are passed to `createMDX` **by package name**
(`"remark-gfm"`, `"rehype-slug"`), not as imported functions: `pnpm dev`
(Turbopack) serialises the loader options and fails on a function. Keep
`@next/mdx` on the same major as `next` (both 15.x) — a mismatch fails Turbopack's
config validation.

The privacy policy and terms of service are help pages too (`/help/privacy`,
`/help/terms`, the URLs given to Google's OAuth consent screen). They describe what
the code actually collects and who sees it, so a change to stored personal data, a
new third-party service or a new login provider updates `privacy/page.mdx` in the
same commit. The contact address comes from `CONTACT_EMAIL` through
`<ContactEmail />` (`src/components/help/ContactEmail.tsx`), never a literal.

`src/lib/help-pages.ts` (`HELP_GROUPS`) is the one list of help pages: it drives the sidebar
(`src/app/help/layout.tsx`), the sitemap and each page's `<title>` / description (titled
groups 開始使用, 記帳與還款, 看帳, 群組, 更多, 說明). **Adding a page means adding
`src/app/help/<slug>/page.mdx` and an entry in `HELP_GROUPS`**, and the page starts with
`export const metadata = helpMetadata("<slug>")` (imported from `@/lib/seo`); `help-pages.test.ts`
fails when the folders, the list or the `metadata` export disagree. Pages are split by
topic, not by surface: 成員 (`members`) and 群組設定 (`group-settings`) cover
Telegram and web groups alike, and 登入與帳號 (`account`) covers both front ends.
**Renaming or merging a page adds a redirect in `next.config.mjs`** (old slugs
`group-management`, `invite-members`, `web-app` already have one), since old
links live on in chat history. Each topic has one full explanation; other pages
link to it with a heading anchor (`rehype-slug` ids, e.g.
`/help/members#誰會自動加入帳本`) rather than repeating it.

Entry points into the site are deliberately spread across every surface, since
documentation nobody can find is worthless: the bot's `/help` reply and both
`/start` welcomes carry a URL button, and 個人設定 → 關於 has 使用說明,
隱私權政策 and 服務條款 rows in the Mini App and Web App (`Platform.HelpAction`
takes the path); `/login` links the latter two under its buttons. All of them resolve the URL through
`src/lib/help-url.ts`, which derives it from `NEXT_PUBLIC_MINI_APP_URL`'s origin
rather than adding a second env var the two could disagree about. The Mini App
row calls `WebApp.openLink` instead of using an `<a>`, because navigating the
Mini App's own webview to `/help` would replace the app and strip its back button.

**The docs describe user-visible behaviour, so they go stale silently.** When a
change alters bot copy, a button label, a form field, or who is allowed to do
something, update `src/app/help/**` in the same commit.

## SEO (`src/lib/seo.ts`, `src/app/{robots,sitemap}.ts`)

Only `/` and `/help/**` are for search engines. Rules:

- The site origin comes from `NEXT_PUBLIC_MINI_APP_URL` through `siteOrigin()` (read from `process.env`, so a build without it still works); the root layout's `metadataBase`, `robots.ts` and `sitemap.ts` all use it. The root `title` has a `%s｜揪帳` template, so a page that wants a bare title uses `{ absolute }`.
- **`/app`, `/mini`, `/login` and `/join/<code>` carry `NO_INDEX`** (`robots: { index: false }`) and are also disallowed in `robots.ts`; a new page behind a login does the same. An invite link is a credential.
- Help pages get title, description, canonical and Open Graph from `helpMetadata(slug)` (descriptions live in `help-pages.ts`); the landing page carries `SoftwareApplication` JSON-LD (`softwareApplicationJsonLd`, serialised by `jsonLdString`, which escapes `<`). The landing copy, `SITE_DESCRIPTION` and the manifest description change together (the slogan 就這樣，記帳分帳就是這麼簡單 leads all three). The English name is `SITE_NAME_EN` (Joubill), shown beside 揪帳 in the title, landing nav and footer and as JSON-LD `alternateName`; the repo, package and plugin are all named `joubill` (the beancount metadata keys are `joubill_id` / `joubill_correction`; ledgers exported before the rename still carry `splitbill_id`).
- The social card is a static `src/app/opengraph-image.png` (copied to `twitter-image.png`); `ImageResponse` has no CJK font, so it is rendered from HTML once rather than generated at build.

## Landing page (`src/app/page.tsx` + `src/components/landing/`)

The public `/` page: product introduction and portfolio piece. Rules:

- `page.tsx` is a server component with `revalidate = 3600`. It asks Telegram for the bot's username (for `addToGroupLink`) through a **bare grammY `Api`**, never `getBot()`, which would pull in `@/db` and need every server env var at build time; with no token or no answer the button points at `HELP_PATH`. The GitHub star count comes from `fetchRepoStars` (`src/lib/github-repo.ts`, 2 s timeout, null hides the number).
- Repository and author links live only in `src/lib/github-repo.ts`.
- `LifeDemo` pictures a real expense card (recorded → edited in place → tombstone), so its button labels come from `BTN` and the tombstone keeps the real `X 記錄 · Y 刪除` wording; prose naming a button interpolates `BTN` too.
- Statements about other tools stay general and carry the date they were checked; a change of a competitor's plan, or of a figure derived from code (the currency count reads `SUPPORTED_CURRENCIES`), updates the page.

## Landing page decisions

- The page leads with what the app does better than other tools, presents being open source as a selling point, and keeps the GitHub link near the top. The licence stays MIT.
- The ⊕ 加到群組 button carries the Telegram icon.
- The footer year is computed in the default zone (Asia/Taipei), not the browser's.
