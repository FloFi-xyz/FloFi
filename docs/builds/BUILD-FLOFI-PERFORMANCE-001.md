# BUILD-FLOFI-PERFORMANCE-001: production performance and cold-start optimization

Status: implementation and local evidence complete; production effect **pending deployment** (no deployment was made).
Scope lock respected: no product, UX, financial, API-contract, schema, dependency or infrastructure-configuration change.

## 1. Result in one paragraph

The dominant, measurable cold-start cost of every Vercel function was not the database, the proxy or the Vercel platform: it was **eager
Ajv schema compilation at module load**. Five modules compiled every strict validator they own (10 artifact schemas, 4 digest schemas, the
semantic-workflow schema, the action-registry schema and every strategy branch) when they were imported, and almost every server function
imports them (through `@defi-workflow-engine/cloud-runtime` → `reference-executor` → `reference-compiler`, the account session path, the
strategy facade and the root layout). Validators now compile on their first use and are kept. In an interleaved A/B on one machine, the
first `/app` request of a fresh production server went from **2411 ms to 1217 ms (P50, n=10, -50%)**, the landing page from 1124 to 704 ms,
and the session check `/api/account/presence` from 1094 to 661 ms. Warm requests are unchanged. A second change loads the Privy server SDK
only when a Privy call is made, removing 391 KB of server JavaScript from every route that only reads an account session.

## 2. Method and honesty notes

- **Production evidence** (read-only): Vercel observability (`/v2/observability/query`), Vercel runtime errors, Neon project/endpoint
  metadata and read-only `EXPLAIN ANALYZE` / catalog statistics, Railway HTTP and resource metrics. No production setting, variable,
  database object or deployment was changed. No secret value was read or printed (environment variables were listed by name only).
- **Production database reads** (Neon SQL tool, the project's owner role, authorized by this build's database audit workstream): one
  `EXPLAIN (ANALYZE, BUFFERS)` of the account-session check (a single `SELECT`) with synthetic, non-existent ids (all-zero session and
  account), `pg_stat_user_tables` row-count estimates and scan counters for 12 tables, and `pg_stat_activity` grouped by application
  name, backend type, state and age (no query text, user name or address). No row content was read or kept. `pg_stat_statements` is not
  installed and was not installed.
- **Local evidence**: `next build` of this branch and of `origin/main` (separate worktree), served with `next start` (Node 24.21.0) against a
  disposable loopback PostgreSQL 16, through a TCP proxy adding 6 ms per direction (≈12 ms RTT, the iad1 → us-east-2 order of magnitude).
  The local database has no TLS (production uses TLS with full verification, adding round trips per new connection).
- **Cold sample** = the first request served by a freshly started server process (no route chunk loaded, no pool). This corresponds to
  Vercel's "prewarmed" case (instance up, application not loaded) more than to a full VM cold start.
- Base and candidate were alternated sample by sample (10 rounds × 5 scenarios × 2 sides) to cancel machine drift. One earlier, non-interleaved
  run had a single 8.2 s outlier that coincided with a container restart (cold disk cache); it is excluded from the final table and
  disclosed here. The rerun under the same conditions had max 1481 ms.
- Localhost numbers are **not** production numbers. Production verification after a deployment is listed in §13.

## 3. Production baseline (Vercel, project `flofi`, iad1)

Request-level percentiles from the observability API (not averages of hourly P95s).

| Window | Metric | hot | prewarmed | cold |
|---|---|---:|---:|---:|
| 2026-11-21 → 28, all functions | duration P95 | 1026 ms | 4026 ms | 3786 ms |
| 2026-11-23 → 28, `GET /app` | TTFB P50 | 21 ms | 2119 ms | 2844 ms |
| 2026-11-23 → 28, `GET /app` | TTFB P95 | 1968 ms | 4918 ms | 5569 ms |
| 2026-11-23 → 28, `GET /` | TTFB P50 | n/a | 1293 ms | 2060 ms |
| 2026-11-23 → 28, `GET /_not-found` | TTFB P50 | n/a | 1219 ms | 2005 ms |
| 2026-11-23 → 28, `GET /api/account/presence` | TTFB P50 | n/a | 1494 ms | 2082 ms |

- `GET /app` that week: 396 hot, 18 prewarmed, 50 cold invocations (14.6% of document loads paid an initialization). `/app` invocations are
  94% `POST` (Server Actions: 8473 of 8998), so route-level `/app` latency mixes document renders and actions.
