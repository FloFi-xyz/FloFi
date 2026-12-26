# BUILD-FLOFI-INFRA-HARDENING-001: infrastructure security, cost and performance

Branch `claude/upbeat-hamilton-6mo4dr`, from `origin/main` `4d824ad` (after pull requests 373 and 374). Certification is CircleCI's, on the commit of the
pull request. What needs the owner is in the [activation runbook](../deploy/INFRA-ACTIVATION-001.md). Nothing there was executed.

## 1. Status of the evidence (read this first)

| | State |
| --- | --- |
| In production | **Nothing changed.** No provider setting, variable, credential, migration or database object was touched |
| Provider dashboards, logs, billing and database statistics | **Not readable from this build** (no Vercel, Railway or Neon access). The owner's audit of 2026-12-26 was taken as given and not revalidated |
| Deployment counts and build durations | Measured from GitHub's deployment records and commit statuses (section 3) |
| Savings and production latency | **Not measured and not claimed.** Section 6 says what to read after the release |

Earlier builds had already done most of what the mandate asks for: [PERFORMANCE-001](BUILD-FLOFI-PERFORMANCE-001.md), [PERFORMANCE-CORE-001](BUILD-FLOFI-PERFORMANCE-CORE-001.md),
[VERCEL-STORAGE-001](BUILD-FLOFI-VERCEL-STORAGE-001.md), [API-FAILOVER-CERT-001](BUILD-INFRA-API-FAILOVER-CERT-001-REPORT.md), the
[least-privilege policy](../deploy/DATABASE-LEAST-PRIVILEGE.md) and [FinOps sync](BUILD-FLOFI-FINOPS-AUTOMATED-SYNC-002.md). This build closes the gaps that remained and had evidence.

## 2. Requirement coverage

| | Class | What and why |
| --- | --- | --- |
| P01 Transport | IMPLEMENTED | `packages/cloud-runtime/src/postgres-tls.ts`, applied in `createDatabase`, the only place that opens a connection (web, API, worker, FinOps, migrations and the operator commands). Another machine is reached with `sslmode=verify-full` or not at all |
| P01 `psql` procedures | IMPLEMENTED (documentation) | `psql` reads `sslmode=require` as "encrypted, not verified". The operator procedure now names `verify-full` with the system roots |
| P02 Database roles, grants, row policies | ALREADY COVERED, READY FOR ACTIVATION | Four service logins, a 135-table matrix, row policies on the audit and handoff tables, `stage`, `enforce` and `verify` scripts. Their suite passed on PostgreSQL 18. Whether production has them enforced was not readable |
| P02 Role time limits | READY FOR ACTIVATION | FloFi sets no server-side limit for an abandoned transaction. Runbook step M2 |
| P02 Railway boundary | ALREADY COVERED | Bearer compared in constant time and required when hosted. `/healthz` and `/readyz` answer a boolean. The worker opens no port. The API needs its public domain: Vercel cannot reach Railway's private network |
| P02 Logs | ALREADY COVERED | Redaction by key and by shape. Refusals of the new policy carry a code only |
| P02 Vercel headers and engineering routes | ALREADY COVERED | Read from production with single GETs: HSTS, `nosniff`, a nonce policy. `/__engineering` and `/approve-preview` answer 404, dispatch and health answer 401, `/admin` goes to its sign-in |
| P02 WAF, preview protection, legacy domains, obsolete variables | BLOCKED | Need a Vercel login. Read-only checks: runbook R1 |
| P03 Package cache | IMPLEMENTED | The branch and commit are in the application's cache key only (section 4) |
| P03 Documentation-only previews | IMPLEMENTED | `deploy/vercel/ignore-build.sh` as the project's Ignored Build Step |
| P03 Duplicate deployments of one commit | NOT JUSTIFIED | None in 220 deployments |
| P03 One build at a time per branch | NOT JUSTIFIED | 4 of 170 previews were overtaken by a newer commit while they were building |
| P03 Build machine | BLOCKED | The machine type and CPU minutes per deployment are in the dashboard: runbook R1 |
| P03 Type check inside `next build` | NOT JUSTIFIED without the owner | Largest remaining item (section 7) |
| P04 Pools, polling, health checks, transactions | ALREADY COVERED | One pool per process and configuration, 3 connections on Vercel, idle after 30 s, shared start, shared readiness probe, no transaction across an RPC call |
| P04 Compute size, autosuspend | READY FOR ACTIVATION as a review | Section 5 explains why staging's compute stays awake |
| P05 Repeated stop signal | IMPLEMENTED | A second SIGTERM or SIGINT killed the worker in the middle of its drain. It is one drain now |
| P05 Scheduling, retries, replicas, idempotency | ALREADY COVERED | `SKIP LOCKED` claims, fenced leases, idle backoff to 10 s, wake on due work |
| P05 Replicas and limits | NOT JUSTIFIED | No current measurement was readable, and the last one showed headroom on purpose |
| P06 Hidden tabs | IMPLEMENTED | Four polls kept asking while nobody saw the page |
| P06 Channel dispatch | NOT JUSTIFIED | Its interval is the product's promise for a waiting message, and its retention pass erases a message's stored payload and unsent text after 15 minutes. Doing either less often would weaken one of them |
| P06 In-flight reads, shared caches | ALREADY COVERED | Early reads, one portfolio cycle, shared price observations. No private data was put in a shared cache |
| P07 Queries and indexes | ALREADY COVERED, new indexes NOT JUSTIFIED | Critical-path queries ran in under 0.1 ms in production (PERFORMANCE-001) and the round trips were cut in CORE-001. No newer statistics were readable |
| P08 Visibility | ALREADY COVERED | FinOps reads the Neon, Railway and Vercel billing APIs when enabled, and Admin shows queue, scheduler, database and API health |
| P08 Alerts | READY FOR ACTIVATION | Provider budgets that only notify: runbook M3 to M5 |
| P09 Certification | See the pull request | Section 8 |

