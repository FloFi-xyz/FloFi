#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# Vercel Ignored Build Step (BUILD-FLOFI-INFRA-HARDENING-001, P03). Exit 0 skips the build; exit 1 builds.
#
# Skips one case only: a Preview whose every change since the branch's last successful deployment is outside what a build or a function
# can read: docs/, .github/ and the Markdown files at the repository root. scripts/test_ci_vercel_ignore_build.py searches every
# application, package and deployment source for a reader of them. Everything else builds, and so does every doubt:
#   any environment but Preview, and the staging branch
#   a branch's first deployment, a redeployment of the same commit, a previous commit that is not in Vercel's shallow clone, a Git error
# A changed Preview variable is not a change of the branch: redeploy the branch's last built deployment to apply it.
# Certification does not depend on this: CircleCI runs governance and every suite on each commit, built here or not.
set -u
build() { echo "Vercel build: $1"; exit 1; }
[ "${VERCEL_ENV:-}" = preview ] || build 'not a Preview'
[ "${VERCEL_GIT_COMMIT_REF:-}" != staging ] && [ -n "${VERCEL_GIT_COMMIT_REF:-}" ] || build 'staging or an unnamed branch'
previous="${VERCEL_GIT_PREVIOUS_SHA:-}"
[ -n "$previous" ] || build 'no earlier successful deployment of this branch'
from="$(git rev-parse --verify --quiet "$previous^{commit}")" || build 'the deployed commit is not in this clone'
head="$(git rev-parse --verify --quiet 'HEAD^{commit}')" || build 'no commit'
[ "$from" != "$head" ] || build 'the same commit again'
# --no-renames: a source file moved into docs/ is also a source file removed.
git diff --quiet --no-renames "$from" "$head" -- ':(top)' ':(top,exclude)docs' ':(top,exclude).github' ':(top,exclude,glob)*.md' || build 'a change the build can read'
echo "Vercel build skipped: only documentation changed since $from"
exit 0