- Hypothesis, not verified: part of the hot `GET /app` P95 (1968 ms) comes from instances that are hot for another route of the same
  function bundle but load `/app`'s chunks for the first time (Next.js loads route modules lazily).
- Prewarmed is as slow as cold: the cost is **in-process application initialization**, not VM boot.
- Even trivial routes (`/_not-found`, presence) pay 1.2–1.5 s when prewarmed: the cost is shared by every function.
- Proxy (`src/proxy.ts`, nonce CSP): middleware duration P50 7 ms, P95 47 ms. Not a bottleneck; unchanged.

## 4. Root cause analysis

### 4.1 CPU profile of a cold `/app` (origin/main build, `--cpu-prof`)

Of 2.68 s of profiled CPU for the first request, **988 ms was inside Ajv's compiler** (`ajv/lib/core.ts` → `compile/*`), called from
module bodies. Nearest non-Ajv caller frames (approximate: Turbopack scope-hoists module bodies, so a frame can name a neighbouring module):

| Caller frame | Profiled ms |
|---|---:|
| `apps/reference-dapp/src/engine/strategy-spec.ts:312` (`compileSchema` for the union, input union and branches) | 249 |
| `packages/reference-compiler/dist/profile.js` (module body reaching `workflow-contracts` validators) | 222 |
| `packages/workflow-contracts/dist/raw-json.js` (module body reaching `schemas.ts`) | 215 |
| `packages/reference-linter/dist/context.js` (module body reaching `validation.ts` / `artifact-digest.ts`) | 107 |
| `apps/reference-dapp/src/wallet/evm-networks.ts` (module body in the same import chain) | 104 |
| `packages/reference-linter/dist/uniswap-liquidity.js`, `action-registry/dist/uniswap-liquidity-profiles.js`, schema traversal | ≈90 |

The compile calls themselves are the five module-level sites listed in §6. After the change, the same profile of a signed-in cold `/app`
shows ≈30 ms of residual Ajv work from another compile site in the SSR graph (not one of the five; left as is), down from 988 ms.

The remaining time was V8 compilation of the loaded chunks, Turbopack module instantiation, the Next.js runtime and React's first render.
Profiling inflates compilation; measured without a profiler, `require()` of all 92 `/app` server chunks takes ≈105 ms, so after this build the
remaining cold cost is diffuse module instantiation plus the Next.js floor (§11).

### 4.2 Why every function paid it

`@defi-workflow-engine/cloud-runtime` re-exports `reference-executor`, which re-exports `reference-compiler`, which imports
`workflow-contracts`. `platformStateHost()`, the account session (`account-session.ts` → `wallet-session.ts` → `reference-compiler`,
`reference-reconciler`) and the root layout's locale/strategy imports all reach these barrels. Source-map attribution of the presence route
(a single session read) showed 1.79 MB of server JavaScript, including the whole workflow compiler with Ajv and TypeBox (828 KB) and the
Privy server SDK with svix, HPKE and jose (406 KB).

### 4.3 What it was not

- **Database execution**: on production Neon the critical-path queries execute in < 0.1 ms (`EXPLAIN ANALYZE` of the session check: 0.037 ms;
  45 account sessions, 222 execution runs, 14 grants). Indexes are not a factor at this size. Latency is round trips and connection setup.
- **Proxy / CSP nonce**: P50 7 ms.
- **Neon suspension**: the production read-write compute is active with `suspend_timeout_seconds: 0`.

## 5. Critical path, before and after

```mermaid
flowchart LR
  subgraph Before["origin/main: first request in a process"]
    A1[Next.js runtime + route chunks] --> A2[module bodies run:<br/>compile ~40 Ajv validators]
    A2 --> A3[Privy server SDK loads<br/>with every account read]
    A3 --> A4[platform state: connect,<br/>schema ledger, tenant]
    A4 --> A5[flight gate, session,<br/>account bootstrap]
    A5 --> A6[SSR ProductWorkspace]
  end
  subgraph After["this build"]
    B1[Next.js runtime + route chunks] --> B4[platform state: connect,<br/>schema ledger, tenant]
    B4 --> B5[flight gate, session,<br/>account bootstrap]
    B5 --> B6[SSR ProductWorkspace]
    B7[validator compiles at first validation;<br/>Privy SDK loads at first Privy call] -.on demand.-> B5
  end
```