## 3. Baseline

**Owner's audit (2026-12-26):** builds were about 89% of FloFi's gross Vercel usage. The amounts per provider cover different periods and scopes and stay with the owner: this repository is public.

**Measured here** (GitHub deployments of 2026-12-18 05:07 to 2026-12-26 05:21 UTC):

| | Preview | Production |
| --- | --- | --- |
| Vercel deployments | 178 | 42 |
| Two deployments of one commit | 0 | 0 |
| Only `docs/`, `.github/` or root Markdown changed | 10 (2 of them staging) | 2 |
| Shared-package inputs identical to an earlier deployment of the same environment | 143 | 21 (not reused, section 4) |
| Build duration, median | 164.5 s (170 with both statuses) | 165.5 s |

The audit counted 91 deployments in seven days. GitHub records 207 for the seven days before this build, 169 of them previews. The two sources were not reconciled.
35 of the 178 previews are merges into `staging`, each with the tree `main` had. Staging stays as it is by mandate.

## 4. Changes

**Verified transport.** `pg` 8 treats `sslmode=require` as `verify-full` and prints a warning in every process, because version 9 will treat it as "encrypted, not verified". That is the whole cause of the
warnings. Reproduced with the pinned driver: the warning appears with `require` and not with `verify-full`. The policy names `verify-full`, so production keeps the verification it has, a driver update cannot remove it, and no
variable has to change. It also closes open doors: a string without `sslmode` connected in plain text, and `uselibpqcompat`, `no-verify` or Node's `NODE_TLS_REJECT_UNAUTHORIZED=0` turned verification off. An explicit
request for a plain or unverified connection is refused (`DATABASE_TLS_REQUIRED`), not upgraded in silence. A test gives the pinned driver 176 awkward strings and accepts three outcomes: verified, on this machine, or refused. Loopback, `localhost` and Unix sockets are unchanged. The pooled or direct host and every other parameter keep their exact text.

> A self-hosted database on another machine without TLS no longer connects. FloFi's own deployments use Neon, which refuses plain connections.

**Package cache.** `VERCEL_GIT_COMMIT_SHA` and `VERCEL_GIT_COMMIT_REF` were in Turbo's global key, so every commit rebuilt the eight shared packages, whose build is `tsc` and reads neither. They are now in the application's key.
`VERCEL_ENV` and the Cloak variables stay global, so an output is never reused across environments or variants by its key.
A key without the commit can be computed before a merge, and Preview builds run unreviewed code with access to the team's cache. So hosted Production builds read no cache (`--force` in `deploy/vercel/build.sh`): they compile everything
themselves, as they did in practice before. Only Previews, `staging` included, reuse packages.

| Simulated deployments | Package key before | after |
| --- | --- | --- |
| Preview, two commits | different | the same |
| Preview, two branches | different | the same |
| Production, two commits | different | the same, and never read |
| Preview and Production | different | different |

Locally the eight packages take 27.6 s to build and under a second from the cache. The gain on Vercel depends on its Remote Cache being on for the team, which was not readable.

**Ignored Build Step.** Skips a Preview when nothing but `docs/`, `.github/` and root Markdown changed since the branch's last successful deployment. Production, `staging`, a first deployment, a repeated commit, an unknown
commit and any Git error build. A test searches every application, package and deployment source for a reader of the excluded paths (string literals and path segments, not computed names), so a new reader fails CI before it can be
skipped. A changed Preview variable needs a redeployment of the branch's last built deployment, not a documentation commit. In the eight measured days this is a small gain: at most 8 of 220 deployments. CircleCI certifies those commits as before.

