# CurtainCall Infrastructure as Code

CurtainCall splits infrastructure cleanly across **Wrangler** (Worker deployment lifecycle) and **Pulumi TypeScript** (account, zone, D1, and Zero Trust Access infrastructure), backed by encrypted state in **Cloudflare R2**.

## 1. Ownership Map

| Layer | Managed By | Source of Truth | Resources |
|---|---|---|---|
| **Worker runtime & edge routing** | Wrangler | `wrangler.toml`, `.github/workflows/deploy.yml` | `curtaincall` Worker script, Static Assets (`dist/`), D1 binding (`DB`), Email Sending binding (`EMAIL`), Cron trigger (`0 */2 * * *`), `workers_dev = false`, `preview_urls = false`, Custom Domains (`curtaincall.us`, `www.curtaincall.us`, plus optional `EXTRA_CUSTOM_DOMAINS`), `[vars]` (`OWNER_EMAIL`, `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `EMAIL_FROM` — injected from GitHub Secrets on deploy), required secret contract (`TMDB_READ_TOKEN`), Observability Logs & Traces |
| **D1 database schema** | Wrangler | `migrations/*.sql` | SQLite tables, indexes, and schema migrations |
| **D1 database resource** | Pulumi (`infra/`) | `infra/src/d1.ts` | `curtaincall` D1 database (`readReplication = disabled`, `protect: true`) |
| **Dedicated domain zone & TLS** | Pulumi (`infra/`) | `infra/src/zone.ts` | Dedicated zone (`protect: true`) + 10 explicit `ZoneSetting`s (`ssl = strict`, `always_use_https = on`, `min_tls_version = 1.2`, `automatic_https_rewrites = on`, `tls_1_3 = on`, `brotli = on`, `http3 = on`, `ipv6 = on`, `opportunistic_encryption = on`, `security_level = medium`) |
| **Cloudflare Zero Trust Access** | Pulumi (`infra/`) | `infra/src/access.ts` | 3 reusable `ZeroTrustAccessPolicy` resources + 3 self-hosted `ZeroTrustAccessApplication` resources (`CurtainCall` scoped to `/api/auth/access-login` for owner One-time PIN sign-in/recovery while the rest of the app is open for public sign-up, `CurtainCall Public Share`, `CurtainCall PWA Public Assets`) across all configured `accessHostnames` |
| **Account-shared Cloudflare resources** | Read-only Pulumi lookups | `infra/src/index.ts` | Shared zone (`CF_SHARED_ZONE_ID`), Zero Trust org, and `One-time PIN` IdP (`CF_ONE_TIME_PIN_IDP_ID`) |

> **Why Wrangler + Pulumi instead of Pulumi-only?**
> Managing Worker bundles, static asset hashes, D1 SQL migrations, and Worker custom domains in Wrangler avoids state conflicts during every application deploy while Pulumi owns the durable Cloudflare control-plane resources around it.

## 2. What Cannot (or Should Not) Be in Project IaC

1. **Cloudflare Registrar domain registration:** Cloudflare's API and Terraform/Pulumi providers cannot purchase or register domains, renew billing, or manage WHOIS contacts. Registration remains in the Cloudflare Registrar dashboard.
2. **Account/owner identifiers & secret values:** Personal email addresses, account/zone/database IDs, Access UUIDs, API tokens, R2 S3 keys, and `PULUMI_CONFIG_PASSPHRASE` are kept out of the public repository. Placeholder values live in `wrangler.toml` and `infra/Pulumi.prod.yaml`, and production values are injected at runtime by GitHub Actions Secrets.
3. **Zero Trust account bootstrap:** Enabling the Cloudflare Zero Trust (`teams_free`) subscription on an account is a one-time account setup step.
4. **Account-shared resources:** Any shared domain zone, Zero Trust organization, `One-time PIN` IdP, `*.workers.dev` subdomain, and account-wide alerting policies are referenced read-only so CurtainCall's stack lifecycle cannot modify or destroy other projects on the same Cloudflare account.
5. **Custom domain DNS records (`100::` `AAAA`):** Cloudflare marks the proxied `100::` `AAAA` records for Worker custom domains as `read_only: true` (`origin_worker_id`). They are created and maintained automatically by the `custom_domain = true` routes in `wrangler.toml` (and any `EXTRA_CUSTOM_DOMAINS` injected during deploy).
6. **Pulumi state bucket bootstrap (`curtaincall-pulumi-state`):** The R2 bucket holding Pulumi state must exist before Pulumi can write state to it. `infra/scripts/bootstrap-and-import.sh` creates it idempotently on first run.
7. **GitHub branch protection on `main`:** Configured via GitHub branch protection / rulesets once the repository is public (requires PRs, CODEOWNER approval from `@joshuahoover`, up-to-date branches, and passing required CI checks; blocks force pushes and deletions).

## 3. Required Credentials & Permissions

### Cloudflare API Token (`CLOUDFLARE_API_TOKEN`)

Ensure the token stored in GitHub Actions Secrets has these permissions (scoped to your Cloudflare account and the zones you manage):

- **Account:**
  - `Workers Scripts: Edit`
  - `D1: Edit`
  - `Access: Apps and Policies: Edit`
  - `Access: Organizations, Identity Providers, and Groups: Read`
  - `Workers R2 Storage: Edit` (needed during one-time bootstrap to create `curtaincall-pulumi-state`)
- **Zone:**
  - `Zone: Edit`
  - `Zone Settings: Edit`
  - `Workers Routes: Edit`
  - `DNS: Edit` (for Wrangler Custom Domains)

### GitHub Actions Secrets

| Secret | Required By | Purpose |
|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | `deploy.yml`, `infra.yml` | Cloudflare account ID (also used to build the R2 Pulumi backend URL) |
| `CLOUDFLARE_API_TOKEN` | `deploy.yml`, `infra.yml` | Authenticates Wrangler and `@pulumi/cloudflare` |
| `CF_D1_DATABASE_ID` | `deploy.yml`, `infra.yml` (`bootstrap`) | D1 database UUID injected into `wrangler.toml` on deploy |
| `OWNER_EMAIL` | `deploy.yml`, `infra.yml` | Bootstrap admin email injected into `wrangler.toml` and Pulumi stack config |
| `CF_ACCESS_TEAM_DOMAIN` | `deploy.yml` | Cloudflare Zero Trust team domain (e.g. `<team>.cloudflareaccess.com`) |
| `CF_ACCESS_AUD` | `deploy.yml` | Cloudflare Access application audience (`AUD`) tag |
| `EXTRA_CUSTOM_DOMAINS` | `deploy.yml` (optional) | Comma-separated extra Worker custom domains prepended to `routes` in `wrangler.toml` |
| `TMDB_READ_TOKEN` | `deploy.yml` | Synced to the `curtaincall` Worker as a secret |
| `R2_ACCESS_KEY_ID` | `infra.yml` | Cloudflare R2 S3 API Access Key ID (scoped to `curtaincall-pulumi-state`) |
| `R2_SECRET_ACCESS_KEY` | `infra.yml` | Cloudflare R2 S3 API Secret Access Key |
| `PULUMI_CONFIG_PASSPHRASE` | `infra.yml` | Passphrase encrypting Pulumi state in R2 (generate with `openssl rand -base64 32`) |
| `CF_SHARED_ZONE_ID` | `infra.yml` | Zone ID for read-only shared zone lookup in `infra/src/index.ts` |
| `CF_ONE_TIME_PIN_IDP_ID` | `infra.yml` | Cloudflare Access One-time PIN IdP UUID |
| `CF_ACCESS_HOSTNAMES` | `infra.yml` (optional) | Comma-separated hostnames overriding `accessHostnames` in `infra/Pulumi.prod.yaml` |
| `CF_ZONE_ID`, `CF_ACCESS_MAIN_APP_ID`, `CF_ACCESS_SHARE_APP_ID`, `CF_ACCESS_PWA_APP_ID`, `CF_ACCESS_ALLOW_OWNER_POLICY_ID`, `CF_ACCESS_BYPASS_SHARE_POLICY_ID`, `CF_ACCESS_BYPASS_PWA_POLICY_ID` | `infra.yml` (`bootstrap` only) | Existing Cloudflare resource IDs for one-time state import |

## 4. One-Time Bootstrap & Import

You can run the one-time bootstrap **either via GitHub Actions** or locally:

- **Via GitHub Actions:** After configuring the secrets above, trigger **Actions → Infrastructure (Pulumi) → Run workflow → `command: bootstrap`** (or `gh workflow run infra.yml -f command=bootstrap`). This runs `infra/scripts/bootstrap-and-import.sh` and prints the `pulumi preview --diff` output (if a new `encryptionsalt` is generated in `infra/Pulumi.prod.yaml`, commit that non-secret salt via a pull request).
- **Locally:** Export `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `PULUMI_CONFIG_PASSPHRASE`, `OWNER_EMAIL`, and the `CF_*` resource IDs listed above, then run:

```bash
./infra/scripts/bootstrap-and-import.sh
```

> **Note on Pulumi CLI >= 3.256 + Cloudflare R2:** Both `infra/scripts/bootstrap-and-import.sh` and `.github/workflows/infra.yml` export `AWS_REQUEST_CHECKSUM_CALCULATION=when_supported` to avoid Cloudflare R2 rejecting Go Cloud's `UNSIGNED-PAYLOAD` checksum header (`pulumi/pulumi#24219`). Set that env var when running `pulumi` CLI commands locally against R2 as well.

## 5. CI/CD Workflows (`.github/workflows/` & `.github/dependabot.yml`)

- **`.github/workflows/ci.yml`** (PRs to `main`): runs `npm run lint`, `npm test`, `npm run build`, and Playwright UI E2E tests (`npm run test:ui`), uploading the Playwright report artifact. Runs safely with `contents: read` and no secrets, including on fork PRs.
- **`.github/workflows/deploy.yml`** (pushes to `main`, or manual `workflow_dispatch` on `refs/heads/main`): bound to the `production` GitHub Environment. Runs the same verification suite, injects production Wrangler config from GitHub Secrets, applies remote D1 migrations (`wrangler d1 migrations apply curtaincall --remote --force`), and deploys the Worker, static assets, and `TMDB_READ_TOKEN` secret.
- **`.github/workflows/infra.yml`:**
  - **Pull Requests** touching `infra/**`, `wrangler.toml`, or `.github/workflows/infra.yml`: runs only the secretless `validate` job (`npm --prefix infra run typecheck`) with `contents: read` and no secrets. Live secret-bearing Pulumi commands never execute on pull requests.
  - **Pushes to `main`** touching `infra/**` or `.github/workflows/infra.yml`: bound to the `production` GitHub Environment. Typechecks `infra/`, injects Pulumi config from GitHub Secrets, and runs `pulumi up` against `prod`.
  - **Manual dispatch (`workflow_dispatch` on `refs/heads/main` only):** run `preview`, `up`, `refresh`, or `bootstrap` on demand from the GitHub Actions UI against the `production` GitHub Environment.
- **`.github/dependabot.yml`:** weekly grouped minor/patch dependency updates with cooldowns (7d minor/patch, 14d major; security updates bypass cooldown) for root npm, `infra/`, and GitHub Actions.

## 6. Common Changes

- **Adding a custom domain:** Add the domain to `routes` in `wrangler.toml` (or `EXTRA_CUSTOM_DOMAINS` secret) AND to `accessHostnames` in `infra/Pulumi.prod.yaml` (or `CF_ACCESS_HOSTNAMES` secret). All 3 Access applications automatically expand across every hostname in `accessHostnames`.
- **Adding a public PWA/icon file:** Add the file to `public/` AND add its path to `PWA_PUBLIC_PATHS` in `infra/src/config.ts`.
- **Verifying `wrangler.toml` parity:** Compare `pulumi stack output accessMainAppAud` and `accessTeamDomain` against your `CF_ACCESS_AUD` and `CF_ACCESS_TEAM_DOMAIN` GitHub Secrets.
