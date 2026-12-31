#!/usr/bin/env bash
set -euo pipefail

# One-time, idempotent bootstrap & import script for CurtainCall Pulumi state.
#
# What this does:
#   1. Creates the Cloudflare R2 state bucket (`curtaincall-pulumi-state`) if missing.
#   2. Converts CurtainCall's two legacy app-scoped Access policies into account-level
#      reusable policies (preserving their exact UUIDs with zero downtime).
#   3. Logs into the Cloudflare R2 S3-compatible Pulumi backend and initializes/selects
#      the `prod` stack.
#   4. Imports all 18 existing CurtainCall Cloudflare resources into Pulumi state
#      (skipping any already tracked in state).
#   5. Runs `pulumi preview` so you can verify the exact diff (expected: only the two
#      intentional TLS hardening changes on `curtaincall.us`: `always_use_https` -> `on`
#      and `min_tls_version` -> `1.2`).
#
# Required environment variables:
#   CLOUDFLARE_API_TOKEN      Cloudflare API token (D1, Zone, Zone Settings, Access, R2)
#   AWS_ACCESS_KEY_ID         Cloudflare R2 S3 Access Key ID
#   AWS_SECRET_ACCESS_KEY     Cloudflare R2 S3 Secret Access Key
#   PULUMI_CONFIG_PASSPHRASE  Passphrase encrypting Pulumi stack state in R2

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INFRA_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

ACCOUNT_ID="${CLOUDFLARE_ACCOUNT_ID:-}"
STATE_BUCKET="${PULUMI_STATE_BUCKET:-curtaincall-pulumi-state}"
BACKEND_URL="s3://${STATE_BUCKET}?endpoint=${ACCOUNT_ID}.r2.cloudflarestorage.com&region=auto&s3ForcePathStyle=true"
STACK_NAME="${PULUMI_STACK_NAME:-prod}"

# Existing live Cloudflare resource IDs (supply via environment variables)
D1_DATABASE_ID="${CF_D1_DATABASE_ID:-}"
ZONE_ID="${CF_ZONE_ID:-}"
MAIN_APP_ID="${CF_ACCESS_MAIN_APP_ID:-}"
SHARE_APP_ID="${CF_ACCESS_SHARE_APP_ID:-}"
PWA_APP_ID="${CF_ACCESS_PWA_APP_ID:-}"
ALLOW_OWNER_POLICY_ID="${CF_ACCESS_ALLOW_OWNER_POLICY_ID:-}"
BYPASS_SHARE_POLICY_ID="${CF_ACCESS_BYPASS_SHARE_POLICY_ID:-}"
BYPASS_PWA_POLICY_ID="${CF_ACCESS_BYPASS_PWA_POLICY_ID:-}"
OWNER_EMAIL="${OWNER_EMAIL:-owner@example.com}"

for var in \
  CLOUDFLARE_API_TOKEN \
  AWS_ACCESS_KEY_ID \
  AWS_SECRET_ACCESS_KEY \
  PULUMI_CONFIG_PASSPHRASE \
  CLOUDFLARE_ACCOUNT_ID \
  CF_D1_DATABASE_ID \
  CF_ZONE_ID \
  CF_ACCESS_MAIN_APP_ID \
  CF_ACCESS_SHARE_APP_ID \
  CF_ACCESS_PWA_APP_ID \
  CF_ACCESS_ALLOW_OWNER_POLICY_ID \
  CF_ACCESS_BYPASS_SHARE_POLICY_ID \
  CF_ACCESS_BYPASS_PWA_POLICY_ID; do
  if [ -z "${!var:-}" ]; then
    echo "Error: required environment variable ${var} is not set." >&2
    exit 1
  fi
done

if ! command -v pulumi >/dev/null 2>&1; then
  echo "Error: pulumi CLI is not installed. See https://www.pulumi.com/docs/iac/download-install/" >&2
  exit 1
fi

# Workaround for Pulumi CLI >= 3.256 + Cloudflare R2 S3 checksum header incompatibility
# (https://github.com/pulumi/pulumi/issues/24219).
export AWS_REQUEST_CHECKSUM_CALCULATION="${AWS_REQUEST_CHECKSUM_CALCULATION:-when_supported}"

echo "==> 1. Ensuring R2 state bucket '${STATE_BUCKET}' exists..."
BUCKET_HTTP="$(curl -sS -o /dev/null -w '%{http_code}' \
  -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
  "https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/r2/buckets/${STATE_BUCKET}")"

if [ "${BUCKET_HTTP}" = "200" ]; then
  echo "    Bucket '${STATE_BUCKET}' already exists."
elif [ "${BUCKET_HTTP}" = "404" ]; then
  curl -fsS -X POST \
    -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
    -H "Content-Type: application/json" \
    -d "{\"name\":\"${STATE_BUCKET}\"}" \
    "https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/r2/buckets" >/dev/null
  echo "    Created R2 bucket '${STATE_BUCKET}'."
elif [ "${BUCKET_HTTP}" = "403" ]; then
  echo "    Skipping R2 bucket API check (HTTP 403 — token lacks Workers R2 Storage scope; assuming bucket already exists and will verify via S3 login)."
