---
name: open-pr
description: The steps before and while opening a Joubill pull request (rebase on dev, /code-review, checks, PR description). Use whenever you are about to open a PR or push the last commit of one.
---

# Open a pull request

Do these in order. Each one is a step the owner has asked for in past sessions; skipping one means the PR comes back.

1. **Base.** Branch from `dev`; the PR targets `dev`. Rebase onto the latest `origin/dev`, then read what changed there in the areas you touched and check for design conflicts, not only git conflicts. Say in the PR what you changed because of it.
2. **Run it.** Follow `.claude/skills/verify/SKILL.md` for anything a user can notice.
3. **Review.** Run `/code-review high --fix`. Fix every finding it reports, minor ones included; list anything you skip, with the reason, in the PR.
4. **Checks.** `pnpm typecheck`, `pnpm lint`, `pnpm format:check` and `pnpm test` pass. After a failure, re-run only what failed while you fix it. If dependencies or overrides changed, also run `pnpm lint` and `pnpm audit`, and fix CodeQL alerts. Report the results as they are, including what you could not run.
5. **Docs that go stale silently.** Per the maintenance rule at the top of `CLAUDE.md`: the matching `.claude/rules/*.md`, `docs/architecture/*.md` and, for anything a user sees, `src/app/help/**`. For a UI change run `pnpm check:page-pairs`.
6. **Done means done.** Reread what you said you would do (issue plan, earlier replies) and check each item is in the diff.
7. **Open it.** Title and commits per "The PR" in `CLAUDE.md`. The body follows `.github/pull_request_template.md`: the `Closes #N` / `Part of #N` / `No-issue` line, a summary with the why, and a test plan with the commands and results from steps 2 and 4. A UI change includes screenshots of every affected screen.
