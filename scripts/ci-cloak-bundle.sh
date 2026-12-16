#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# BUILD-PRIVACY-007: the 'Cloak staging bundle' certification stage. Builds the exact staging Preview variant of this revision
# (FLOFI_CLOAK_REVISION compiled in) beside the production-equivalent build, checks it with the same artifact gates, and puts
# the production-equivalent build back untouched, so no later stage or browser job ever receives the staging variant.
set -euo pipefail
app=apps/reference-dapp
revision="${CIRCLE_SHA1:-${GITHUB_SHA:-${FLOFI_CI_REVISION:-$(git rev-parse HEAD)}}}"
kept=""
if [ -d "$app/.next" ]; then
  kept="$(mktemp -d)"
  mv "$app/.next" "$kept/next"
fi
restore() {
  rm -rf "$app/.next"
  if [ -n "$kept" ]; then mv "$kept/next" "$app/.next" && rmdir "$kept"; fi
}
trap restore EXIT
source scripts/ci-build-sentinels.sh
export VERCEL_ENV=preview VERCEL_GIT_COMMIT_REF=staging VERCEL_GIT_COMMIT_SHA="$revision"
pnpm build
python3 scripts/cloak_bundle_check.py staging "$app"