The order and the semantics of the security checks are unchanged: the Flight gate still decides before any workspace data is read, schema
compatibility and tenant checks still run before platform state is served, and the session is still verified against PostgreSQL.

## 6. Changes

| File | Change | Why it is safe |
|---|---|---|
| `packages/workflow-contracts/src/schemas.ts` | Artifact validators compile per kind on first `validateArtifact`, memoized | Same Ajv instance, options and schema object. Only a string names a kind: `toString`, `__proto__`, `['execution-plan']`, `null` and numbers have no validator, as with the base `Map`. |
| `packages/reference-linter/src/artifact-digest.ts` | Digest validators compile per kind on first use | `isDigestKind` still runs first; same instance/options/schemas. |
| `packages/reference-linter/src/validation.ts` | Semantic-workflow validator compiles on first use | Same options and schema. |
| `packages/action-registry/src/index.ts` | Registry structure validator compiles on first use | Same options and schema. |
| `apps/reference-dapp/src/engine/strategy-spec.ts` | `compileSchema` compiles on the first `check`/`issues` | Same Ajv instance; every caller (union, branches, Batch Payment members, bindings, Developer API and console validators) inherits it. |
| `apps/reference-dapp/src/accounts/privy-server.ts` | `@privy-io/node` is imported on the first Privy call; the client is still one per configuration | Every Privy call was already async. A load or construction failure is `PRIVY_SDK_UNAVAILABLE`: `verify` answers `PRIVY_UNAVAILABLE` (an outage, never a verdict on the token), `user`/`retirement`/`freeze`/`remove` answer `PRIVY_UNAVAILABLE` (never "already gone"), and the next call tries again (a failed construction recovers; a module that failed to evaluate may stay failed until the process restarts). Session reads never needed the SDK. |
| `apps/reference-dapp/src/server/platform-state-host.ts` | One structured log line per opened pool: `platform_state.ready` (`import_ms`, `connect_and_schema_ms`, `tenant_ms`, `total_ms`) or `platform_state.failed` (`stage`) | Durations and the pool purpose only: no URL, tenant, account or request content (the shared logger may add the trace id of the request that opened the pool). Once per open attempt, not per request: a failed open is evicted, so during an outage each later attempt logs one `failed` line. A line that cannot be written never fails, closes or delays the pool. |

**Fail-closed behaviour.** A schema Ajv refuses used to throw at import, so the function could not load for its whole life. It now throws at the
first validation that needs it, and the compile error is kept and rethrown by every later validation (Ajv caches a schema before checking it
against the meta-schema, so a second compile on the same instance could otherwise produce a validator: verified with `minLength: -1`).
`validation.ts` and `action-registry` build a fresh Ajv on each attempt and refuse again by construction. CI keeps proving that every schema
compiles: each package's suite compiles every validator, in key order and in reverse order.

