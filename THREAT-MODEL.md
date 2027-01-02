# Threat model: CurtainCall
<!-- threat-model-format: 1 -->

## System
CurtainCall is a multi-user TV and movie watchlist web app / PWA deployed on **Cloudflare Workers + D1 (SQLite)** with **Cloudflare Email Sending** (OTP sign-in/sign-up), **Cloudflare Zero Trust Access** (owner recovery on `/api/auth/access-login`), and **TMDB** metadata/availability enrichment. Public traffic serves the React SPA (`dist/`) and Hono REST API (`/api/*`). Infrastructure is split between **Wrangler** (`wrangler.toml`, `.github/workflows/deploy.yml`) and **Pulumi TypeScript** (`infra/`, `.github/workflows/infra.yml`). Tests (`tests/**`, `e2e/**`) and check scripts (`scripts/**`) do not ship in the Worker bundle.

### Deployment assumptions
- Exposed to the public internet on `curtaincall.us` and `www.curtaincall.us`; multi-user with open email OTP signup.
- Source repository is public; production secrets are kept in GitHub Actions Secrets and the `production` GitHub Environment.
- Production deploys and Pulumi applies run exclusively from protected `main` with `CODEOWNERS` review.
- Hosted on Cloudflare Workers (not self-hosted `workerd` or Workers with private VPC/Tunnel egress).
- The `curtaincall.us` zone routes Worker custom domains with Full (Strict) origin TLS.

## Principals
- P1 Unauthenticated internet visitor: reaches public UI assets, `/api/auth/*`, and `/api/shared/watchlist/:token`. Controls: HTTP headers, request bodies, email addresses, OTP/password guesses, share tokens. Trusted for: nothing.
- P2 Authenticated regular user: self-registered via email OTP. Controls: watchlist items/notes/ratings/order, preferences (`seed_title`, genres, providers), custom HTTPS `feed_url`s (and whatever their feed servers return), search query `q`. Trusted for: their own tenant-scoped data only.
- P3 Malicious/compromised upstream feed server: reached by scheduled/admin feed polling for any subscribed RSS/Atom/`web_page` URL. Controls: HTTP status, redirects, headers (`etag`, `content-type`), and up to 1 MB response body. Trusted for: nothing.
- P4 Owner / admin (`OWNER_EMAIL` or `role = 'admin'`): accesses `/api/auth/access-login` (behind Zero Trust Access) and `/api/admin/refresh`. Controls: manual refresh triggers, Cloudflare Access session. Trusted for: operational refresh of global catalog/feeds.
- P5 External PR contributor / Dependabot / collaborator: submits PRs or dispatches workflows. Controls: branch code, PR titles/refs, `workflow_dispatch` inputs. Trusted for: nothing on `pull_request` or unreviewed non-`main` branches.
- P6 Repository owner / CI operator: merges to protected `main` via `CODEOWNERS`, manages GitHub Secrets and `production` Environment. Trusted for: production deploys and Pulumi applies.

## Assets
- A1 Production Cloudflare credentials & state: `CLOUDFLARE_API_TOKEN`, R2 Pulumi state keys, `PULUMI_CONFIG_PASSPHRASE`, `TMDB_READ_TOKEN`, D1 database contents.
- A2 Admin & user accounts: `OWNER_EMAIL` admin session, user sessions, password hashes, email OTP codes.
- A3 Tenant data isolation: per-user watchlists, ratings, personal notes, custom sources, and share tokens.
- A4 Global service availability & quotas: scheduled feed polling/media refresh liveness, D1 row/storage budgets, Cloudflare Email Sending quota, TMDB API quota.
- A5 Origin/transport integrity: HTTPS confidentiality and certificate validation for `curtaincall.us`.

