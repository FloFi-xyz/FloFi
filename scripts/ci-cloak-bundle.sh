#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# BUILD-PRIVACY-012: build the enabled production and staging Preview variants of this revision
# (FLOFI_CLOAK_REVISION compiled in) beside the production-equivalent build, checks it with the same artifact gates, and puts
# the production-equivalent build back untouched, so no later stage or browser job ever receives the staging variant.
set -euo pipefail
app=apps/reference-dapp
# The staging variant's browser journeys run on this build: without the approved headless shell the stage fails before it builds anything.
export BUILD002_BROWSER_CACHE="${BUILD002_BROWSER_CACHE:-${RUNNER_TEMP:?RUNNER_TEMP is required}/gryloo-playwright/chromium_headless_shell-1243}"
test -x "$BUILD002_BROWSER_CACHE/chrome-headless-shell-linux64/chrome-headless-shell" || { echo 'Cloak staging bundle: the approved headless shell is missing' >&2; exit 1; }
revision="${CIRCLE_SHA1:-${GITHUB_SHA:-${FLOFI_CI_REVISION:-$(git rev-parse HEAD)}}}"
# Stage the two public, SDK-pinned artifacts before starting closed browser replay.
export FLOFI_CLOAK_TEST_CIRCUITS="$(mktemp -d)"
(
  cd "$FLOFI_CLOAK_TEST_CIRCUITS"
  mkdir transaction_js
  for path in transaction_js/transaction.wasm transaction_final.zkey; do
    curl -fsS --max-time 120 --retry 2 -o "$path" "https://storage.googleapis.com/cloak-circuits/circuits/0.2.0/$path"
  done
  sha256sum --check <<'DIGESTS'
02ec02e954ae3932827ad9de51afa597ca95569aa97fec8410879c937a58aa2b  transaction_js/transaction.wasm
9da7db8cb1370fc497d36a0365f1f107ab0b0c13ca66fa9f0287e5f96ee68d25  transaction_final.zkey
DIGESTS
)
kept=""
if [ -d "$app/.next" ]; then
  kept="$(mktemp -d)"
  mv "$app/.next" "$kept/next"
fi
restore() {
  rm -rf "$FLOFI_CLOAK_TEST_CIRCUITS"
  rm -rf "$app/.next"
  if [ -n "$kept" ]; then mv "$kept/next" "$app/.next" && rmdir "$kept"; fi
}
trap restore EXIT
# Certify both enabled targets independently, retaining the original disabled build for public shards.
(
export VERCEL_ENV=production VERCEL_GIT_COMMIT_REF=main VERCEL_GIT_COMMIT_SHA="$revision" FLOFI_CLOAK_PRODUCTION=enabled
source scripts/ci-build-sentinels.sh
pnpm build
python3 scripts/cloak_bundle_check.py production "$app"
export TEST_DATABASE_URL="${TEST_DATABASE_URL:-postgres://flofi@127.0.0.1:5432/postgres}"
for sentinel in ${FLOFI_CLIENT_SCAN_SENTINELS//,/ }; do unset "$sentinel"; done
unset FLOFI_CLIENT_SCAN_SENTINELS
pnpm --filter @defi-workflow-engine/reference-dapp exec playwright test --config playwright.cloak.config.ts --forbid-only --output test-results/cloak-production
)
rm -rf "$app/.next"
source scripts/ci-build-sentinels.sh
export VERCEL_ENV=preview VERCEL_GIT_COMMIT_REF=staging VERCEL_GIT_COMMIT_SHA="$revision"
pnpm build
python3 scripts/cloak_bundle_check.py staging "$app"
# BUILD-PRIVACY-010 P10: exercise this very staging build in a browser before the ordinary build output is restored (apps/reference-dapp/
# e2e/cloak.staging.ts: loopback fixtures only, a disposable database, a disposable wallet bound to fixture bytes). The build's
# synthetic secret sentinels are not the server's configuration: the journeys run without them, as every other browser suite does.
export TEST_DATABASE_URL="${TEST_DATABASE_URL:-postgres://flofi@127.0.0.1:5432/postgres}"
(
  for sentinel in ${FLOFI_CLIENT_SCAN_SENTINELS//,/ }; do unset "$sentinel"; done
  unset FLOFI_CLIENT_SCAN_SENTINELS
  pnpm --filter @defi-workflow-engine/reference-dapp exec playwright test --config playwright.cloak.config.ts --forbid-only --output test-results/cloak
)
