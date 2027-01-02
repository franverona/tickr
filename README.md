<div align="center">

<img src="./app/icon.svg" alt="Tickr logo" width="120" />

<h3>Tickr</h3>

[![CI](https://github.com/franverona/tickr/actions/workflows/ci.yml/badge.svg)](https://github.com/franverona/tickr/actions/workflows/ci.yml)

A local task management app for tracking work.

</div>

## Stack

Next.js 16, TypeScript, Tailwind CSS v4, and SQLite (default), Postgres, MySQL or Firestore.

## Features

- Active / Done / Archived tabs; Done and Archived grouped by week, with each Done week's count and median cycle time
- Docs: notes in their own view, with tags, links and attachments but no due date or done/archived state; convert a task to a doc or back (converting to a doc clears both)
- Done tasks older than 4 weeks move to Archived on page load (`AUTO_ARCHIVE_WEEKS` changes the weeks, `0` turns it off)
- Quick add with optional trailing tokens: a due date (`!today`, `!tomorrow`, `!fri`, `!YYYY-MM-DD`), existing one-word tags (`#bug`) and http(s) URLs, which become links
- Drag-and-drop reordering, search across the three task tabs (docs are searched separately, from Docs), and bulk actions (including select-all per week and copying the selection as Markdown)
- Tag filters with task counts; selecting several tags shows only tasks that have all of them. A "Due today / overdue" chip narrows Active to what's due
- Active tasks sorted manually or by due date (undated last)
- Context menu (right-click) to duplicate a task or doc, copy it as Markdown, download it as Markdown or HTML, print it or save it as PDF; quick due dates for active tasks (also in bulk); Undo in the toast after completing or archiving
- Markdown descriptions with clickable checklists (progress shown on cards), rich paste, CSV-to-table, and `:emoji`, `@mention` and `/snippet` autocomplete; mentioned tasks show as preview cards (state, tags, due date)
- Attachments: images and videos inline and resizable, images downloadable from a hover button; PDF, text, Markdown, CSV, JSON and ZIP as links (up to 100 MB)
- Due dates with overdue/today/soon badges and a daily browser notification
- Links per task; Jira, GitLab MR and GitHub PR links show as card badges. Each MR/PR link has a review status (draft, in review, merged, closed): click its icon in the task panel to change it, or set `GITLAB_TOKEN` / `GITHUB_TOKEN` to sync GitLab MRs / GitHub PRs automatically (see `.env.example`)
- Standup summary: "Copy last 7 days" copies tasks completed in the past 7 days with their MR/PR links (closed ones left out); each Done week also has a Copy button (it follows the tag filter)
- Command palette (`Cmd/Ctrl+K`), which finds tasks and docs by title, description, tag or link (a Jira key or MR number works), switches tabs, toggles the due-date sort and copies the last 7 days, and keyboard shortcuts (`?`)
- Export/import as ZIP (JSON or CSV, with attachments), across any backend

## Getting started

Requires Node 22 (22.22.2 or later) and pnpm 12 (`corepack enable`).

```bash
pnpm install
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000). A fresh database starts with a few predefined tags; deleted ones don't come back.

## Database

Set `DB_TYPE` (default `sqlite`). Copy `.env.example` to `.env.local`; `next dev`/`next start`, `pnpm backup` and `pnpm uploads:prune` all read it.

- **SQLite**: `./data/tasks.db`, created on first run. Delete it to reset.
- **Postgres / MySQL**: set `DATABASE_URL`. Local containers: `docker compose up -d postgres` or `mysql`. To reset one, `docker compose rm -sf <service> && docker volume rm tickr_tickr-<service>-data` (not `down -v`, which wipes both).
- **Firestore**: set `FIRESTORE_SERVICE_ACCOUNT_KEY` (service-account JSON on one line). This writes to the live project; for local work run `docker compose up -d firestore` and set `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080` instead. On a real project, the first task creation fails until you create the composite index linked in the server logs.

MySQL 26 won't open a volume created by 8.4. To keep that data, start it once on 9.7:

```bash
docker compose stop mysql
docker run -d --name tickr-mysql-hop -v tickr_tickr-mysql-data:/var/lib/mysql mysql:9.7
docker logs -f tickr-mysql-hop   # Ctrl+C once it says "ready for connections"
docker stop -t 60 tickr-mysql-hop && docker rm tickr-mysql-hop
docker compose up -d mysql
```

Postgres 18 mounts the volume one level up, so a volume created by the old Postgres 16 service starts as an empty database; the old data is still on the volume. To move it over, dump it with 16 and load it into 18:

```bash
docker compose stop postgres
docker run -d --name tickr-pg16 -e POSTGRES_PASSWORD=postgres -v tickr_tickr-postgres-data:/var/lib/postgresql/data postgres:16-alpine
docker exec tickr-pg16 pg_isready -U postgres   # repeat until it says "accepting connections"
docker exec tickr-pg16 pg_dump -U postgres -d tickr --clean --if-exists > tickr-pg16.sql
docker rm -f tickr-pg16
docker compose up -d postgres
docker exec -i tickr-postgres psql -U postgres -d tickr < tickr-pg16.sql
```

## Running with pm2

By default Tickr has no login, so it only listens on `127.0.0.1` and only answers `localhost` hosts. To reach it by any other name, set up the [login](#login).

```bash
npm install -g pm2
pnpm build
pm2 start "pnpm start -p 9876" --name tickr
pm2 save
pm2 startup   # registers with launchd
```

To update: `git pull && pnpm install && pnpm build && pm2 restart tickr`.

## Login

Needed to serve Tickr under any name besides `localhost`. You sign in with a password and a 6-digit code from an authenticator app, and a session lasts 7 days.

1. Serve Tickr over **HTTPS**: the session cookie requires it.
2. Run `pnpm login:setup` in a terminal. It asks for a password, gives you a key to add to your authenticator app, and prints `AUTH_PASSWORD_HASH` and `AUTH_TOTP_SECRET`. It saves nothing.
3. Set those two, `ALLOWED_HOSTS` to the site's name, and `SESSION_SECRET` to the output of `openssl rand -base64 32`. Then redeploy or restart.
4. If the site is public, limit login attempts in front of Tickr, which doesn't count them itself. On Vercel, add the [firewall rule](#vercel) below; elsewhere, limit requests per IP to paths starting with `/login` or `/_next/data/` in your reverse proxy. There, also cap request bodies at 110 MB for `/api/upload`, 22 MB for `/` (saves and imports) and 1 MB for everything else, and let each IP have only about 5 requests other than GET open at once (an import sends 4 uploads in parallel): Tickr holds each body in memory, even from logged-out visitors.

- **Lost phone or forgotten password:** run `pnpm login:setup` again and replace both values. Whoever can change these variables can get in, so protect your hosting and GitHub accounts with two-factor authentication.
- **Signing out everywhere:** change any of the three values. Logging out only clears that browser.
- **Code rejected:** check that the phone's clock is set automatically.
- **Locked with a 403:** an allowed host with a missing or malformed value is refused rather than served without a login.
- Once the values are set, `localhost` needs the login too.
- **On a phone:** open the site and choose **Add to Home Screen** (Safari's share menu, Chrome's menu) to use Tickr as an app.

### Vercel

Set `DB_TYPE` to `postgres`, `mysql` or `firestore`, with its variables from [Database](#database), in the project's environment variables. The default, SQLite, can't work there: Vercel keeps no files on disk.

`vercel.json` runs the server in Paris (`cdg1`); change it to the region closest to your database. Once the repository is connected (`vercel git connect`), merging to `main` deploys; other branches don't. After each deploy, `.github/workflows/post-deploy.yml` checks that the live site refuses logged-out visitors, and assigns you an issue if the check fails; change its `site` to your own. It only runs if **deployment_status Events** is on in the project's Git settings, which new projects have off.

Limit login attempts to 20 requests per IP every 10 minutes (a login takes about 3). The free plan includes one such rule:

```bash
vercel firewall rules add "Limit login attempts" --project <name> \
  --condition '{"type":"path","op":"pre","value":"/login"}' --or \
  --condition '{"type":"path","op":"pre","value":"/_next/data/"}' \
  --action rate_limit --rate-limit-window 600 --rate-limit-requests 20 --yes
vercel firewall publish --project <name>
```

Keep both paths: a request to `/_next/data/<id>/login.json` also reaches the login.

Uploads need a private Blob store, since Vercel keeps no files on disk:

1. `vercel blob create-store tickr-uploads --access private --region cdg1 --environment production --yes`, in the same region as the server.
2. Copy existing files, keeping their names: `vercel blob put public/uploads/<name> --pathname <name> --access private`.
3. To use the same files from another computer (running Tickr there, `pnpm backup` or `pnpm uploads:prune`), set `BLOB_READ_WRITE_TOKEN` there, copied from the project's environment variables on Vercel. Keep it as secret as a password: it can read and delete every file.

The free plan includes 1 GB of files and 10 GB of downloads a month. Past a limit, Vercel blocks the store for 30 days.

Link statuses sync if you set `GITLAB_TOKEN` / `GITHUB_TOKEN` on Vercel. A GitLab or GitHub server that needs a VPN can't be reached from there.

## Backups

`pnpm backup` writes `backups/tickr-<date>-<time>.zip` (or into `BACKUP_DIR`) in the export format, so it restores with Import. It keeps the 30 newest; an empty backup (usually the wrong backend) is named `…-empty.zip` and never counts toward or gets removed by that rotation, so delete those by hand. Daily at 03:00:

```bash
pm2 start "pnpm backup" --name tickr-backup --cron "0 3 * * *" --no-autorestart
pm2 save
```

## Uploads

Stored in `public/uploads/`, or in [Vercel Blob](#vercel) when it's connected, and never deleted with their task. `pnpm uploads:prune` lists unreferenced files; `--apply` deletes them. Files under a day old are kept, and it refuses to run on a backend with no tasks. Check the storage and database it prints first: against another database, files still in use look unreferenced.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).