## Wanted
- W1 Arbitrary code execution or secret exfiltration in CI/CD pipelines or IaC workflows. Where: S5. Why: compromises A1.
- W2 Cross-tenant data exposure, authorization bypass, or authentication takeover (OTP/password/Access/CSRF/session). Where: S1, S2. Why: compromises A2, A3.
- W3 Unauthenticated or single-tenant denial of service that halts global polling/refresh or exhausts shared Worker CPU, D1, Email, or TMDB quotas. Where: S1, S2, S3, S4. Why: compromises A4.
- W4 Server-side request forgery (SSRF) or unsafe parser execution on untrusted remote feeds/HTML/XML. Where: S3, S4. Why: compromises A1, A4.
- W5 Transport or zone TLS weakening that allows MITM interception against proxied origins. Where: S5. Why: compromises A5.

## Not wanted
- N1 Attacks requiring an already-compromised repository owner (`P6`) or stolen production GitHub Secrets.
  Reason: trusted principal / out of scope for code review.
- N2 Self-DoS affecting only the attacking user's own watchlist or browser without impacting other tenants, shared budgets, or global jobs.
  Reason: accepted risk for tenant-isolated behavior.

## Validation
- V1 Every finding names the principal (`P1`–`P5`), concrete entry path (`file:line`), missing control, and impact across a trust boundary or shared resource.
- V2 Runtime and D1 changes are verified with `npm run lint`, `npm test` (including `tests/d1-perf.test.ts`), and `npm run build`.
- V3 Findings that depend on an external setting must state the exact deployment fact that decides them.

## Surfaces
### S1 Auth, Session & Recovery API
- paths: `src/api/auth.ts`, `src/api/password.ts`, `src/api/email.ts`, `src/api/routes.ts`
- reached by: P1, P2, P4
- input: email, password, 6-digit OTP code, `Cf-Access-Jwt-Assertion` JWT, cookies, `Origin` header, `token` param
- invariants:
  - I1 Mutating API routes enforce same-origin CSRF checks (`SameSite=Lax` + `Origin` header check). Enforced: `src/api/auth.ts` `createCsrfMiddleware`.
  - I2 Cloudflare Access JWTs are verified with `algorithms: ['RS256']`, issuer, and audience pinned, and restricted to `OWNER_EMAIL` or an existing admin account. Enforced: `src/api/auth.ts` `defaultJwtVerifier`, `resolveRequestUser`.
  - I3 Session and share tokens are generated with cryptographically secure randomness; session tokens are stored hashed in D1. Enforced: `src/api/password.ts`, `src/db/repository.ts`.
  - I4 OTP attempt counting and consumption are atomic; password changes revoke other sessions and pending OTP codes. Enforced: `src/db/repository.ts`, `src/api/routes.ts`.
  - I5 Admin routes (`/api/admin/*`) verify admin role before executing work. Enforced: `src/api/routes.ts` `requireAdmin`.
- sinks: D1 `users`/`sessions`/`email_otp_codes`, `env.EMAIL.send`, PBKDF2 password hashing, cookie issuance.

### S2 Authenticated Application API & D1 Repository
- paths: `src/api/routes.ts`, `src/db/repository.ts`, `src/db/instrumented-db.ts`, `src/domain/**`, `src/scoring/**`, `migrations/**`
- reached by: P1 (shared watchlist read only), P2, P4
- input: JSON request bodies, path IDs, share tokens, search query `q`, `feed_url`, `source_type`
- invariants:
  - I6 All D1 SQL queries use bound parameters and chunk `IN (...)` clauses to `<= 90` params. Enforced: `src/db/instrumented-db.ts` `chunkArray`, `scripts/check-d1-guards.mjs`.
  - I7 User-scoped queries filter by authenticated `user_id` derived from the verified session. Enforced: `src/db/repository.ts`.
  - I8 Share tokens are read-only and never grant write access or reveal other tenants' items. Enforced: `src/api/routes.ts`.
- sinks: D1 reads/writes, `damerauLevenshtein` fuzzy matching, outbound TMDB proxy fetches.

