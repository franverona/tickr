# Tickr — Claude Code instructions

Read [CONTRIBUTING.md](CONTRIBUTING.md) for the PR checks and commit rules. Dependabot auto-merges npm patch/minor updates except 0.x minor bumps. GitHub Actions and docker-compose bumps never auto-merge. CI starts its databases from `docker-compose.yml`.

## Next.js 16

Read `node_modules/next/dist/docs/` before writing Next.js code; APIs differ from older versions. `agentRules: false` in `next.config.ts` stops `next dev` generating an `AGENTS.md`; don't add one back.

## Architecture

- All DB access goes through `getRepository()` (`lib/db`), selected by `DB_TYPE` (`sqlite` default, `postgres`, `mysql`, `firestore`). `app/actions.ts` Server Actions are thin wrappers with no backend logic.
- SQL backends share `createSqlTaskRepository()` (`lib/db/shared/sql-repository.ts`); each backend only supplies `ensureSchema`, `boolIn`/`boolOut` and the tag-conflict strategy. Firestore is a separate implementation with tags/urls embedded on the task doc.
- New backend: implement `TaskRepository` (`lib/db/types.ts`) in `lib/db/<backend>/` and register it in `lib/db/factory.ts`.

## Rules

- **No API routes** except `/api/upload` and `/api/uploads/[...path]`. Route handlers get no CSRF check, so `/api/upload` checks `Origin` and `Content-Length` before parsing. `proxyClientMaxBodySize` in `next.config.ts` must stay above its 100 MB cap.
- **Login** (`lib/auth.ts`): `checkAccess()` decides who gets in and must fail closed; only `localhost` with no login variables set is open. `proxy.ts` handles the login and logout POSTs itself and has no matcher: exempting a path would let any Server Action through on it.
- **CSP**: `proxy.ts` sends a per-request nonce, so every page must render dynamically (`connection()` in `app/layout.tsx`) and inline scripts are blocked.
- **Every Server Action** gets the repository from `repository()` in `app/actions.ts`, before validating anything, and every route handler calls `hasAccess()` first. Don't rely on `proxy.ts` alone. `__tests__/actions-auth.test.ts` covers every exported action.
- **Uploads** are served through `/api/uploads` (a `beforeFiles` rewrite), because production indexes `public/` only at startup. Keep its `nosniff` + `sandbox` CSP; `proxy.ts` skips uploads because its CSP would replace that one.
- **Upload storage** (`lib/upload-store.ts`): `public/uploads/`, or a private Vercel Blob store when `usesBlob()`. With Blob, `/api/upload` only signs an address and the browser sends the file there (Vercel caps request bodies at 4.5 MB); reads still go through `/api/uploads`, which checks the session. Never make the store public or return its URLs.
- **Expected errors** from Server Actions are returned as `{ error }`, not thrown: production builds redact thrown messages (see `TagNameError` in `app/actions.ts`). Client-side import errors throw `ImportError` (`lib/import.ts`), the only type `ImportModal` shows.
- **Markdown previews** always pass `sanitizeMarkdown` in `rehypePlugins`: the preview enables `rehype-raw`.
- **Tag colors** are full Tailwind class strings and must appear literally in `COLOR_PALETTE` (`lib/constants.ts`).
- **SQL migrations** live in `lib/db/<backend>/migrate.ts` and must upgrade existing databases. A new column needs a guarded `ALTER` on all three: `ADD COLUMN` in try/catch (SQLite), `ADD COLUMN IF NOT EXISTS` (Postgres), an `information_schema` check first (MySQL). On Postgres/MySQL, add it to `createTable` too. Use existence checks for anything not safely retryable.
- **MySQL**: id/FK columns are `varchar(255)` + `utf8mb4_bin` (indexable, accent-sensitive slugs); `description` is `mediumtext`.
- **Firestore**: `createTask` needs a composite index (the emulator doesn't enforce it). Batches go through `chunk()` (500 ops / 10 MiB).
- **Link status sync** (`lib/link-sync/`) syncs MR/PR statuses: the engine (`index.ts`) owns throttling, per-provider pauses and `redirect: 'manual'` (so a redirect can't carry a token elsewhere); each provider (`gitlab.ts`, `github.ts`) implements `LinkProvider` and must only `match` links on its own `*_URL` origin and path, since its token goes to the URLs it builds. New host: add a provider to `PROVIDERS`. It runs in the background on the server; the page polls `syncLinkStatuses` while `running` is true.
- **Export/import is backend-agnostic**: ids are regenerated on import, tags are re-linked by lowercased label, and `#old-id` mentions are rewritten (`lib/db/mentions.ts`). Keep `__tests__/cross-backend-import-export.test.ts` passing.

## Testing

- Cross-backend tests use `POSTGRES_TEST_URL` / `MYSQL_TEST_URL` / `FIRESTORE_TEST_HOST` (never `DATABASE_URL` or a live Firestore project): they wipe the target database. They skip when the docker-compose service is down, except in CI.
- `lib/db/sqlite/migrate.ts` caches its run per module, so a test creating several in-memory DBs needs `vi.resetModules()` between them.
- Don't run `pnpm build` in this checkout: it overwrites the `.next` that pm2 serves. Use a separate worktree.
- Browser testing: never change remote Firestore data. Use SQLite or the emulator (`DB_TYPE=firestore FIRESTORE_EMULATOR_HOST=127.0.0.1:8080`). Don't copy `.env.local` into a worktree: it may point at the live project.
- Parallel agents share one Playwright MCP browser: give each its own dev port (`PORT=31xx pnpm dev`) and tab, and target the page by URL.
