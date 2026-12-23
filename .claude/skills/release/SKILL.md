---
name: release
description: Start a feature, open its pull request, merge it and clean up (`start`, `pr`, `merge`, `done`), in the AIS Italy website repo. Use when the user says "pr su dev", "commit pr e merge se va tutto bene", "mergia", "mergia la pr sul main", "mergia se tutto ok", "committa tutto e manda in prod", "l'hai pushata sulla pr?", "nuova feature", or asks to open, check or merge a PR here.
---

# Release

Read the `## Release` block in `AGENTS.md` first. `Target:` there is the base branch (today: `dev`). `main` only when the user's message says "main" or "prod". Say the target in your first line, before any git command.

## start <name>

1. `git fetch origin`
2. `git worktree add ../AIS_Italy_Website-<name> -b feat/<name> origin/<target>` (`fix/<name>` for a fix), then `npm ci` in it. Work only in that folder.
3. Preview: pick a port that is not in use (and not listed in `.claude/launch.json`, if that file exists), then
   `PORT=<port> MEET_DEV_DB=<a folder in your scratchpad> npm run dev:meet`
   Give the user `http://localhost:<port>` before any PR. Stop the server when the feature is done.

## pr

1. `git status` and `git diff --stat`: the diff holds only this feature. Unrelated files stay out.
2. `npm run verify`. It runs the format check, eslint, the build and the tests; CI does not run the tests. Fix and rerun until it passes. Do not open a PR on a failing verify.
3. Commit (`feat: ...`, `fix: ...`), then `git push -u origin <branch>`.
4. `gh pr create --base <target> --fill` if the branch has no PR; otherwise the push updated it.
5. `gh pr checks <number> --watch`.

## merge ("mergia", "merge se va tutto bene")

1. Merge only the PRs the user named, or the one of this session.
2. Check twice: `gh pr view <number> --json state,mergeable,statusCheckRollup,baseRefName`, and `npm run verify` passed on the pushed commit. If `mergeable` is not `MERGEABLE`, or a check is red, or the base is not the stated target: stop and say why in one line.
3. `gh pr merge <number> --merge`
4. Watch the deploy of the target branch: `gh run watch` on the run that the merge started. `dev` goes to https://ais4i-dev.vercel.app; `main` goes to https://www.ais4i.it.

"manda in prod" and "sul main" mean a PR from `dev` to `main`: `gh pr create --base main --head dev`, then the merge steps above.

## done

1. `gh pr view <number> --json state,mergedAt` must say `MERGED`.
2. `git worktree remove ../AIS_Italy_Website-<name>`; `git branch -d <branch>`. If git refuses because of uncommitted or unmerged work, stop and list the files. Never force.
3. `git push origin --delete <branch>` for a merged `feat/` or `fix/` branch only. Never delete `dev`, `main` or `design-improvements`.
4. `git fetch origin --prune`.

## Closing line (always the same)

`PR <url> | base <target> | verify: passed/failed | checks: green/red | merged: yes/no | live: <url> | worktree: removed/kept`
