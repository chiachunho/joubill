# Review instructions

Failure in this repo means **someone's balance is quietly wrong** (an amount, a rate, a split or a settle-up that moves money without an error), or **someone reads or changes a group they are not a member of**. Either is always Important, and so is a migration that can lose or corrupt production rows.

- A claim about behavior needs a file and a line as evidence.
- If a bug is part of a pattern, say so and list every case, so all of them get fixed.
- Most rules here fail silently rather than loudly. Check the diff against the cross-cutting rules in `CLAUDE.md` and the area rule in `.claude/rules/` for each file it touches. In particular:
  - A route handler checks membership (`assertGroupMember`) before any query.
  - A record write goes through `src/lib/records/` and `logCreated` / `logUpdated` / `logDeleted`.
  - A conversion goes through `resolveRate`; a path that brings in a new currency calls `ensureGroupRate`.
  - A date is a zone-less `YYYY-MM-DD` from `src/lib/day.ts`, never `toISOString().slice(0, 10)`.
  - A new column referencing `users.id` is handled in `mergeAccounts` / `repointUserReferences`.
  - A migration is idempotent and works with both the old and the new release.
  - A renamed public REST or MCP field keeps its old name for three months.
  - A change to a shared page body (`src/components/pages/**`) works in both `/app` and `/mini`.
  - A change a user can see updates the help site (`src/app/help/**`).
- Skip `pnpm-lock.yaml`, generated files, and anything CI already checks (lint, Prettier, typecheck, unit tests, E2E).
- Style and naming are a Nit. Report five of those at most.