### S3 External Feed & HTML/XML Adapters
- paths: `src/adapters/rss.ts`, `src/adapters/tmdb.ts`
- reached by: P2 (URL registration), P3 (remote response content), P4 (manual refresh)
- input: `feed_url`, redirect `Location`, HTTP headers (`etag`, `content-type`), RSS/Atom XML and HTML bodies (up to 1 MB)
- invariants:
  - I9 Outbound feed fetches require `https:` on default port 443, disallow embedded credentials, validate each redirect hop (max 3), strip trailing hostname dots, and reject loopback/private hosts and IP literals. Enforced: `src/adapters/rss.ts` `validateFeedUrl`.
  - I10 Feed bodies are capped at 1 MB (`MAX_FEED_BYTES`) and XML `DOCTYPE`/`ENTITY` declarations are rejected before parsing. Enforced: `src/adapters/rss.ts` `readBodyWithByteCap`, `parseFeedXml`.
  - I11 XML parsing disables `jPath` and bounds `maxNestedTags: 20`; HTML extraction uses linear-time scanning without backtracking regexes; HTML numeric entity decoding rejects UTF-16 surrogates. Enforced: `src/adapters/rss.ts` `parseFeedXml`, `stripHtml`, `parseWebPageHtml`, `decodeHtmlEntities`.
- sinks: outbound `fetch()`, `fast-xml-parser`, HTML parsing, D1 `sources`/`source_mentions` writes.

### S4 Scheduled Refresh & Background Jobs
- paths: `src/index.ts`, `src/jobs/refresh.ts`
- reached by: Cloudflare Cron trigger, P3 (via polled sources), P4 (`POST /api/admin/refresh`)
- input: due rows from `sources`, `seasons`, `titles` and remote adapter responses
- invariants:
  - I12 Scheduled jobs operate under a shared `SubrequestBudget` (`MAX_SUBREQUESTS_PER_RUN`). Enforced: `src/jobs/refresh.ts`, `src/domain/types.ts`.
  - I13 Per-source fetch/parse exceptions are isolated and advance `next_check_at` failure backoff so one source cannot stall the batch. Enforced: `src/jobs/refresh.ts` `pollSourcesBatch`.
- sinks: shared D1 tables, outbound HTTP subrequests, Workers Observability logs.

### S5 CI/CD Workflows & Infrastructure as Code
- paths: `.github/workflows/**`, `.github/dependabot.yml`, `infra/**`, `wrangler.toml`, `public/_headers`
- reached by: P5, P6
- input: branch code, PR events, `workflow_dispatch` inputs, npm dependencies, GitHub Actions
- invariants:
  - I14 `ci.yml` and the `infra.yml` `validate` job run with `permissions: contents: read` and zero secrets. Enforced: `.github/workflows/ci.yml`, `.github/workflows/infra.yml`.
  - I15 Production `deploy.yml` and `infra.yml` `pulumi` jobs run only on `refs/heads/main` within the `production` GitHub Environment. Enforced: `.github/workflows/deploy.yml`, `.github/workflows/infra.yml`.
  - I16 Zone TLS uses `ssl = 'strict'`, and `workers_dev` / `preview_urls` are disabled in production. Enforced: `infra/src/zone.ts`, `wrangler.toml`.
- sinks: Cloudflare API (`CLOUDFLARE_API_TOKEN`), R2 Pulumi state, production D1 migrations, Worker deployments, DNS/TLS/Access settings.

## Global invariants
- G1 No raw secrets or share tokens are logged by custom application telemetry. Enforced: `src/api/routes.ts` (`d1_perf_warning` redaction).
- G2 All Worker D1 access uses request-scoped instrumentation. Enforced: `src/api/routes.ts` `getRepo`, `src/index.ts` `scheduled`.
- G3 Dependency lockfiles (`package-lock.json`, `infra/package-lock.json`) are installed via `npm ci` with Dependabot cooldowns in `.github/dependabot.yml`.
