# CurtainCall

Personal TV & movie discovery and watchlist web application for a single US viewer, grouped by **US streaming service** and **latest-season completion date** (`finale_date`).

See the full architecture and specification in [docs/designs/curtaincall.md](./docs/designs/curtaincall.md).

## Stack

- **Runtime & Storage:** Cloudflare Workers + D1 (SQLite) + Cron Triggers + Static Assets
- **API & Auth:** Hono + Cloudflare Access RS256 JWT verification (`jose`)
- **Frontend:** React + Vite (TypeScript)
- **RSS/Atom:** `fast-xml-parser` with SSRF/XXE/streaming-size guards
- **Tests:** Vitest + `@cloudflare/vitest-pool-workers` (Miniflare D1), Playwright UI E2E tests (screenshots, video & traces)

## Local Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy `.dev.vars.example` to `.dev.vars` and set your personal TMDB Read Access Token (`TMDB_READ_TOKEN`):

   ```bash
   cp .dev.vars.example .dev.vars
   ```

   Keep `ALLOW_LOCAL_DEV_AUTH=true` in `.dev.vars` for local development (strictly enforced to `localhost` / `127.0.0.1` only).

3. Apply local D1 migrations:

   ```bash
   npm run db:migrate:local
   ```

4. Start the Worker API and Vite UI dev servers (in two terminals):

   ```bash
   npm run dev:worker
   npm run dev:ui
   ```

   Open `http://localhost:5173` (Vite proxies `/api/*` and `/health` to `http://127.0.0.1:8787`).

## Deployment (Cloudflare Workers + D1)

1. Create your D1 database and update `database_id` in `wrangler.toml`:

   ```bash
   npx wrangler d1 create curtaincall
   ```

2. Apply remote migrations:

   ```bash
   npm run db:migrate:remote
   ```

3. Set production secrets (never enable `ALLOW_LOCAL_DEV_AUTH` in production):

   ```bash
   npx wrangler secret put TMDB_READ_TOKEN
   npx wrangler secret put CF_ACCESS_TEAM_DOMAIN
   npx wrangler secret put CF_ACCESS_AUD
   ```

4. Build and deploy:

   ```bash
   npm run build
   npx wrangler deploy
   ```

5. Protect the Worker URL with a **Cloudflare Zero Trust Access** policy restricted to your account, then open **Settings** in the app to add your initial RSS/Atom podcast, critic, and newsletter sources.

## Verification Commands

- `npm test` — Run all unit, Miniflare D1 integration, and D1 performance/query-plan guardrail tests (zero live network calls)
- `npm run test:perf` — Run only the D1 performance, query-plan (`EXPLAIN QUERY PLAN`), scaling, write-amplification, and 100-parameter guardrail suite (`tests/d1-perf.test.ts`)
- `npm run test:ui` — Run Playwright UI E2E tests across desktop & mobile viewports, capturing screenshots, videos, and traces (first time: `npx playwright install chromium`)
- `npm run test:ui:report` — Open the Playwright HTML report to inspect captured screenshots, `.webm` videos, and interactive traces
- `npm run test:ui:codegen` — Record new UI tests interactively by clicking through the app
- `npm run lint` — ESLint (`typescript-eslint`) + static D1 & migration guardrails (`npm run lint:d1`)
- `npm run typecheck` — Strict typecheck across `tsconfig.worker.json`, `tsconfig.ui.json`, and `tsconfig.e2e.json`
- `npm run build` — Full typecheck + Vite UI build (`dist/`) + `wrangler deploy --dry-run`

## Data Attribution

- This product uses the [TMDB API](https://www.themoviedb.org/) but is not endorsed or certified by TMDB.
- US streaming watch provider availability data is powered by [JustWatch](https://www.justwatch.com/) via TMDB.
- Personal/non-commercial use only under TMDB's free API terms.
