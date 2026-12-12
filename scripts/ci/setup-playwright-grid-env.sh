#!/usr/bin/env bash
set -euo pipefail

# Mint an OIDC client-credentials token and export remote PlaywrightGrid
# endpoints to $GITHUB_ENV so CI jobs run Playwright without local Chromium.

PG_WS_PATH="${PG_WS_PATH:-/playwright}"
PG_EXPOSE_NETWORK="${PG_EXPOSE_NETWORK:-<loopback>}"
PG_HTTP_BASE_URL="${PG_HTTP_BASE_URL:-}"

for var_name in PG_CLIENT_ID PG_CLIENT_SECRET PG_TOKEN_URL PG_WS_BASE_URL; do
  if [ -z "${!var_name:-}" ]; then
    echo "::error::Missing required PlaywrightGrid configuration (${var_name}). Configure repository variables PLAYWRIGHTGRID_CLIENT_ID, PLAYWRIGHTGRID_TOKEN_URL, PLAYWRIGHTGRID_WS_BASE_URL and secret PLAYWRIGHTGRID_CLIENT_SECRET."
    exit 1
  fi
done

response=$(curl -fsSL -X POST "$PG_TOKEN_URL" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  --data-urlencode "grant_type=client_credentials" \
  --data-urlencode "client_id=${PG_CLIENT_ID}" \
  --data-urlencode "client_secret=${PG_CLIENT_SECRET}")

if command -v node >/dev/null 2>&1; then
  token=$(printf '%s' "$response" | node -e 'const fs = require("node:fs"); const data = JSON.parse(fs.readFileSync(0, "utf8")); if (!data.access_token) process.exit(1); process.stdout.write(String(data.access_token));')
else
  token=$(printf '%s' "$response" | python3 -c 'import json,sys; d=json.load(sys.stdin); t=d.get("access_token",""); assert t, "missing access_token"; print(t, end="")')
fi
echo "::add-mask::$token"

ws_base="${PG_WS_BASE_URL%/}"
ws_path="/${PG_WS_PATH#/}"
ws_endpoint="${ws_base}${ws_path}"
connect_headers="{\"Authorization\":\"Bearer ${token}\"}"

{
  echo "PLAYWRIGHT_GRID_TOKEN=${token}"
  echo "PLAYWRIGHT_GRID_WS_URL=${ws_endpoint}"
  echo "PW_TEST_CONNECT_WS_ENDPOINT=${ws_endpoint}"
  echo "PW_TEST_CONNECT_HEADERS=${connect_headers}"
  echo "PW_TEST_CONNECT_EXPOSE_NETWORK=${PG_EXPOSE_NETWORK}"
  echo "PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1"
  if [ -n "$PG_HTTP_BASE_URL" ]; then
    echo "PLAYWRIGHT_GRID_HTTP_URL=${PG_HTTP_BASE_URL%/}"
  fi
} >> "$GITHUB_ENV"

echo "Exported PlaywrightGrid CI endpoints (${ws_base}${ws_path})."

# Ensure the lightweight Playwright JS client is present when the project
# lockfile does not bundle it (never downloads browser binaries).
if [ -n "${PG_UI_DIR:-}" ] && [ ! -x "${PG_UI_DIR}/node_modules/.bin/playwright" ]; then
  pw_version="${PG_PLAYWRIGHT_VERSION:-1.65.2}"
  pw_dir="/tmp/playwright-grid-client-${pw_version}"
  echo "Installing Playwright JS client @playwright/test@${pw_version} (PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1)..."
  mkdir -p "${pw_dir}"
  PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm --prefix "${pw_dir}" install --no-save --no-audit --no-fund "@playwright/test@${pw_version}"
  mkdir -p "${PG_UI_DIR}/node_modules/.bin"
  for pkg in @playwright playwright playwright-core; do
    if [ -e "${pw_dir}/node_modules/${pkg}" ] && [ ! -e "${PG_UI_DIR}/node_modules/${pkg}" ]; then
      ln -s "${pw_dir}/node_modules/${pkg}" "${PG_UI_DIR}/node_modules/${pkg}"
    fi
  done
  ln -sf "${pw_dir}/node_modules/.bin/playwright" "${PG_UI_DIR}/node_modules/.bin/playwright"
fi
