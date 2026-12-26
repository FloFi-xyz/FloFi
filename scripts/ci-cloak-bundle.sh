#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Usage: ci-cloak-bundle.sh production|staging
# BUILD-PRIVACY-012: build one enabled Cloak variant of this revision (FLOFI_CLOAK_REVISION compiled in) beside the production-equivalent
# build, check it with the same artifact gates, run the browser journeys on it, and put the production-equivalent build back untouched, so
# no later stage or browser job ever receives an enabled variant. BUILD-FLOFI-ENGINEERING-EFFICIENCY-002: each variant is certified by its
# own call, because the two builds share nothing (CircleCI runs them in parallel jobs, the other CI systems one after the other).
set -euo pipefail
variant="${1:-}"
case "$variant" in
  production) output=cloak-production ;;
  staging) output=cloak ;;
  *) echo 'Usage: ci-cloak-bundle.sh production|staging' >&2; exit 64 ;;
esac
app=apps/reference-dapp
# The variant's browser journeys run on this build: without the approved headless shell the stage fails before it builds anything.
export BUILD002_BROWSER_CACHE="${BUILD002_BROWSER_CACHE:-${RUNNER_TEMP:?RUNNER_TEMP is required}/gryloo-playwright/chromium_headless_shell-1243}"
test -x "$BUILD002_BROWSER_CACHE/chrome-headless-shell-linux64/chrome-headless-shell" || { echo "Cloak $variant bundle: the approved headless shell is missing" >&2; exit 1; }
revision="${CIRCLE_SHA1:-${GITHUB_SHA:-${FLOFI_CI_REVISION:-$(git rev-parse HEAD)}}}"
# What each part of this stage took, printed for the job's log (the ledger keeps the stage's whole duration).
phase() { echo "Cloak $variant bundle: $1 took $((SECONDS - phase_started))s"; phase_started=$SECONDS; }
phase_started=$SECONDS
# Stage the two public, SDK-pinned artifacts before starting closed browser replay. Where one machine certifies both variants one after the other
# (Cloud Build, the Actions backup), the second takes the first one's files from this run's own directory, checked again byte for byte.
export FLOFI_CLOAK_TEST_CIRCUITS="$(mktemp -d)"
FLOFI_CI_ARCHIVE_CACHE="${RUNNER_TEMP:-$(dirname "$FLOFI_CLOAK_TEST_CIRCUITS")}/flofi-cloak-circuits" python3 scripts/bootstrap-cloak-circuits.py "$FLOFI_CLOAK_TEST_CIRCUITS"
# The workspace packages (`tsc` only) do not depend on the variant, so they are built before any of its variables exists: their build cannot see one.
# On a machine that already built this checkout with the same lockfile, Turbo's local cache answers (content hash of the sources, dependencies and
# environment). turbo.json keeps the environment's own variables in `globalEnv` on purpose: only this script, never a hosted build with a shared
# remote cache, treats the packages of two environments as one. The branch and commit are in the application's key only.
env -u VERCEL_ENV -u VERCEL_GIT_COMMIT_REF -u VERCEL_GIT_COMMIT_SHA -u FLOFI_CLOAK_PRODUCTION -u FLOFI_CLOAK_READ_ORIGIN pnpm exec turbo run build --filter='./packages/*'
phase 'circuits and workspace packages'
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
# Each variant sets its whole environment, so neither inherits the other's flag from the caller.
unset FLOFI_CLOAK_PRODUCTION
if [ "$variant" = production ]; then
  export VERCEL_ENV=production VERCEL_GIT_COMMIT_REF=main VERCEL_GIT_COMMIT_SHA="$revision" FLOFI_CLOAK_PRODUCTION=enabled
else
  export VERCEL_ENV=preview VERCEL_GIT_COMMIT_REF=staging VERCEL_GIT_COMMIT_SHA="$revision"
fi
source scripts/ci-build-sentinels.sh
# Only the application's own build, whole and independent: this variant's `next build` over the packages above.
# --force: this variant's application is always built here, never restored from any cache (--only leaves the packages as built above).
pnpm exec turbo run build --only --force --filter=@defi-workflow-engine/reference-dapp
phase 'application build'
python3 scripts/cloak_bundle_check.py "$variant" "$app"
phase 'artifact gates'
# BUILD-PRIVACY-010 P10: exercise this very build in a browser before the ordinary build output is restored (apps/reference-dapp/
# e2e/cloak.staging.ts: loopback fixtures only, a disposable database, a disposable wallet bound to fixture bytes). The build's
# synthetic secret sentinels are not the server's configuration: the journeys run without them, as every other browser suite does.
export TEST_DATABASE_URL="${TEST_DATABASE_URL:-postgres://flofi@127.0.0.1:5432/postgres}"
for sentinel in ${FLOFI_CLIENT_SCAN_SENTINELS//,/ }; do unset "$sentinel"; done
unset FLOFI_CLIENT_SCAN_SENTINELS
pnpm --filter @defi-workflow-engine/reference-dapp exec playwright test --config playwright.cloak.config.ts --forbid-only --output "test-results/$output"
phase 'browser journeys'
