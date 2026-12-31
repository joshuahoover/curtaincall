# CurtainCall Engineering & D1 Performance Guardrails

CurtainCall runs on **Cloudflare Workers + D1 (SQLite)**. D1 is single-threaded per database and bills/throttles on `rows_read`, `rows_written`, and per-statement round trips. Follow these rules on every change.

## Mandatory D1 Rules

1. **No full table scans on growing tables (`titles`, `seasons`, `availability`, `watchlist_items`, `source_mentions`).**
   - Always drive joins from the selective table (e.g., `watchlist_items` filtered by `state`, or `source_mentions` filtered by `review_status`) instead of `SELECT ... FROM large_table WHERE EXISTS (...)`.
   - When querying all rows of `watchlist_items` joined to `seasons` or `availability` (e.g., `includeInactive = true`), use `CROSS JOIN` so SQLite drives from `watchlist_items` instead of flipping to a full scan of `availability`/`seasons`.
   - Avoid `OR` + `COALESCE(...)` predicates/sorts that defeat composite indexes (e.g., `listDueMovies` splits `next_check_at IS NULL` and `next_check_at <= ?` in a single `db.batch()` so SQLite stops at `LIMIT`).
   - Never add an index on `availability` starting with low-selectivity `region` (virtually all rows are `'US'`). Lead with `(title_id, season_id, region)`.

2. **Respect D1's hard 100 bound-parameter limit per statement.**
   - Never interpolate unbounded `IN (${placeholders})` clauses.
   - Always use `chunkArray(ids)` from `src/db/instrumented-db.ts` (`D1_SAFE_PARAM_CHUNK_SIZE = 90`) and execute chunks in a single `this.db.batch(stmts)`.
   - Enforced statically by `npm run lint:d1` and at runtime in tests by `tests/helpers/d1-guard.ts`.

3. **No write amplification or N+1 D1 loops.**
   - Never run unbounded `DELETE FROM <table>` followed by re-inserting every row. Diff against existing state and issue only changed `DELETE`/`INSERT ... ON CONFLICT DO UPDATE` statements inside `this.db.batch(stmts)` (skip `batch()` entirely on no-op saves).
   - Never `await this.db.prepare(...)` inside a `for`/`while` loop. Preload lookup data once, accumulate statements, and execute them in one `this.db.batch(stmts)`.
   - Never eagerly `SELECT * FROM titles` in scheduled jobs before confirming work is needed; project only the columns required (`listTitleMatchIndex()`).

4. **Safe D1 schema migrations (`migrations/*.sql`).**
   - SQLite's `PRAGMA defer_foreign_keys = ON` does **not** suppress `ON DELETE CASCADE` during `DROP TABLE`.
   - Whenever rebuilding a parent table (`titles`, `seasons`, `sources`, `providers`, `watchlist_items`), explicitly back up and restore all cascading child tables (see `migrations/0010_allow_half_star_ratings.sql`).

5. **Keep frontend API traffic lean.**
   - Do not re-fetch static/semi-static endpoints like `/api/providers` on view filter, sort, or grouping changes.
   - Client-side filters (e.g., service dropdown) must not trigger redundant `GET /api/watchlist` calls.

6. **Route all Worker D1 calls through request-scoped telemetry.**
   - Use `getRepo(c)` in `src/api/routes.ts` (backed by `createInstrumentedD1` in `src/db/instrumented-db.ts`) and keep `scheduled()` instrumented in `src/index.ts` so unexpected read/write/round-trip spikes emit structured `d1_perf_warning` logs in Cloudflare Workers Logs & Traces.
   - Never log raw share tokens or secrets in telemetry.

7. **Keep project documentation in sync with code changes.**
   - Whenever you change features, API endpoints, auth/email flows, database schema/migrations, scheduled jobs/budgets, UI views/PWA assets, or infrastructure/deployment config, update the affected docs in the same PR/commit:
     - `README.md` — overview, stack, setup/secrets, deployment, and verification commands.
     - `docs/designs/curtaincall.md` — architecture, auth, schema/migrations, API surface, scoring/grouping/refresh rules, and current behavior.
     - `docs/infrastructure.md` — Wrangler bindings/vars, Pulumi resources, Access paths, GitHub Actions workflows, and required secrets.
   - Historical ideation briefs (such as `docs/designs/concepts_brief.md`) do not need to be rewritten for routine changes.

## Required Verification Before Merging

Run all of the following locally (and ensure CI is green):

```bash
npm run lint        # ESLint + static D1/migration guardrails (`npm run lint:d1`)
npm test            # Unit + Miniflare D1 integration + D1 perf/query-plan guardrails (`tests/d1-perf.test.ts`)
npm run build       # TypeScript checks (worker/ui/e2e) + Vite build + Wrangler dry-run
```

If you add a new API endpoint, repository query, or background job:
- Add it to `tests/d1-perf.test.ts` (using `createTestD1Guard` + `auditExecutedQueryPlans` + `checkBudgetFailures`) to verify its real `EXPLAIN QUERY PLAN`, bound-parameter count, `rows_read`, `rows_written`, and round-trip budget under realistic scale.
- Run `npm run test:perf` to iterate quickly on D1 budgets.
- If you change UI data-fetching behavior, run `npm run test:ui` (Playwright) and verify the request-count test in `e2e/watchlist.spec.ts`.
- Confirm any affected documentation (`README.md`, `docs/designs/curtaincall.md`, `docs/infrastructure.md`) reflects your changes.
