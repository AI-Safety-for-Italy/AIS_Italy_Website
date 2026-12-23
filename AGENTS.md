# AIS Italy website

Profile: ais4i

## What this is
- Site of AI Safety Italia, www.ais4i.it, pages in English and Italian.
- Public site: Eleventy + Nunjucks + Tailwind, built into `_site/`. Pages in `src/content/`, components in `src/components/`, data in `src/data/`.
- Members area under `/app/` (polls, calendars, CRM and mentorship, forms, members, content tool): Vercel Functions in `api/`, shared code in `server/`, Postgres (PGlite locally).
- Tests: `node --test` files in `server/*.test.js` (`npm run test:meet`).
- Deploys are done by `.github/workflows/deploy.yml`, not by Vercel's git integration: push to `main` = production, push to `dev` = https://ais4i-dev.vercel.app.
- CI on a PR runs format check, lint and build only. Tests are not in CI.
- Five more workflows: calendar-reminders, db-backup, discord-check, retention, update-members.
- Node 20. For the members area read `server/README.md`.

## Release
Target: dev
- Every change is a branch, then a PR to the Target. `main` only when I say "main" or "prod". Never commit to `dev` or `main` directly.
- State the target before opening the PR ("PR to dev").
- Before any PR or merge: `npm run verify` (format check, eslint, build, tests).
- "Mergia se tutto ok" is standing permission: if checks are green, merge the PRs I named, only those, and report.
- A merge to `main` goes live at once. Check schema changes in `server/schema.js` twice before it.

## Preview
- After a UI change, start the local preview and give me the URL and port before any PR.
- `PORT=<port> MEET_DEV_DB=<own folder> npm run dev:meet` serves the site and `/app/` (stand-in Discord login, admin password `admin`, emails printed).
- `npm start` serves the static site only, on :8080.
- One port and one `MEET_DEV_DB` folder per worktree. Two servers must never share a database folder.

## Git
- Sync first: `git fetch origin`. If `origin/dev` is behind `origin/main`, say so and align dev before branching.
- One worktree per feature: `git worktree add -b feat/<name> ../AIS_Italy_Website-<name> origin/dev`, then `npm ci` there.
- After the merge: `git worktree remove ../AIS_Italy_Website-<name>`, delete the branch locally and on origin.
- The only remote is `origin` (AI-Safety-for-Italy/AIS_Italy_Website).

## Copy
- UI text is short. No explanatory sentences, no helper banners. I cut labels; do not add them back.
- Change the English and the Italian page together.

## Third-party setup
- Vercel, Discord, Google, register.it: do what you can in the browser with the AIS4I Chrome profile, then list my exact clicks.
- Secrets go in Vercel or in `.env.local` (git-ignored). Never print them, never commit them.
- DNS and mail are at register.it (mailbox `tech@ais4i.it`). Do not move the nameservers: that deletes the mailboxes.