**Hidden tabs.** The Canvas automation card, the private schedules, an open approval and a pending Bitcoin bridge no longer poll in a hidden tab. All four read at once when the page is seen again.
Where a worker runs (Production and staging) it follows the bridge and the automations by itself. A plain Preview has none: there a hidden tab's bridge waits until the page is seen. A read that gets no answer on the return (a phone wakes up before its network) changes nothing that is shown: not the approval, not the card, and no alert on the schedules. A refusal by the server is still shown.
Browsers already slow timers in hidden tabs, so the reduction in requests is not estimated.

**Worker stop.** `process.once` left the second signal to Node's default action. With the old line the new test fails (killed by `SIGTERM`, three of three runs). With the fix the worker exits 0 after one drain.

## 5. Why staging's Neon compute stays awake

From the code, not from Neon's metrics: a worker asks for due work at least every 10 seconds and sweeps every 60, so any environment with a running worker never reaches Neon's idle timeout. That is needed in production. On staging it is a
choice: the compute can only sleep while `flofi-staging`'s worker is stopped. Staging was not changed. The option is in the runbook (S1).

## 6. What to measure after the release

| | Read | Compare |
| --- | --- | --- |
| Vercel builds | Build CPU minutes per deployment, and `cache hit` for the packages in a build log | Same number of deployments, one week before and after |
| Vercel skips | Commit status "Canceled by Ignored Build Step" | Only on documentation-only previews |
| TLS warnings | Runtime logs, `SECURITY WARNING: The SSL modes` | Zero in new instances |
| Refused strings | Vercel: `platform_state.failed` with `stage` `pool`. Railway: `backend.failed` with `DATABASE_TLS_REQUIRED` or `DATABASE_URL_INVALID` | Zero |
| Worker | `worker.stopping` followed by exit 0 on each deployment | No kill during a drain, once its draining time is confirmed (section 8) |

## 7. Decisions for the owner

1. **Type check inside Vercel's build.** `next build` repeats the whole-project type check: 118 of 234 seconds in CircleCI's build, which skips it because `certification-static` runs the same check. An earlier build decided on purpose that
   hosted builds keep it, and a test holds that. Skipping it on Previews only would be the largest saving left. The cost: a Preview could deploy code that CircleCI then refuses. Production should keep it, because it deploys before `main`'s own certification ends.
2. **Staging's worker** (section 5).
3. **Least-privilege enforcement**, if production still uses broader grants.

## 8. Findings outside this build

- `https://flofi.xyz/%5F_engineering` (the encoded spelling) answers 500 instead of 404. It shows nothing, but it is a public way to produce errors in the logs.
- `deploy/railway/worker.railway.json` gives the worker 90 s to drain. `CLOUD.md` asks for more than its own cap of 120 s and says production uses 130. The file was not changed, because staging may read it: runbook R2.
- An open approval keeps an error that a poll's *answer* reported, also after a later poll succeeds. It was so before this build.
- `/app` took 3.4 s to its first byte in one cold request. One sample is not a measurement. The remaining causes are listed in PERFORMANCE-001 §11.

## 9. Compatibility

- **Open source** (pull request 324): changes only root Markdown, `.github/` and `docs/LICENSE_MAP.md`. No file in common. Its previews are the case the Ignored Build Step skips.
- **TestFlight**: no open pull request or branch with that name exists. Pull request 182 is a Flight board test and has no file in common.
- **Pull request 54** (Tempo): no file in common.

## 10. Review and checks

One round of the seven reviewers the impact report requires, read-only and at most three at a time. Every finding was checked against the code or the pinned driver before it was fixed.

| Reviewer | Result | What it changed |
| --- | --- | --- |
| flofi-security | PASS after one recheck | Production builds read no shared cache. The policy reads a string with the driver's own rules and checks its result. `NODE_TLS_REJECT_UNAUTHORIZED=0` is refused. A refused string is logged on Vercel. The check before the merge |
| flofi-infrastructure-ci | PASS | A stricter search for readers of the documentation, a guard for the cache keys, a signal test without a race |
| flofi-workflow | PASS | The Canvas card reads once on every kind of return |
| flofi-wallet-execution | PASS | Wording about Previews, which have no worker |
| flofi-data-privacy | Documentation changes, made | M2 checks the retention by its result, exact privilege claims, the least-privilege guide says version 50 |
| flofi-automations | PASS | Not taken: a monotonic clock for a 250 ms guard. The product uses the same form elsewhere, and the worst case is one minute |
| flofi-frontend-ux | PASS | A return without network keeps what is shown |

Local checks: lint, both type checks, the CI script suite, and the unit and PostgreSQL 18 suites of the changed modules. The full suites are CircleCI's, on the pull request.
