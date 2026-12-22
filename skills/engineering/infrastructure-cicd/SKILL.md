---
name: infrastructure-cicd
description: Review FloFi runtime compatibility, release provenance and CircleCI certification.
---

# Infrastructure and CI/CD

Choose only the boundary that changed.

- **Browser** — Start at [V2 /app](../../../docs/engineering/README.md#application-map).
  Reuse its components, tokens, PT/EN and mobile layouts. Write specs with the
  shell-following helpers in `apps/reference-dapp/e2e/build-entry-navigation.ts`.
  `node scripts/guarded-release-browser.mjs list` names the `rollback` profiles.
  Move one to V2 by rewriting its shell-specific assertions, never by copying it.
  `/approve`, `/admin` and `/__engineering` profiles are not V2 evidence. Keep
  rollback snapshots separate. Tag a test `@rollback` only when it asserts
  something V2 does not have. Test network scope and shell choice independently.
  Use loopback fixtures only.
- **Certification** — Follow the [ledger and lifecycle](../../../docs/engineering/CI.md).
  Verify every required stage and profile on the same SHA, including both
  Cloak variants. Check build manifest and archive provenance. Keep caches
  branch-specific and digest-checked. Use green medium-runner reports with
  `scripts/ci_timings.py update`. Compare placements with identical inputs,
  counting critical and composition work. Preserve Cloud Build failure collection.
- **Runtime** — Trace [Vercel](../../../apps/reference-dapp/vercel.json) to
  the embedded or remote [API](../../../deploy/railway/api.railway.json) and
  [worker](../../../deploy/railway/worker.railway.json). Check Preview separately.
  Fail closed on missing prerequisites. Test [native Node imports](../../../apps/reference-dapp/backend/plain-node-closure.test.ts).
  Withdraw readiness before drain. Stop taking work, finish accepted handlers
  or release durable leases, then close resources.
- **Incident** — Use the [cloud runbook](../../../docs/deploy/CLOUD.md) and
  [database compatibility](../neon-postgresql/SKILL.md) as needed. Match SHA,
  artifact digest, dependencies, lockfile, service, environment and schema.
  Check health and redacted logs before and after. Rolling back application
  code cannot undo schema or external effects. Hosted changes stay with the owner.
