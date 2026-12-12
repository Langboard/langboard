#!/usr/bin/env bash
set -euo pipefail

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