**Cost moved to first use** (fresh process, `validateArtifact(kind, {})`, ms for the first call / a later call): semantic-workflow 93 / 0.03
(includes Ajv's own first-compile warm-up), quote-state-artifact 41 / 0.03, authorization-policy 40 / 0.04, evidence-bundle 27 / 0.05,
simulation-bundle 24 / 0.02, strategy-manifest 17 / 0.03, enforcement-matrix 12 / 0.02, execution-plan 11 / 0.02, execution-journal 11 / 0.02,
artifact-set 2 / 0.05. Before this build every cold start paid all of them at import; now a process pays only the kinds it validates, once.
No freshness window found by the reviewers (quote expiry, Solana blockhash, EVM prepared TTL, Privy token expiry) is close to these values.

Tests added or extended:
- `apps/reference-dapp/src/engine/import-cost.test.ts`: importing the contracts, registry, linter and strategy facade compiles nothing; first
  use compiles once. Verified to fail when an eager compile is reintroduced in the app module and in the built `workflow-contracts` package.
- `apps/reference-dapp/src/engine/strategy-spec-validators.test.ts`: every branch, both Batch Payment members, the input union and the binding
  validator compile strictly; a strict-mode or meta-schema refusal fails closed at every check.
- `packages/workflow-contracts/test/contracts.test.ts`, `packages/reference-linter/test/artifact-digest.test.ts`: every kind compiles and
  refuses a non-artifact, in either order; non-kinds and non-string kinds stay refused; a refused compile is kept (compiled once, refused
  every time).
- `apps/reference-dapp/src/accounts/privy-sdk-load.test.ts`: SDK load and constructor failures are outages on every Privy call, then recover;
  one client per configuration shared by concurrent first calls.
- `apps/reference-dapp/src/platform/state-host.pg.test.ts`: one timing line per pool and none for reuse, failure stage logged, no URL,
  host:port or tenant in the line, and an unwritable log leaves the pool served.

The new and the previously unmapped changed suites are registered in `docs/engineering/coverage.json`.

**Trade-off recorded from the flofi-wallet-execution review.** If a refused schema ever reached a long-lived worker, the failure would now
surface per validation (inside existing error handling, which maps it to a refusal and, in the workflow runner, to a halted step) instead of
as a process that cannot start. Every such path refuses and none signs anything new; the evidence-bundle kind, however, is first validated
after a confirmed submission (`reference-reconciler/src/evidence.ts`), so a refused evidence schema would leave that run in reconciliation
without evidence until the schema is fixed. This needs a schema that CI's compile-every-kind suites would reject,
so it is not reachable through the normal release path; warming the validators at worker start-up would restore start-up failure there and is
left as a follow-up rather than added to the backend entry points in this build.

## 7. Before/after benchmarks (local, interleaved A/B, n=10 cold and 30 warm per cell)

TTFB in ms. Base = `origin/main` (`ae2c789`), candidate = this branch.

| Scenario | Base cold P50 | Cand cold P50 | Base cold P95 | Cand cold P95 | Base warm P50/P95 | Cand warm P50/P95 |
|---|---:|---:|---:|---:|---:|---:|
| `/app` anonymous | 2411 | **1217** (-50%) | 2491 | 1438 | 32 / 39 | 30 / 40 |
| `/app` signed in | 2339 | **1223** (-48%) | 2476 | 1398 | 45 / 57 | 45 / 53 |
| `/app` signed in, Flight `beta` (refusal path) | 1630 | **1057** (-35%) | 2175 | 1182 | 78 / 88 | 78 / 86 |
| `/` landing | 1124 | **704** (-37%) | 1329 | 814 | 16 / 24 | 16 / 26 |
| `/api/account/presence` signed in | 1094 | **661** (-40%) | 1314 | 829 | 21 / 28 | 21 / 25 |

P99 equals the maximum at n=10 and is not reported separately. All responses were 200.

Floor of the Next.js runtime on this machine (trivial routes, candidate build): 622 ms (`/api/automations/health`) and 678 ms (404 page).

Server JavaScript loaded by the route entry:

| Route | Base | Candidate |
|---|---:|---:|
| `/app` (92 → 91 chunks) | 5,147,999 B | 4,756,526 B |
| `/api/account/presence` (24 chunks) | 1,787,868 B | 1,396,406 B |

**Browser** (Playwright Chromium, 1440×900, CPU throttled 4×, fresh context per sample, server warm, all non-loopback hosts aborted, n=7):

| Metric (P50) | Base | Candidate |
|---|---:|---:|
| LCP / FCP | 372 ms | 372 ms |
| Workspace usable (`.app-shell` no longer `inert`) | 4089 ms | 4132 ms |
| Main-thread script time | 3503 ms | 3734 ms |
| Long tasks total | 3298 ms | 3507 ms |
| JavaScript transferred | 2083 KB in 35 scripts | 2083 KB in 35 scripts |

No client-side change was made and none is visible: the differences are within run-to-run variation. INP was not measured (no
interaction script); hydration duration is reflected by the "usable" and script-time rows.

## 8. PostgreSQL and connection analysis

- Production Neon project (aws-us-east-2, PostgreSQL 18). Read-write compute active, autoscaling 0.25–8 CU,
  suspension disabled. Pooler endpoint available (`-pooler` host, transaction mode).
- `pg_stat_activity` at the time of the audit: Railway worker sessions (`flofi-worker` ×3, ≈41 min old) and `flofi-finops-sync` connect with
  their application name (direct endpoint); `pgbouncer` server sessions exist; no `flofi-platform-state` session was visible, consistent with
  the Vercel functions using the pooled endpoint (PgBouncer does not forward the application name). Which endpoint each service's
  `DATABASE_URL` names was **not** read (secret value); confirming it requires the owner to check the host suffix.
- `pg_stat_statements` is not installed on the production database; it was not installed (that writes to production).
- Platform-state initialization per process: connection (TCP, TLS verify-full, SCRAM) + schema-ledger read + tenant read, sequential. The
  startup promise is shared by concurrent requests and evicted on failure (covered by `state-host.pg.test.ts`). The new
  `platform_state.ready` line measures this in production for the first time.
- Pool: `max` 3 per serverless process (`DATABASE_POOL_MAX` default), `idleTimeoutMillis` 30 s. Under Fluid Compute an instance idle for
  more than 30 s reconnects on its next request. Not changed: the effect on hot P95 is unmeasured; the new log line and a request-level timing
  would be needed first.
- `GET /app` for a signed-in account under the Flight gate performs about 9 sequential round trips (session verify twice, gate transaction,
  Studio certification check and catalog). At ≈12 ms RTT this is ≈110 ms of the hot path; it is the next database lever (§11).

## 9. Infrastructure and FinOps

- Vercel Pro, usage $1.61 of the $20 credit, 89.4% of it build CPU (owner data). 18 of the last 20 deployments are Preview builds of one
  feature branch, one per pushed commit, including documentation-only commits (for example `docs(build): completion record …`).
- `apps/reference-dapp/vercel.json` has no `ignoreCommand`; every push builds. **Recommendation (not applied, needs owner approval):** an
  Ignored Build Step that skips Preview builds when a commit changes only `docs/**` and `*.md`. Expected effect: one fewer Preview build per
  documentation-only push. Cost: none. Rollback: remove the key. Previews for code changes are unaffected.
- Railway API: CPU average < 0.1% of its 8 vCPU limit, memory average 0.38 GB of 8 GB, no 5xx in 7 days (11,197 requests). It is
  over-provisioned for current load; any right-sizing is an owner decision outside this build.
- This build adds no paid service, replica, machine size, cache product or keep-alive traffic. The new log line adds one line per opened
  pool, plus one per failed attempt during an outage (on the order of the number of cold starts: the `pg` TLS warning that fires once per process appeared 145 times in the queried window).

## 10. Security review

- Authorization, session, Flight, CSP and wallet-origin code paths are unchanged. The order of checks in `ProductLayout` is unchanged.
- Validation stays fail-closed on every call: a refused compile is kept and rethrown; no caller treats a thrown validation as acceptance
  (61 non-test caller files scanned for a nearby `catch` returning `true`, `[]` or `ok: true`: none).
- Privy: identity still comes only from SDK-verified claims and Privy's user record. An SDK that cannot load or construct is an outage on
  every call (`PRIVY_UNAVAILABLE`), never a verified token, an absent user or a completed freeze/delete.
- Logging: durations, a closed `stage` value and a literal pool name (`flofi-platform-state`, `flofi-admin-web`); JSON-serialized by the
  existing redacting logger; no URL, tenant, account or request content (only a trace id the logger may add); the exact field set is
  asserted by `state-host.pg.test.ts`.
- No secret was read: environment variables were listed by name only; no connection string was printed.

## 11. Remaining bottlenecks (measured, not changed here)

1. **Client JavaScript for `/app`**: 2083 KB compressed in 35 scripts; the largest chunk (547 KB gzip, 1.9 MB raw) combines React Flow, Privy,
   Solana and Turnkey code; at 4× CPU throttle the workspace becomes usable after ≈4.1 s with ≈3.5 s of script. Reducing it needs route- or
   feature-level code splitting of components that are not visible at first paint, validated against the visual baselines. A separate build.
2. **Next.js floor**: ≈620–680 ms locally for trivial routes; ≈1.2 s prewarmed in production. Mostly framework and runtime initialization.
3. **`/app` server graph**: after this build, ≈550 ms above the floor locally; diffuse module instantiation (copilot server modules reached
   through `copilotConfiguredMode`, Server Action modules, Privy's React SDK during SSR).
4. **Duplicate session verification in `ProductLayout`**: `requireFlightProductAccess` and `currentAccountBootstrap` each build the account
   host and verify the session (≈1 RTT). A request-scoped memo is possible but touches the authorization path; left for a reviewed change.
5. **Dashboard history N+1**: `/api/dashboard/history` reads the run list from the Railway API (P50 22 ms there) and then each attempt-dependent
   run in sequential batches of 5; Vercel hot P50 508 ms. Batching attempts into the list response changes an internal API contract.
6. **Anonymous `/app` (Flight `open`)** opens platform state only to read public Studio metadata; decoupling it changes when integrations
   appear in the interface.
7. **Follow-ups from the reviews** (not part of this build): warm the validators at long-lived worker start-up (restores start-up failure
   there); one closed-field warning per process when the Privy SDK cannot load (today it surfaces as `PRIVY_UNAVAILABLE` only); classify a
   tool schema that fails to compile inside the MCP SDK's input validation in the `mcp.request` log; an explicit trace assertion in
   `function_traces.py` that functions reaching `privy-server.ts` ship the SDK chunk.

## 12. Separate findings (out of scope, for a future build)

- `/app` returned HTTP 500 for 250 invocations between 2026-11-16 and 11-28. Vercel's runtime errors for the last 7 days group the `/app`
  errors as `BETA_WALLET_NOT_LINKED` (163, concentrated on a single account) and `BETA_SIGN_IN_REQUIRED` (1), thrown from Server Actions: a Flight refusal that
  surfaces as HTTP 500. Not a performance issue.
- `pg` warns that `sslmode=require` is treated as `verify-full` and will change meaning in `pg` 9; naming `sslmode=verify-full` explicitly in
  the owner's connection strings keeps today's behaviour.

## 13. Rollback and post-deployment verification

**Rollback**: revert the merge commit. Nothing persistent depends on this build (no schema, data, cache key, configuration or contract).

**Verification after a deployment** (owner, read-only), comparing a full week before and after:

```bash
cat > /tmp/flofi-ttfb.json <<'EOF'
{"metric":"vercel.function_invocation.ttfb_ms","aggregation":"p50","scope":{"type":"project","ownerId":"<team id>","projectIds":["<project id>"]},
 "startTime":"<ISO start>","endTime":"<ISO end>","groupBy":["route","function_start_type"],
 "filter":"(route eq '/' or route eq '/app' or route eq '/api/account/presence') and request_method eq 'GET'","granularity":{"weeks":1}}
EOF
```

```bash
vercel api /v2/observability/query --method POST --input /tmp/flofi-ttfb.json
```

Repeat with `"aggregation":"p95"` and with `vercel.function_invocation.function_duration_ms`. Expected direction: prewarmed and cold P50
lower for every route; hot unchanged. The runtime logs should show one `platform_state.ready` line per new instance, whose `total_ms` is the
database share of a cold start.

## 14. Specialist reviews, gates and certification

Specialists (read-only, at most three at once; main ran every search and test they requested):

| Specialist | First review | Corrections | Final |
|---|---|---|---|
| flofi-workflow (primary owner) | PASS, 2 minor, 3 nit: non-string kind coerced by `Object.hasOwn` (a regression: the base `Map` refused it); retry after a failed compile on a shared Ajv instance; logger placement; comment count | `typeof` guard; refused compile kept; logger before pool, non-fatal writes | PASS, no findings |
| flofi-security (primary owner) | PASS, 2 minor, 1 nit: constructor failure stuck in the cache; SDK load failure reported as `PRIVY_TOKEN_INVALID` | `.then().catch()` reset; `PRIVY_SDK_UNAVAILABLE` → `PRIVY_UNAVAILABLE`; `privy-sdk-load.test.ts` | PASS, no findings |
| flofi-wallet-execution | PASS, 2 minor, 1 nit: shared-instance retry (reproduced on ajv 8.20.0); compile fault now per request; Privy | refused compile kept; trade-off recorded in §6 | PASS, 1 documentation nit (applied in §6) |
| flofi-infrastructure-ci | PASS, 2 minor, 3 nit: prove the SDK chunk ships with its callers; SDK-unavailable visibility; wording | Checked: the 95 functions that include `privy-server` all trace the SDK chunk (0 without); stdout parse filter; wording | PASS, no findings; SDK-unavailable warning and a permanent trace assertion are follow-ups (§11) |
| flofi-data-privacy | CHANGES_REQUESTED, 2 minor, 3 nit: production Neon identifiers in this report; log test checked forbidden values instead of an exact field set; wording; undocumented production reads | identifiers replaced (they also appear in existing files on `main`); exact field sets asserted for both lines; §2 documents the reads | PASS, no findings |
| flofi-mcp | PASS, 1 minor, 2 nit: CI no longer proved every MCP tool input schema compiles; compile-error visibility; memo per closure, not per schema | `TOOL_INPUT_SCHEMAS` + `mcp/tool-schemas.test.ts` (38 schemas); memo per schema object (`WeakMap`); compiling leaves the published schema bytes unchanged | PASS, 1 nit left as a follow-up (§11: log classification of a compile failure inside the SDK) |

Not reviewed by a specialist (reason): flofi-admin-analytics, flofi-automations, flofi-bridge, flofi-channels, flofi-chat, flofi-developers,
flofi-frontend-ux, flofi-lending, flofi-liquidity, flofi-payments-billing, flofi-protocol-integrations, flofi-swap, flofi-transfer-payments.
They are selected as dependencies of the shared validation modules and of the `coverage.json` manifest; none of their sources changed, the
validators' accept/reject results and issue paths are unchanged (flofi-workflow and flofi-mcp reviews), and their suites ran in `pnpm check`.

Gates run locally on this branch:
- `pnpm check`: typecheck, lint, build, schema drift, unit tests (11,035 passed, 2 pre-existing skips) at the final head.
- `python3 scripts/governance_lite.py` and its 21 unittests; `agent_guard.py check`; `function_traces.py` (113 functions, largest 48.9 MB of 64).
- PostgreSQL on local PG 16: 1114 of 1120. The 6 failures (`backend/database-privileges.pg.test.ts` ×5, `unrecognized privilege type
  "MAINTAIN"`; `packages/cloud-runtime/test/forward-compatibility.pg.test.ts` ×1, catalog comparison) fail identically on `origin/main` with
  PG 16. `MAINTAIN` exists from PostgreSQL 17; CI pins `postgres:18.6`. They are **not** passes here: CircleCI certifies them.
- Browser certification and the full PostgreSQL 18 run: CircleCI on the pull request head (not run locally).

## 15. PR #264 certification recovery

CircleCI pipeline 656 ran against the submitted revision `901b0fb2dad07aa0f80d9aa4cc63de346e1ce67e`. Twelve jobs passed, including
`certification-checks` with all 1,120 PostgreSQL 18.6 tests and the offline fork gate. The only failure was `certification-browser-8`, where
seven profiles passed and `approve-authorize-journeys` failed. Its two external signing journeys passed. The embedded chat journey timed
out clicking **Refresh status** after the signing frame showed **Execution completed**. The captured page already showed **Completed**,
`RECONCILED` and **View receipt** in the MCP panel. Automatic polling had read the reconciled result and removed the refresh control.
The diagnostic trace rerun passed and the original job remained failed. The composition step and final certification ledger did not run.
[Submitted workflow](https://app.circleci.com/workflow/12b64b29-6a7b-42eb-b2b6-007735abdd0c) ·
[Browser shard 8, job 4866](https://app.circleci.com/workflow/12b64b29-6a7b-42eb-b2b6-007735abdd0c/job/ce7e0ae1-f354-4bcb-9648-97af80f048c6) ·
[PostgreSQL and fork gate, job 4862](https://app.circleci.com/workflow/12b64b29-6a7b-42eb-b2b6-007735abdd0c/job/59f4a6a1-6406-4725-8b00-be917c14f027)

The embedded journey now waits directly for **View receipt** within its existing assertion timeout. It still checks both wallet
confirmations, exactly two mock sends, the single reconciled run and its receipt URL in model context, a single browser page and no
unexpected traffic. The correction is confined to the browser spec. Read-only reviews from `flofi-infrastructure-ci`, `flofi-mcp` and
`flofi-wallet-execution` found no issues. The CI specialist also reproduced the old click timing out after automatic polling rendered the
receipt, using the actual panel in pinned Chromium with a mocked loopback host.

Local recovery checks passed for all three `approve-authorize-journeys` cases, the composition step (three fork tests and one browser
test), and the pinned Anvil and offline fork gate (36 passed, 42 skipped). The four focused PostgreSQL 18.6 suites passed all 38 tests,
including the six cases that failed on local PostgreSQL 16 during the original build. `pnpm check` passed typecheck, lint, build, schema
drift and unit tests (11,035 passed, 2 existing skips). The governance and CI Python suites passed 21 and 336 tests respectively.
Ownership, whitespace and the function trace gate passed. Initial local build and loopback attempts hit sandbox subprocess and port-probe
failures. The standard build passed with subprocess access, and the browser and fork gates passed in an isolated loopback network
namespace.

CircleCI publishes the recovery verdict under `ci/circleci: certification` on the current PR revision. The linked ledger job verifies the
full commit SHA, every required stage and all planned browser profiles. [PR #264 checks](https://github.com/FloFi-xyz/FloFi/pull/264/checks)
