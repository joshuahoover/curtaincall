# CurtainCall Infrastructure as Code

CurtainCall splits infrastructure cleanly across **Wrangler** (Worker deployment lifecycle) and **Pulumi TypeScript** (account, zone, D1, and Zero Trust Access infrastructure), backed by encrypted state in **Cloudflare R2**.

## 1. Ownership Map

| Layer | Managed By | Source of Truth | Resources |
|---|---|---|---|
| **Worker runtime & edge routing** | Wrangler | `wrangler.toml`, `.github/workflows/deploy.yml` | `curtaincall` Worker script, Static Assets (`dist/`), D1 binding (`DB`), Email Sending binding (`EMAIL`), Cron trigger (`0 */2 * * *`), `workers_dev`, `preview_urls`, Custom Domains (`curtaincall.joshuahoover.com`, `curtaincall.us`, `www.curtaincall.us`), plaintext `[vars]` (`OWNER_EMAIL`, `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `EMAIL_FROM`), required secret contract (`TMDB_READ_TOKEN`), Observability Logs & Traces |
| **D1 database schema** | Wrangler | `migrations/*.sql` | SQLite tables, indexes, and schema migrations |
| **D1 database resource** | Pulumi (`infra/`) | `infra/src/d1.ts` | `curtaincall` D1 database (`2b8086fb-de93-4408-87e1-571d19e5fe2e`), `readReplication = disabled`, `protect: true` |
| **Dedicated domain zone & TLS** | Pulumi (`infra/`) | `infra/src/zone.ts` | `curtaincall.us` zone (`998a92b2eaa45f08ea5f244b7ccf888d`, `protect: true`) + 10 explicit `ZoneSetting`s (`ssl = full`, `always_use_https = on`, `min_tls_version = 1.2`, `automatic_https_rewrites = on`, `tls_1_3 = on`, `brotli = on`, `http3 = on`, `ipv6 = on`, `opportunistic_encryption = on`, `security_level = medium`) |
| **Cloudflare Zero Trust Access** | Pulumi (`infra/`) | `infra/src/access.ts` | 3 reusable `ZeroTrustAccessPolicy` resources + 3 self-hosted `ZeroTrustAccessApplication` resources (`CurtainCall` scoped to `/api/auth/access-login` for owner One-time PIN sign-in/recovery while the rest of the app is open for public sign-up, `CurtainCall Public Share`, `CurtainCall PWA Public Assets`) across all 4 hostnames |
| **Account-shared Cloudflare resources** | Read-only Pulumi lookups | `infra/src/index.ts` | `joshuahoover.com` zone (`e3637d509aad59e62b841591a5e4460a`), `jhoover.cloudflareaccess.com` Zero Trust org, `One-time PIN` IdP (`39cece64-db36-4f66-98d9-5c11d400e82e`) |

> **Why Wrangler + Pulumi instead of Pulumi-only?**
> Managing Worker bundles, static asset hashes, D1 SQL migrations, and Worker custom domains in Wrangler avoids state conflicts during every application deploy while Pulumi owns the durable Cloudflare control-plane resources around it.

## 2. What Cannot (or Should Not) Be in Project IaC

1. **Cloudflare Registrar domain registration (`curtaincall.us`):** Cloudflare's API and Terraform/Pulumi providers cannot purchase or register domains, renew billing, or manage WHOIS contacts. Registration remains in the Cloudflare Registrar dashboard (auto-renew enabled, expires `2027-12-30`).
2. **Secret values (`TMDB_READ_TOKEN`, `CLOUDFLARE_API_TOKEN`, R2 S3 keys, `PULUMI_CONFIG_PASSPHRASE`):** Secret *names* are codified (`wrangler.toml` `[secrets]` and GitHub workflow env vars), while secret *values* stay in GitHub Actions Secrets / Wrangler secrets. Non-secret Access identifiers (`CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD`) are codified directly in `wrangler.toml` `[vars]`.
3. **Zero Trust account bootstrap:** Enabling the Cloudflare Zero Trust (`teams_free`) subscription on an account is a one-time account setup step.
4. **Account-shared resources:** `joshuahoover.com`, the `jhoover.cloudflareaccess.com` Zero Trust organization, the `One-time PIN` IdP, the `jhoover.workers.dev` subdomain, and account-wide alerting policies are shared with other projects (`joshuahoover.com`, `snopees.com`, `mypod.online`). CurtainCall references them read-only so its stack lifecycle can never modify or destroy shared infrastructure.
5. **Custom domain DNS records (`100::` `AAAA`):** Cloudflare marks the proxied `100::` `AAAA` records for `curtaincall.us`, `www.curtaincall.us`, and `curtaincall.joshuahoover.com` as `read_only: true` (`origin_worker_id`). They are created and maintained automatically by the `custom_domain = true` routes in `wrangler.toml`.
6. **Pulumi state bucket bootstrap (`curtaincall-pulumi-state`):** The R2 bucket holding Pulumi state must exist before Pulumi can write state to it. `infra/scripts/bootstrap-and-import.sh` creates it idempotently on first run.
7. **GitHub branch protection on `main`:** The repository is `PRIVATE`, and GitHub's API returns `403` for branch protection unless the repository is public or on a GitHub Pro plan.

## 3. Required Credentials & Permissions

### Cloudflare API Token (`CLOUDFLARE_API_TOKEN`)

Ensure the token stored in GitHub Actions Secrets has these permissions (scoped to account `a7d0070447e36be30282cae818cdb3d3` and zones `curtaincall.us` + `joshuahoover.com`):

- **Account:**
  - `Workers Scripts: Edit`
  - `D1: Edit`
  - `Access: Apps and Policies: Edit`
  - `Access: Organizations, Identity Providers, and Groups: Read`
  - `Workers R2 Storage: Edit` (needed during one-time bootstrap to create `curtaincall-pulumi-state`)
- **Zone (`curtaincall.us`, `joshuahoover.com`):**
  - `Zone: Edit`
  - `Zone Settings: Edit`
  - `Workers Routes: Edit`
  - `DNS: Edit` (for Wrangler Custom Domains)

### GitHub Actions Secrets

| Secret | Used By | Purpose |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | `deploy.yml`, `infra.yml` | Authenticates Wrangler and `@pulumi/cloudflare` |
| `TMDB_READ_TOKEN` | `deploy.yml` | Synced to the `curtaincall` Worker as a secret |
| `R2_ACCESS_KEY_ID` | `infra.yml` | Cloudflare R2 S3 API Access Key ID (scoped to `curtaincall-pulumi-state`) |
| `R2_SECRET_ACCESS_KEY` | `infra.yml` | Cloudflare R2 S3 API Secret Access Key |
| `PULUMI_CONFIG_PASSPHRASE` | `infra.yml` | Passphrase encrypting Pulumi state in R2 (generate with `openssl rand -base64 32`) |

> **Cleanup note:** Once `wrangler.toml` `[vars]` has been deployed to production, the legacy `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` GitHub Actions Secrets are no longer read by `deploy.yml` and can be deleted.

## 4. One-Time Bootstrap & Import

You can run the one-time bootstrap **either via GitHub Actions (zero local setup)** or locally:

- **Via GitHub Actions (easiest):** After adding `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `PULUMI_CONFIG_PASSPHRASE` to repository secrets, trigger **Actions → Infrastructure (Pulumi) → Run workflow → `command: bootstrap`** (or `gh workflow run infra.yml -f command=bootstrap`). This runs `infra/scripts/bootstrap-and-import.sh`, commits the generated `encryptionsalt` in `infra/Pulumi.prod.yaml` back to `main`, and prints the `pulumi preview --diff` output.
- **Locally:**

```bash
export CLOUDFLARE_API_TOKEN="<your-cloudflare-api-token>"
export AWS_ACCESS_KEY_ID="<your-r2-access-key-id>"
export AWS_SECRET_ACCESS_KEY="<your-r2-secret-access-key>"
export PULUMI_CONFIG_PASSPHRASE="<your-passphrase>"

./infra/scripts/bootstrap-and-import.sh
```

What the script does:
1. Creates the `curtaincall-pulumi-state` R2 bucket if it does not exist.
2. Converts the two legacy app-scoped Access policies (`Allow j@joshuahoover.com` and `Bypass for shared watchlist`) into reusable policies via `PUT .../make_reusable`, preserving their exact UUIDs with zero downtime.
3. Logs into the Cloudflare R2 S3-compatible backend (`s3://curtaincall-pulumi-state?...`) and initializes/selects the `prod` stack.
4. Imports all 18 existing Cloudflare resources (D1 database, `curtaincall.us` zone, 10 zone settings, 3 Access policies, and 3 Access applications) into Pulumi state with `protect: true` on `curtaincall-db`, `curtaincall-zone`, and `curtaincall-access-app`.
5. Runs `pulumi preview --diff` — the only expected changes are the two intentional TLS hardening updates on `curtaincall.us` (`always_use_https: off -> on` and `min_tls_version: 1.0 -> 1.2`).

After the script succeeds:
1. If `pulumi stack init prod` added `encryptionsalt` to `infra/Pulumi.prod.yaml`, commit that line to git (it is a non-secret salt).
2. Add `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `PULUMI_CONFIG_PASSPHRASE` to GitHub repository secrets.
3. Apply the initial preview either locally (`npm run infra:up`) or by merging to `main` (which triggers `.github/workflows/infra.yml`).

> **Note on Pulumi CLI >= 3.256 + Cloudflare R2:** Both `infra/scripts/bootstrap-and-import.sh` and `.github/workflows/infra.yml` export `AWS_REQUEST_CHECKSUM_CALCULATION=when_supported` to avoid Cloudflare R2 rejecting Go Cloud's `UNSIGNED-PAYLOAD` checksum header (`pulumi/pulumi#24219`). Set that env var when running `pulumi` CLI commands locally against R2 as well.

## 5. CI/CD Workflows (`.github/workflows/` & `.github/dependabot.yml`)

- **`.github/workflows/ci.yml`** (PRs to `main`): runs `npm run lint`, `npm test`, `npm run build`, and Playwright UI E2E tests (`npm run test:ui`), uploading the Playwright report artifact.
- **`.github/workflows/deploy.yml`** (pushes to `main`): runs the same verification suite, applies remote D1 migrations (`wrangler d1 migrations apply curtaincall --remote --force`), and deploys the Worker, static assets, and `TMDB_READ_TOKEN` secret.
- **`.github/workflows/infra.yml`:**
  - **Pull Requests** touching `infra/**`, `wrangler.toml`, or `.github/workflows/infra.yml`: typechecks `infra/` (`npm --prefix infra run typecheck`), runs `pulumi preview --diff` against `prod`, and posts the plan as a PR comment. (For `dependabot[bot]` PRs without Dependabot secrets configured, the live Pulumi preview is skipped cleanly after typecheck passes.)
  - **Pushes to `main`** touching `infra/**` or `.github/workflows/infra.yml`: typechecks `infra/` and runs `pulumi up` against `prod`.
  - **Manual dispatch (`workflow_dispatch`):** run `preview`, `up`, `refresh`, or `bootstrap` on demand from the GitHub Actions UI.
- **`.github/dependabot.yml`:** weekly grouped minor/patch dependency updates with cooldowns (7d minor/patch, 14d major; security updates bypass cooldown) for root npm, `infra/`, and GitHub Actions.

## 6. Common Changes

- **Adding a custom domain:** Add the domain to `routes` in `wrangler.toml` AND to `curtaincall-infra:accessHostnames` in `infra/Pulumi.prod.yaml`. All 3 Access applications automatically expand across every hostname in `accessHostnames`.
- **Adding a public PWA/icon file:** Add the file to `public/` AND add its path to `PWA_PUBLIC_PATHS` in `infra/src/config.ts`.
- **Verifying `wrangler.toml` parity:** Compare `pulumi stack output accessMainAppAud` and `accessTeamDomain` against `[vars]` in `wrangler.toml`.
