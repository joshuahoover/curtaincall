## Summary

- What changed and why:
- AI / agent-driven? *(If an AI agent authored or assisted with this PR, state which tool and what it changed.)*

## D1 & Performance Checklist

Check every box that applies before merging:

- [ ] New/modified SQL queries avoid full table scans on growing tables (`titles`, `seasons`, `availability`, `watchlist_items`, `source_mentions`) and are covered by `tests/d1-perf.test.ts` (`auditExecutedQueryPlans` + read/write/round-trip budgets).
- [ ] All dynamic `IN (...)` queries use `chunkArray(...)` (`<= 90` bound params) and `db.batch(...)`.
- [ ] Mutations diff changes (no full-table `DELETE` + re-insert) and batch writes instead of `await db.prepare(...)` inside loops.
- [ ] Any `migrations/*.sql` rebuilding a parent table preserves cascading child tables (e.g., `watchlist_order`) and avoids low-selectivity leading index columns (e.g., `availability(region, ...)`).
- [ ] UI changes do not introduce redundant `/api/providers` or `/api/watchlist` fetches on filter/sort/group changes.

## Verification

- [ ] `npm run lint` (ESLint + `npm run lint:d1`)
- [ ] `npm test` (includes `tests/d1-perf.test.ts`)
- [ ] `npm run build`
- [ ] `npm run test:ui` (if UI changed)
- [ ] Updated affected docs (`README.md`, `docs/designs/curtaincall.md`, `docs/infrastructure.md`) where applicable
