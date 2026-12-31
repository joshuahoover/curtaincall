# CurtainCall

Multi-user TV & movie discovery and watchlist web application for US viewers, grouped by **US streaming service** and **latest-season completion date** (`finale_date`).

See the full architecture and specification in [docs/designs/curtaincall.md](./docs/designs/curtaincall.md).

## Key Features

- **Watchlist & Watched views:** Separate Watchlist (`queued`, `watching`) and Watched (`completed`) tabs with half-star ratings (`0.5`–`5.0`), notes, manual provider overrides, preferred streaming services, custom drag-and-drop ordering, and persisted view preferences.
- **US Service & Finale-Date Grouping:** Group by US streaming service or rolling season completion-date bucket, sort by custom order, recommendation score, season completion date, or service, and filter by provider/tier (`subscription_base`, `free_with_ads`, `add_on_channel`).
- **Shared Discovery & Per-User Inbox:** Curated podcasts, newsletters, critic RSS feeds, and web pages are ingested once into shared `sources`/`source_mentions` tables, with per-user subscriptions (`user_sources`) and inbox decisions (`user_mention_decisions`).
- **Multi-User Auth & Owner Access Login:** Passwordless 6-digit email OTP sign-in/sign-up via Cloudflare Email Sending (`EMAIL` binding), optional password sign-in (`PBKDF2-SHA256`), HttpOnly session cookies, and Cloudflare Access One-time PIN login (`/api/auth/access-login`) for site admins.
- **Read-Only Public Sharing:** Shareable `/share/:token` view backed by unguessable per-user tokens.
- **Installable PWA:** Tier 1 Progressive Web App with `site.webmanifest`, service worker (`sw.js`), update banner, and offline status indicator.

## Stack

- **Runtime & Storage:** Cloudflare Workers + D1 (SQLite) + Cron Triggers (`0 */2 * * *`) + Static Assets + Email Sending (`SendEmail`)
- **API & Auth:** Hono + HttpOnly session cookies + Cloudflare Email Sending OTP + `PBKDF2-SHA256` passwords + Cloudflare Access RS256 JWT verification (`jose`)
- **Frontend:** React 19 + Vite (TypeScript) + PWA service worker
- **RSS/Atom & Web Sources:** `fast-xml-parser` with SSRF/XXE/streaming-size guards
- **Tests:** Vitest + `@cloudflare/vitest-pool-workers` (Miniflare D1), Playwright UI E2E tests (screenshots, video & traces)

## Local Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy `.dev.vars.example` to `.dev.vars` and set your TMDB Read Access Token (`TMDB_READ_TOKEN`):

   ```bash
   cp .dev.vars.example .dev.vars
   ```

   Keep `ALLOW_LOCAL_DEV_AUTH=true` in `.dev.vars` for local development (strictly enforced to `localhost` / `127.0.0.1` only). You can override the active dev user with the `X-Dev-User-Email` header. (Without a configured `EMAIL` binding, `POST /api/auth/otp/request` returns `503`.)

3. Apply local D1 migrations (`migrations/0001_*.sql` through `0014_*.sql`):

   ```bash
   npm run db:migrate:local
   ```

4. Start the Worker API and Vite UI dev servers (in two terminals):

   ```bash
   npm run dev:worker
   npm run dev:ui
   ```

   Open `http://localhost:5173` (Vite proxies `/api/*` and `/health` to `http://127.0.0.1:8787`).

## Deployment & Infrastructure as Code

All Cloudflare infrastructure is codified across:
- **`wrangler.toml`** — Worker runtime, D1 binding (`DB`), Static Assets (`ASSETS`), Email Sending binding (`EMAIL`), Cron schedule (`0 */2 * * *`), Custom Domains (`curtaincall.us`, `www.curtaincall.us`, plus optional `EXTRA_CUSTOM_DOMAINS` injected at deploy time), Observability (Logs & Traces), `[vars]` placeholders (`OWNER_EMAIL`, `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `EMAIL_FROM`), and required secret names (`[secrets]`).
- **`infra/` (Pulumi TypeScript)** — D1 database resource, `curtaincall.us` zone & hardened TLS settings, and all 3 Cloudflare Zero Trust Access applications & policies (state stored in Cloudflare R2).
- **`.github/workflows/ci.yml`, `deploy.yml`, & `infra.yml`** — Automated PR checks (lint, tests, build, Playwright E2E), Pulumi previews, and `main` deploys.
- **`.github/dependabot.yml`** — Weekly grouped dependency updates with cooldowns across root npm, `infra/`, and GitHub Actions.

See [docs/infrastructure.md](./docs/infrastructure.md) for the full ownership map, Cloudflare API token scopes, one-time R2 bootstrap/import walkthrough (`./infra/scripts/bootstrap-and-import.sh`), and platform-level items that cannot be codified.

Manual Worker deployment (for local/emergency deploys):

1. Apply remote migrations:

   ```bash
   npm run db:migrate:remote
   ```

2. Ensure the Worker secret is set (replace the placeholder `[vars]` in `wrangler.toml` with your own values or pass `--var` flags; never enable `ALLOW_LOCAL_DEV_AUTH` in production):

   ```bash
   npx wrangler secret put TMDB_READ_TOKEN
   ```

3. Build and deploy:

   ```bash
   npm run build
   npx wrangler deploy
   ```

## Verification Commands

- `npm test` — Run all unit, Miniflare D1 integration, and D1 performance/query-plan guardrail tests (zero live network calls)
- `npm run test:perf` — Run only the D1 performance, query-plan (`EXPLAIN QUERY PLAN`), scaling, write-amplification, and 100-parameter guardrail suite (`tests/d1-perf.test.ts`)
- `npm run test:ui` — Run Playwright UI E2E tests across desktop & mobile viewports, capturing screenshots, videos, and traces (first time: `npx playwright install chromium`)
- `npm run test:ui:report` — Open the Playwright HTML report to inspect captured screenshots, `.webm` videos, and interactive traces
- `npm run test:ui:codegen` — Record new UI tests interactively by clicking through the app
- `npm run lint` — ESLint (`typescript-eslint`, including `infra/src`) + static D1 & migration guardrails (`npm run lint:d1`)
- `npm run typecheck` — Strict typecheck across `tsconfig.worker.json`, `tsconfig.ui.json`, and `tsconfig.e2e.json`
- `npm run typecheck:infra` — Strict typecheck for the `infra/` Pulumi TypeScript project
- `npm run build` — Full typecheck + Vite UI build (`dist/`) + `wrangler deploy --dry-run`

## Data Attribution

- This product uses the [TMDB API](https://www.themoviedb.org/) but is not endorsed or certified by TMDB.
- US streaming watch provider availability data is powered by [JustWatch](https://www.justwatch.com/) via TMDB.
- Personal/non-commercial use only under TMDB's free API terms.

## Contributing

Contributions — including clearly disclosed AI/agent-driven PRs — are welcome. See [CONTRIBUTING.md](./CONTRIBUTING.md) for the quick start, required checks, and PR process.

## License

Source code is licensed under the [MIT License](./LICENSE). The MIT license applies only to this repository's source code; anyone deploying or redistributing an instance must provide their own TMDB API token and comply with TMDB, JustWatch, and any configured feed/source terms of service.
