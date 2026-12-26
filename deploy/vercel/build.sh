#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# Vercel build step: the verified toolchain from install.sh builds the app and the workspace packages it links.
set -eu
cd "$(dirname "$0")/../.."
PATH="$(cat .flofi-toolchain/bin-path):$PATH"; export PATH
test "$(node --version)" = "v24.21.0"
if [ "${VERCEL_ENV:-}" = production ] && [ "${FLOFI_CLOAK_PRODUCTION:-}" = enabled ] && [ -n "${FLOFI_CLOAK_READ_SECRET:-}" ]; then
  echo "Production Cloak requires same-origin reads" >&2
  exit 1
fi
# BUILD-FLOFI-INFRA-HARDENING-001: Production compiles everything itself. The team's remote cache is shared with Preview builds, which run code nobody has
# reviewed yet, and the key of an unchanged package can be computed by anyone who has the source. A Preview may reuse a package; Production never reads one.
if [ "${VERCEL_ENV:-}" = preview ]; then fresh=''; else fresh='--force'; fi
pnpm exec turbo run build $fresh --filter='@defi-workflow-engine/reference-dapp...'
# BUILD-CLOUD-PARITY-001: a Preview that runs the embedded runtime on its own database may apply the shipped migrations here,
# only when the owner opts in with FLOFI_MIGRATE_ON_BUILD=preview on the Preview environment. The production owner runs migrations
# separately from hosted services. The same advisory-locked, checksum-verified `migrate` command; a failure fails the build.
# BUILD-ADMIN-001: in a Preview it first refuses, changing nothing, a database that a non-Preview deployment writes to
# (PREVIEW_DATABASE_NOT_DEDICATED): a Preview whose DATABASE_URL is Production's by mistake never migrates Production.
if [ "${FLOFI_MIGRATE_ON_BUILD:-}" = "preview" ]; then
  if [ "${VERCEL_ENV:-}" != "preview" ]; then echo "FLOFI_MIGRATE_ON_BUILD=preview applies to Vercel Preview builds only" >&2; exit 1; fi
  node apps/reference-dapp/backend/main.ts migrate
fi
