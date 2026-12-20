# FloFi engineering (Codex and Claude)

Follow current owner instructions. Read the [scope guard](docs/SCOPE_GUARD.md)
and applicable nested instructions once. Use a named branch and PR. CircleCI
certifies a revision. Only the owner decides to merge. Never merge, enable
auto-merge, deploy, change hosted settings or credentials, or operate funds.

## Product

Develop and test V2 at /app (Chat → Build on the canvas → Add step).
Use apps/reference-dapp/src/appv2 components, tokens.css, CSS modules, icons,
themes and PT/EN catalogs. Check mobile and desktop. Historical screenshots
and the legacy rollback shell are never design references. Keep Canvas optional.
Vercel Web uses the embedded or Railway API runtime. API and worker share
PostgreSQL state. See the [engineering map](docs/engineering/README.md).

Preserve public mainnet scope, registry capabilities, workflow continuity,
privacy, tenant and wallet isolation, fee gates and explicit wallet authorization.
AI can propose only. No signing delegation, custody, transaction agents or
real submissions. Fail closed and preserve reconciliation and recovery.
Never request, print or commit secrets. Disposable keys belong in 0600 files
under /tmp. Never invent action or network support. A skipped test is not a
pass. Browser and fork tests use closed replay and loopback only.

## Build and review

- Inspect status, base and diff. Before editing run `python3 scripts/agent_guard.py check`,
  `python3 scripts/agent_guard.py impact --base origin/main` and
  `python3 scripts/agent_evolution.py --base origin/main`. Use changed paths
  and relevant skills only. Avoid repeated scans, long logs and recursive reviews.
- Map new maintained sources in docs/engineering/coverage.json with owner,
  dependencies and suites or explicit gaps. After Codex role edits review
  `python3 scripts/agent_guard.py claude-agents` then apply with --overwrite.
- Delegate independent reviews to affected specialists per impact, three
  concurrent at most, no grandchildren. Minor docs alone may stay local.
  Include flofi-workflow and affected actions for shared financial core,
  flofi-security for authorization or identity, and affected channel, MCP
  and developer boundaries. Reviews are read-only by default. Assign disjoint
  edits explicitly. Main owns shared files, resolves findings and integrates.
- Run focused tests, normal gates and applicable PostgreSQL, fork and browser
  checks. Preserve dependency, license and security gates. Never delete, skip
  or weaken a test or gate to pass. Scan staged blobs before publishing.
  Report `python3 scripts/agent_guard.py review --base origin/main`, failures,
  gaps and skipped checks. AI advice and local tests cannot certify.
- Follow the [CI lifecycle](docs/engineering/CI.md#pipeline-lifecycle).
  Consolidate all failing jobs before pushing. No duplicate pipelines.
  Only one failed-jobs rerun on the same SHA for proven transients.
  Reuse successful evidence and stop when the requested scope is certified.