else
  echo "Error: unexpected HTTP ${BUCKET_HTTP} checking R2 bucket '${STATE_BUCKET}'." >&2
  exit 1
fi

make_policy_reusable() {
  local app_id="$1"
  local policy_id="$2"
  local label="$3"

  local body is_reusable
  body="$(curl -fsS \
    -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
    "https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/access/policies/${policy_id}")"
  is_reusable="$(printf '%s' "${body}" | node -e 'const d = JSON.parse(require("fs").readFileSync(0, "utf8")); process.stdout.write(String(Boolean(d?.result?.reusable)));')"

  if [ "${is_reusable}" = "true" ]; then
    echo "    Policy '${label}' (${policy_id}) is already reusable."
    return 0
  fi

  echo "    Converting legacy policy '${label}' (${policy_id}) to reusable..."
  curl -fsS -X PUT \
    -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
    "https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/access/apps/${app_id}/policies/${policy_id}/make_reusable" >/dev/null
}

echo "==> 2. Converting legacy app-scoped Access policies to reusable policies..."
make_policy_reusable "${MAIN_APP_ID}" "${ALLOW_OWNER_POLICY_ID}" "Allow ${OWNER_EMAIL}"
make_policy_reusable "${SHARE_APP_ID}" "${BYPASS_SHARE_POLICY_ID}" "Bypass for shared watchlist"

cd "${INFRA_DIR}"

if [ "${SKIP_NPM_CI:-0}" != "1" ]; then
  echo "==> 3. Installing infra npm dependencies..."
  npm ci
else
  echo "==> 3. Skipping npm ci (SKIP_NPM_CI=1)..."
fi

echo "==> 4. Logging into Cloudflare R2 Pulumi backend and selecting stack '${STACK_NAME}'..."
pulumi login "${BACKEND_URL}"
if pulumi stack select "${STACK_NAME}" >/dev/null 2>&1; then
  echo "    Selected existing stack '${STACK_NAME}'."
else
  pulumi stack init "${STACK_NAME}" --secrets-provider=passphrase
  echo "    Initialized new stack '${STACK_NAME}' (commit the updated encryptionsalt in infra/Pulumi.${STACK_NAME}.yaml)."
fi

EXISTING_STATE="$(pulumi stack export)"

import_if_missing() {
  local type="$1"
  local name="$2"
  local id="$3"
  local protect="$4"

  if printf '%s' "${EXISTING_STATE}" | grep -Fq "::${type}::${name}\""; then
    echo "    [skip] ${name} already in state"
    return 0
  fi

  echo "    [import] ${name} (${type} <- ${id})"
  pulumi import "${type}" "${name}" "${id}" \
    --yes \
    --skip-preview \
    --generate-code=false \
    --protect="${protect}"
  EXISTING_STATE="$(pulumi stack export)"
}

echo "==> 5. Importing existing Cloudflare resources into Pulumi state..."
import_if_missing "cloudflare:index/d1Database:D1Database" "curtaincall-db" "${ACCOUNT_ID}/${D1_DATABASE_ID}" "true"
import_if_missing "cloudflare:index/zone:Zone" "curtaincall-zone" "${ZONE_ID}" "true"

for setting in \
  ssl \
  always_use_https \
  min_tls_version \
  automatic_https_rewrites \
  tls_1_3 \
  brotli \
  http3 \
  ipv6 \
  opportunistic_encryption \
  security_level; do
  res_name="curtaincall-zone-setting-${setting//_/-}"
  import_if_missing "cloudflare:index/zoneSetting:ZoneSetting" "${res_name}" "${ZONE_ID}/${setting}" "false"
done

import_if_missing "cloudflare:index/zeroTrustAccessPolicy:ZeroTrustAccessPolicy" "curtaincall-policy-allow-owner" "${ACCOUNT_ID}/${ALLOW_OWNER_POLICY_ID}" "false"
import_if_missing "cloudflare:index/zeroTrustAccessPolicy:ZeroTrustAccessPolicy" "curtaincall-policy-bypass-share" "${ACCOUNT_ID}/${BYPASS_SHARE_POLICY_ID}" "false"
import_if_missing "cloudflare:index/zeroTrustAccessPolicy:ZeroTrustAccessPolicy" "curtaincall-policy-bypass-pwa" "${ACCOUNT_ID}/${BYPASS_PWA_POLICY_ID}" "false"

import_if_missing "cloudflare:index/zeroTrustAccessApplication:ZeroTrustAccessApplication" "curtaincall-access-app" "accounts/${ACCOUNT_ID}/${MAIN_APP_ID}" "true"
import_if_missing "cloudflare:index/zeroTrustAccessApplication:ZeroTrustAccessApplication" "curtaincall-access-public-share" "accounts/${ACCOUNT_ID}/${SHARE_APP_ID}" "false"
import_if_missing "cloudflare:index/zeroTrustAccessApplication:ZeroTrustAccessApplication" "curtaincall-access-pwa-assets" "accounts/${ACCOUNT_ID}/${PWA_APP_ID}" "false"

echo "==> 6. Running pulumi preview to verify parity..."
pulumi preview --diff
