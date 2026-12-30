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

## Deployment & Infrastructure as Code

All Cloudflare infrastructure is codified across:
- **`wrangler.toml`** — Worker runtime, D1 binding, Static Assets, Cron schedule, Custom Domains, Observability (Logs & Traces), non-secret Access `[vars]`, and required secret names (`[secrets]`).
- **`infra/` (Pulumi TypeScript)** — D1 database resource, `curtaincall.us` zone & hardened TLS settings, and all 3 Cloudflare Zero Trust Access applications & policies (state stored in Cloudflare R2).
- **`.github/workflows/deploy.yml` & `.github/workflows/infra.yml`** — Automated PR previews and `main` deploys.

See [docs/infrastructure.md](./docs/infrastructure.md) for the full ownership map, Cloudflare API token scopes, one-time R2 bootstrap/import walkthrough (`./infra/scripts/bootstrap-and-import.sh`), and platform-level items that cannot be codified.

Manual Worker deployment (for local/emergency deploys):

1. Apply remote migrations:

   ```bash
   npm run db:migrate:remote
   ```

2. Ensure the Worker secret is set (non-secret `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` live in `wrangler.toml` `[vars]`; never enable `ALLOW_LOCAL_DEV_AUTH` in production):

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
