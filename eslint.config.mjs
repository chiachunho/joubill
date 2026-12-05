import coreWebVitals from "eslint-config-next/core-web-vitals";
import typescript from "eslint-config-next/typescript";
import simpleImportSort from "eslint-plugin-simple-import-sort";

import designTokens from "./scripts/eslint-design-tokens.mjs";

const config = [
  {
    // `next lint` only looked at a few source directories; `eslint .` walks everything, so
    // keep out the generated output that .gitignore already excludes (the Playwright report
    // is minified JS). eslint-config-next ignores .next, out and build itself.
    ignores: ["playwright-report/**", "test-results/**", "blob-report/**", ".vercel/**"],
  },
  ...coreWebVitals,
  ...typescript,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  {
    // Import order is the plugin's default grouping: side-effect imports, `node:` builtins,
    // packages (react, next/*, …), then `@/…`, then relative paths. `import type` sorts next
    // to the plain import of the same source. `pnpm lint --fix` applies it.
    plugins: { "simple-import-sort": simpleImportSort },
    rules: {
      "simple-import-sort/imports": "error",
      "simple-import-sort/exports": "error",
    },
  },
  {
    // Rules that need type information. The tsconfig must cover every file here (its
    // `**/*.ts` skips dot-directories, hence the explicit `src/app/.well-known` entry).
    files: ["**/*.{ts,tsx}"],
    languageOptions: { parserOptions: { projectService: true } },
    rules: {
      // A promise nobody awaits or catches fails without a trace; mark a deliberate one `void`.
      "@typescript-eslint/no-floating-promises": "error",
      // JSX handlers (`onClick={async () => …}`) are left alone: React ignores the returned
      // promise either way, and `() => void fn()` everywhere would only hide the same thing.
      "@typescript-eslint/no-misused-promises": [
        "error",
        { checksVoidReturn: { attributes: false } },
      ],
      "@typescript-eslint/await-thenable": "error",
      // A value added to a union must reach every switch over it (`default` opts out).
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        { considerDefaultExhaustiveForUnions: true },
      ],
    },
  },
  {
    rules: {
      "@typescript-eslint/consistent-type-imports": ["error", { fixStyle: "inline-type-imports" }],
      // CLAUDE.md keeps some modules dependency-free leaves (`expenseCard.ts`,
      // `src/bot/api.ts`) so the bot and the records layer never import each other.
      // The slowest rule here by far (most of a ~2.5 min `pnpm lint`), kept on purpose.
      "import/no-cycle": "error",
      "import/no-duplicates": "error",
      eqeqeq: ["error", "smart"],
    },
  },
  {
    // docs/design-system.md, enforced: radii and colours from the theme in src/app/globals.css,
    // no arbitrary font sizes or literal colours. Tests assert on what a user sees, not classes.
    files: ["src/**/*.{ts,tsx}", "mdx-components.tsx"],
    ignores: ["**/__tests__/**"],
    plugins: { design: designTokens },
    rules: { "design/tokens": "error" },
  },
  {
    // `vi.importActual<typeof import("…")>()` is how Vitest types a partial mock.
    files: ["**/__tests__/**", "e2e/**"],
    rules: {
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { fixStyle: "inline-type-imports", disallowTypeAnnotations: false },
      ],
    },
  },
  {
    // Playwright fixtures take a callback named `use`, which the hooks rule
    // reads as React's `use()` hook.
    files: ["e2e/**"],
    rules: { "react-hooks/rules-of-hooks": "off" },
  },
];

export default config;
