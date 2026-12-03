# BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002

Base: `origin/main` at `74952d74` (merge of PR #271). Branch: `build/flofi-performance-engineering-optimization-002`.

Evidence levels used in this report:

| Level | Meaning |
| --- | --- |
| PRODUCTION | Structured logs of the hosted deployment (Railway `flofi-api`, Vercel BFF), read-only, collected 2026-12-03. |
| CI | CircleCI job data of real certification runs. Credits are estimates (duration x class rate), not billing data. |
| LOCAL MOCKED | Deterministic unit test on this machine: mocked chain or runtime, request counts, and a virtual-time model (fake timers). Not a wall-clock measurement. |
| PROJECTED | Arithmetic from measured inputs. Not yet observed. |
| NOT MEASURED | No evidence. Left empty on purpose. |

No number below is a production "after" measurement: nothing in this build has been deployed.

## Comparison table

| Metric | Baseline | Optimized | Improvement | Evidence level |
| --- | --- | --- | --- | --- |
| CI duration (clean run, first job start to green) | median 980 s over 7 first-attempt-green runs | about 800 s (critical path: governance 93 + unit 671 + fan-in 17) | about -18% | Baseline CI; optimized PROJECTED until the PR pipeline of the final head is read (section 17) |
| CircleCI credits (clean run) | about 1,369 estimated | about 1,415 estimated (+22 for two more browser jobs, +13 for the second install of the split job, +10 for the package build the PostgreSQL job now does itself) | about +3% (worse) | Baseline CI estimate; optimized PROJECTED |
| Agent token consumption | 15,529,256 bytes of domain reports and 2,863,888 bytes of impact reports over the last 45 merged PRs | 5,635,394 and 713,543 bytes | -63.7% and -75.1% of report bytes | LOCAL replay of the two tool versions over real merges. Bytes, not tokens: no token meter exists in the repository |
| First executable quote p50/p95 | the journey report defines it (`first_executable_ms`, client-reported journey telemetry), but no journey line was in the collected logs. Nearest server figure: universal discovery window p50 578 ms / p95 1,252 ms (n=105) | unchanged (discovery path not modified) | none | PRODUCTION baseline; no change claimed |
| Swap quote p50/p95 (indicative, `prepare` purpose QUOTE) | arbitrum p50 1,091 / p95 2,829 ms (n=53); base p50 1,527 / p95 5,052 ms (n=36) | unchanged (indicative path not modified) | none | PRODUCTION baseline |
| Swap Review (`prepare`, owner-bound) | arbitrum-swap p50 7,166 ms (n=8, INSUFFICIENT_SAMPLE). Model on public pacing: warm 5,750 ms, cold 9,040 ms | Model: warm 1,750 ms, cold 2,540 ms; same 23 / 37 reads in 7 / 11 HTTP requests | model -69.6% warm, -71.9% cold | Baseline PRODUCTION (small sample) and LOCAL MOCKED; optimized LOCAL MOCKED only |
| Swap Execute (`begin`) | arbitrum-swap p50 9,274 ms (n=7, INSUFFICIENT_SAMPLE). Model: 8,000 ms | Model: 2,750 ms; same 32 reads in 11 HTTP requests | model -65.6% | same as above |
| Bridge quote p50/p95 (discovery) | p50 578 / p95 1,252 ms (n=105) | unchanged | none | PRODUCTION baseline |
| Bridge Review (universal router) | Model on public pacing 4,120 ms; dedicated profile 850 ms | Model 3,040 ms; dedicated 515 ms | model -26.2%; -39.4% | LOCAL MOCKED |
| Bitcoin quote p50/p95 | eip155:42161 to bip122 discovery p50 296 ms (n=2, INSUFFICIENT_SAMPLE) | discovery unchanged; the Bitcoin-destination Review uses the same universal-router Review as the bridge row | see bridge Review | PRODUCTION baseline (2 samples); LOCAL MOCKED |
| Batch Payment preparation p50/p95 | | | | NOT MEASURED: no Batch Payment preparation sample in the 7-day log window, and the path was not changed |
| Workflow simulation p50/p95 | `simulate` p50 1,284 / p95 7,013 ms (n=8, INSUFFICIENT_SAMPLE) | unchanged (not modified) | none | PRODUCTION baseline (small sample) |
| MCP response p50/p95 | `mcp.request` p50 127 / p95 396 ms (n=436); `mcp.tool` p50 106 / p95 169 ms (n=249) | not measured after. Request-count evidence: shared status reads 36 to 24 per 12 runs; schema copies per request 18 to 0 | counts only | PRODUCTION baseline; optimized LOCAL MOCKED (counts and virtual time) |
| Provider coverage | every provider, route, network and asset of `main` | identical (no provider, timeout or selection code changed) | none | Code review of the diff |
| Quote economic quality | route selection of `main` | identical: every fee tier is still compared with the same selection rule; the model tests assert equal quote facts and an equal transaction; a PARTIAL comparison is never reused | none | LOCAL MOCKED equality assertions |
| Test coverage | unit: 12,019 tests in 2,808 suites (CI unit job of `main`, 2 pending) | unit: 12,107 tests in 935 files, 12,105 passed, 2 skipped (local `pnpm check`). No test removed; the existing assertions changed on purpose are listed in section 16 | +88 unit tests | Baseline CI; optimized LOCAL |

## 1. Current architecture and baseline

- Web and BFF on Vercel (Next.js), API and worker on Railway, PostgreSQL on Neon. Chain reads go through `pacedReadRpc`
  (`apps/reference-dapp/src/server/public-testnet-rpc.ts`): on public endpoints one request in flight and 250 ms between requests;
  on an operator endpoint with `GRYLOO_RPC_READ_PROFILE=dedicated`, six in flight and 25 ms. Production runs on the public pacing.
- The indicative quote path already used a coalescing client (`createCatalogQuoteReadRpc`: JSON-RPC batch envelopes). The owner-bound
  Review and Execute paths did not: every read was its own paced HTTP request, one after another.
- Production baseline (7-day Railway window, Vercel lines from 2026-11-26): `flow.call` by action: `discover` p50 579 ms (n=105),
  `prepare` p50 6,668 ms (n=18, INSUFFICIENT_SAMPLE), `begin` p50 7,174 ms (n=21), `simulate` p50 1,284 ms (n=8,
  INSUFFICIENT_SAMPLE), `status` p50 60 ms (n=409).
  `mcp.request` p50 127 ms, p95 396 ms (n=436). `/api/build-estimate` p50 1,072 ms, p95 2,723 ms (n=180). Chat turn
  (`flofi.copilot.interpret`, model and tool rounds included) p50 3,500 ms, p95 7,932 ms (n=199).
- Method of that baseline: it is not the output of `scripts/journey-latency-report.mjs` (those lines predate the environment label, and
  `mcp.request`, `/api/build-estimate` and `flofi.copilot.interpret` are not report metrics). The lines were read through the Railway
  and Vercel log tools and aggregated by an ad hoc script: nearest-rank percentiles, refused and failed samples kept in every count,
  groups under 20 flagged. The environment is asserted from the log source: Railway lines come from the production services
  (`flofi-api`, `flofi-worker`); for the Vercel lines the exclusion of preview deployments was not verified, so the MCP, quote
  endpoint and chat figures are hosted figures, not proven production-only.
- Cold versus warm: the server caches only immutable deployment facts (contract code and token decimals already verified,
  `createDeploymentFactCache`). "Cold" below is a Review with that cache empty, "warm" with it filled. Hosted cold starts of the Vercel
  functions are not separable from the logs.
- FloFi versus provider latency: `quote.provider_result` records each provider's own answer time; the discovery window waits for the
  slowest asked provider. Provider time was not changed by this build.
- CI baseline: 10 most recent green runs; 7 green on the first attempt, 3 only after "rerun failed jobs". Clean run: median 980 s from
  first job start to green, about 1,369 estimated credits. Over the last 30 runs: 20 succeeded, 8 failed, 2 canceled.

## 2. Recent build integration assessment

PRs #148, #260, #261, #268, #269, #270 and #271 are all merged on `main` (merge commits `b8126a6a`, `fed320e4`, `ca62ace5`, `934a0731`,
`eda7f5c0`, `4b546b43`, `74952d74`). Consequences for the engineering architecture, fixed in WS02:

- Bitcoin Mainnet as a universal-router destination (#268, #271) had no engineering skill and no mention in the specialist roles.
- Solana Batch Payment (#261) was not in the token-transfers skill.
- The roles of 14 specialists described the product before these builds.

## 3. Root causes identified

1. Owner-bound swap Review and Execute: 23 to 37 chain reads, each a separate HTTP request behind a 250 ms pacing interval, awaited
   one after another. The time is pacing, not chain latency. This is the largest user-facing delay found (prepare p50 about 7 s).
2. Universal-router Review: source-chain reads, destination reads and the provider request were awaited in sequence although they
   are independent.
3. MCP status of a shared approval: every run read `status` twice (record, then evidence) and runs were read one by one.
4. MCP server build per request: 18 deep copies of tool schemas and one panel render per request, used or not.
5. Chat: `find_routes` and `get_quote` of the same pair in one turn each ran a full discovery.
6. CI: browser shard timings were stale (old placement under current timings: 464 to 639 s per shard), and `certification-checks`
   (730 s) spent its first 4 minutes on typecheck and lint, which need no database.
7. Agent tooling: any change to `coverage.json` selected all 19 specialists (36 of the last 45 PRs), and each domain report listed
   the whole domain instead of what the change touched.
8. Observability: server-measured log lines carried no environment label, so `scripts/journey-latency-report.mjs --environment`
   could not filter `quote.discovery_window` and other server lines.

## 4. Changes implemented by workstream

### WS01 CI

- `scripts/ci-browser-timings.json` refreshed from recent green certifications (63 profiles).
- Browser shards 8 to 10 (`BROWSER_SHARDS`, `certification-browser-9` and `-10`; the composition step moved to the last job).
- New job `certification-static` (typecheck, lint, schema drift; no database). `certification-checks` keeps the PostgreSQL and fork
  suites and now builds the workspace packages itself (typecheck used to produce their `dist` at the head of the job; the CI review
  caught that the split would otherwise have failed the first certification). Same commands, same ledger stages, same fan-in gate.
- `scripts/test_ci_optimization.py` and `docs/engineering/CI.md` follow the topology.
- `backend/api-failover.pg.test.ts`: on a failed test only, prints the replicas' WARNING/ERROR records (diagnostics; see section 18).

### WS02 Agents and skills

- `scripts/agent_guard.py`: a manifest change now selects by its diff (which modules changed) instead of selecting everyone;
  `impact` and `review` state two tiers (must-review, dependency-only); `domain --base` emits a focused report (changed paths, touched
  modules, their suites) and `--full` keeps the old one.
- 14 Codex roles updated to the current product; the 19 Claude twins regenerated from them (`agent_guard.py claude-agents`).
- New skill `skills/networks/bitcoin` (sources pinned by commit and digest: BIP-173, BIP-350, Bitcoin Core `policy.cpp`);
  `skills/operations/token-transfers` 1.1.0 (Batch Payment); registry 1.3.0.

### WS03 Quote and Review latency

- `src/server/ordered-reads.ts` (new): `started`, `inOrder`, `withReadScope`. Independent reads start together and are judged in the
  order the sequential code judged them, so the refusal a person sees is the same. One abort scope per operation: reads still queued
  when an earlier verdict fails are dropped, not retried in the background.
- `createCatalogReviewReadRpc` (`public-testnet-rpc.ts`): the Review client sends small state reads in JSON-RPC batch envelopes under
  the same pacing and the same retry budget. Receipts, transactions by hash, logs and `eth_blockNumber` are never batched. Each item
  is validated by id; an incomplete envelope is asked again one read at a time.
- Catalog swap (`public-testnet-service.ts`): `catalogQuote`, `bindSwapOwner`, `bindSwapGas`, and `verifyCatalogToken` when the swap
  Review asks for the overlap. The indicative path is untouched, and the liquidity service, which shares `verifyCatalogToken`, reads
  one after another as before.
- Universal router (`universal-router/service.ts`, `evm-chain.ts`): `buildReview`, `assertRequestFees`, `beginEvm`. This is the bridge
  and Bitcoin-destination Review.
- Nothing is cached. No provider timeout changed. No route, fee, limit or policy changed.
- The envelope is only a faster way to ask: after three unanswered attempts it is given up, batching pauses for 30 s and each read is
  asked alone with the regular deadline and six retries, which is the transport the Review had before. A Review cannot fail for a
  reason single reads would have survived (a node that rate-limits batches, one deadline too short for many reads).
- One exception to "same reads": for a pool that has code but is not live, the Review now also asks `slot0` and the tier's quote beside
  the liquidity and drops them (up to two extra reads per dead tier). The verdict order is unchanged.
- Bridge Review, what the provider sees. As before, the provider is asked only after both tokens, the destination (recipient included)
  and the source network passed their checks. Deliberate change for owner review: it is no longer held until the source head freshness,
  the Depository pin and the Solana cluster and program checks are judged. A Review refused by one of those (a failure of FloFi's own
  infrastructure checks, not of the person's input) now has already sent the provider the quote request (owner, recipient, amount),
  the same data every successful Review sends. Rollback is one expression: add `headRead()` and `depositoryRead()` to the gate of
  `routeRead` in `readReview`.
- Bridge Review, what the RPC nodes see. The same overlap applies to FloFi's own chain reads: the recipient is read on the destination
  chain before the input-token verdict is judged, and the owner's balances and nonce are read on the source chain before the
  output-token and recipient verdicts. A Review refused for one of those has therefore already asked the configured RPC endpoints about
  these addresses, as every successful Review does. The privacy notice names blockchain and routing data providers generically and
  is not contradicted; the data-privacy review classes both points as a small data-minimization regression for the owner to decide.
- Not done: legacy router flow, liquidity flows, Batch Payment, Jupiter, Bitcoin delivery verification. The fee plan is computed in
  quote and again in prepare; it was left alone because it is fee-policy code.

### WS04 MCP, chat and channels

- `src/platform/bounded-reads.ts` (new): `mapBounded`, `firstInOrder`; owner-scoped reads at most 2 in flight (one fewer than the default
  PostgreSQL pool), catalog sources (HTTP) at most 3.
- `sharedRunsRead`: runs read 2 at a time, evidence derived from the record already read (`evidenceOfRecord`).
- `requestFacts`: a flow's `mode`, `info` and `sequences` are read once per MCP request (a memo created per request, never
  owner-scoped data). Only a definite answer is kept: a failure, `off` or an unknown fact is read again, as before.
- MCP tool schemas serialized once per process; panel HTML rendered only on `resources/read`; `validate_strategy` composes once.
- `findOwnedRun` reads up to 2 of the caller's own wallets ahead, verdict strictly in wallet order; `executionStatusView` starts the
  journal and the lending evidence together.
- Chat tools: identical route discoveries inside one model turn are read once (`forTurn`); a failure, a timeout or a PARTIAL comparison
  is never reused. Catalogs load 3 at a time.
- Not done: wallet beta gating, Copilot learning session, Anthropic prompt caching in the model loop, channel core. Reasons in
  section 18.

### WS05 Observability

- `packages/cloud-runtime/src/telemetry.ts`: every structured line carries `deployment_environment`.
- `scripts/journey-latency-report.mjs` (format v3): server lines are filtered by that label; unlabelled lines (written before this
  build) are excluded unless `--accept-unlabelled-server-lines`, and the report says how many were accepted.
- Intentional test changes for owner review: `src/server/journey-telemetry.test.ts` fixtures carry the label and expect format v3. Three
  database tests pin the exact fields of a log line so that a new field cannot slip in unreviewed (`platform/state-host.pg.test.ts`,
  `backend/cloud-execution.pg.test.ts`, `backend/workflow-run-worker-startup.pg.test.ts`): each now names `deployment_environment`
  and asserts its value (`local`). The field is a closed label (production, preview, development, local) and holds no identifier.

## 5. CI topology before and after

Before: `governance` beside `certification-build`; then `certification-supply-chain`, `certification-checks` (typecheck, lint, schema
drift, PostgreSQL, fork) and `certification-unit`; eight browser jobs after governance and the build; fan-in `certification`.

After: the same, with `certification-static` (typecheck, lint, schema drift) beside `certification-checks` (PostgreSQL, fork), and
ten browser jobs. 17 jobs instead of 14. The ledger (`scripts/ci-observe.py verify`) requires the same stages and every planned
browser profile exactly once.

Alternatives evaluated on the measured inputs (browser test seconds 4,288 in total, about 66 s of fixed overhead per browser job,
medium class at 10 credits per minute):

| Browser shards | Longest browser job | Browser credits | Note |
| --- | --- | --- | --- |
| 6 | about 781 s | about 781 | cheapest, but the browser path becomes 1,043 s |
| 8 (refreshed timings) | about 602 s | about 803 | balanced plan is 536 s of tests per shard |
| 10 (chosen) | about 495 s | about 825 | browser path 757 s, below the unit path |
| 12 | about 423 s | about 847 | no gain: the unit job (671 s) is then the critical path |

## 6. Browser shard distribution before and after

- Before (8 shards, old timings file, evaluated with current measurements): 525, 464, 639, 519, 476, 575, 534, 558 s.
- After (10 shards, refreshed timings): 428 to 429 s on every shard (`node scripts/guarded-release-browser.mjs list`, `shardSeconds`).
  Shard 1 carries the critical tier (339 s) first; shard 10 carries the composition step (30 s).

## 7. CI duration and credit consumption

| | Baseline (CI, median) | After (PROJECTED) |
| --- | --- | --- |
| governance | 93 s | 93 s |
| certification-build | 245 s | 245 s |
| certification-checks | 730 s | about 630 s (setup 38 + package build 31 + PostgreSQL 517 + fork 39) |
| certification-static | none | about 270 s |
| certification-unit | 671 s | 671 s |
| browser jobs | 533 to 700 s | about 495 s each |
| clean wall clock | 980 s | about 800 s |
| estimated credits | about 1,369 | about 1,415 |

The targets of the specification (25 to 40% wall clock, 20 to 30% credits) are not met by this build: projected wall clock is about
-18% and credits rise by about 3%. The remaining critical path is the unit job; shortening it means sharding the unit suites with a
merged result guard, which was not attempted. Credits are dominated by the browser test seconds themselves (about 800 of 1,369),
which only shrink if profiles get faster or fewer. The largest avoidable credit cost in the baseline is reruns: 3 of 10 green runs
needed one (278 and 460 estimated credits in the two inspected).

## 8. Engineering agent inventory before and after

19 specialists before and after (no role added or removed). 14 Codex roles changed text (admin-analytics, bridge, channels, chat,
developers, infrastructure-ci, lending, mcp, payments-billing, protocol-integrations, security, transfer-payments,
wallet-execution, workflow); all 19 Claude twins were regenerated from the Codex roles, so both systems stay generated from one source
(`scripts/test_ci_claude_agents.py` enforces equality).

## 9. Skills and coverage changes

- Skills registry: 29 to 30 skills (`python3 scripts/skill_registry.py verify`: PASS).
- `docs/engineering/coverage.json`: new sources `src/server/ordered-reads.ts` and `src/platform/bounded-reads.ts`; four new required
  unit suites; the Bitcoin skill manifest. `COVERAGE.md` regenerated.

## 10. Token consumption evidence

Replay of the old and the new `agent_guard.py` over the last 45 first-parent merges of `main`:

| | Old | New |
| --- | --- | --- |
| Specialist selections | 794 | 747 |
| PRs selecting all 19 | 36 | 16 |
| Must-review selections | 719 | 315 |
| Dependency-only selections | 75 | 432 |
| Domain report bytes | 15,529,256 | 5,635,394 |
| Impact report bytes | 2,863,888 | 713,543 |

These are bytes of the JSON a main session hands to specialists, not tokens, and not the specialists' own reading. If dependency-only
specialists are skipped, 315 instead of 719 reviews would run; that is a choice of the session, not something the tool enforces.

## 11. Quote latency benchmarks

Method: vitest fake timers, a mocked chain behind `fetch` with a 40 ms wire delay, the real pacing and retry code. The result is
deterministic virtual time, asserted together with the number of reads and HTTP requests. The baseline figures were reproduced on a
worktree of `origin/main` with the same test.

| Path (public pacing) | Reads | HTTP requests before / after | Virtual ms before / after |
| --- | --- | --- | --- |
| Swap Review, cold | 37 | 37 / 11 | 9,040 / 2,540 |
| Swap Review, warm | 23 | 23 / 7 | 5,750 / 1,750 |
| Swap Execute (begin) | 32 | 32 / 11 | 8,000 / 2,750 |
| Universal-router Review | same | same | 4,120 / 3,040 |

Dedicated read profile: swap Review cold 1,075 to 440, warm 680 to 280, begin 965 to 440; universal-router Review 850 to 515 (420 was
measured with the provider asked before the destination checks; that ordering was withdrawn in review).

Against the specification's p50 targets: swap at most 3 s is plausible for a warm Review on this model (1,750 ms plus provider and
application time) but is not demonstrated in production. Bridge at most 5 s and first executable quote at most 2 s: the only
production figure is the indicative discovery window (p50 578 ms), which is the bridge quote before Review; the owner-bound bridge
Review has no production sample large enough to quote (`crosschain-universal` begin: 4 samples). Simulation at most 8 s: production p50 1,284 ms on 8 samples.

## 12. Provider comparison and quote-quality evidence

No provider adapter, provider timeout, provider set or selection rule was changed. Per-provider answer times of the baseline are in
the production logs (`quote.provider_result`, 1,118 lines) and were not re-measured. Quote quality: the swap model tests assert that
the Review client returns the same quote facts and the same transaction as the regular client for the same chain state, and every
fee tier is still quoted (for live pools the reads are the same set; only their transport changed).

## 13. Batch Payment performance results

Not changed and not measured. No Batch Payment preparation appears in the 7-day log window. The token-transfers skill now covers it.

## 14. Bitcoin performance results

Bitcoin Mainnet is a destination only. Its Review is the universal-router Review (model 4,120 to 3,040 ms on public pacing; the model's
fixture is an EVM to EVM route, no Bitcoin-destination model was written). The
delivery verification (Esplora reads) was not changed. Production: 2 discovery samples to `bip122` (p50 296 ms), insufficient.

## 15. MCP and Chat performance results

All figures are request counts and virtual time from unit tests (each read costs 100 virtual ms):

| Path | Before | After |
| --- | --- | --- |
| Shared approval status, 12 bound runs | 36 reads, 3,600 ms | 24 reads, 1,200 ms |
| `status` reads per run with evidence | 2 | 1 |
| Tool schema deep copies per request | 18 | 0 after the first request of the process |
| Panel render | every OAuth request | only `resources/read` |
| `review_strategy` mode reads (swap with catalog) | 2 | 1 |
| `validate_strategy` compositions | 2 | 1 |
| `find_routes` + `get_quote`, same pair, one turn | 2 discoveries | 1 |
| Owned run is the 3rd of 5 wallets | 300 ms | 200 ms (4 reads started instead of 3) |
| 5 network catalogs | 500 ms | 200 ms |

Cost stated plainly: when the first wallet owns the run and the person has more wallets, `findOwnedRun` now starts one extra
owner-scoped read that the old loop never made. Owner-scoped reads run two at a time, one fewer than the default connection pool, so on
the embedded runtime they can never hold the whole pool; three at a time was withdrawn in review because that property could not be
shown by reading the code.

## 16. Regression and specialist review results

`agent_guard.py impact --base origin/main` selects all 19 specialists as must-review (every role file changed). Each was run read-only,
at most three at a time, with its domain report and the changed paths given inline (the review hook does not let a specialist read a
file outside the repository). Specialists cannot run commands; every search and test they asked for was run by the main session.

| Specialist | Verdict | What it changed |
| --- | --- | --- |
| flofi-workflow | OK with notes | Source network verdict before the provider ask; quote expiry judged at the original point; a non-numeric fan-out is sequential |
| flofi-security | OK with notes | A PARTIAL route comparison is not reused inside a turn |
| flofi-swap | OK with notes | Retry budget pinned by a test; abandoned envelope reads answered as abandoned; the dead-pool extra reads stated in this report |
| flofi-protocol-integrations | OK with notes | Envelope given up after three attempts and asked as single reads; full-transaction blocks never batched; Bitcoin skill wording |
| flofi-mcp | OK with notes | `off` and unknown deployment facts are read again within a request |
| flofi-infrastructure-ci | BLOCKING, fixed | The PostgreSQL job had lost its package build (it would have failed the first certification); diagnostics matched the logger's `WARN` |
| flofi-bridge | OK with notes | Same provider-ask ordering point as workflow; the remaining early ask is disclosed in section 4 |
| flofi-wallet-execution | OK with notes | Missing history refused at once on the Review client; docstring corrected |
| flofi-chat | BLOCKING, fixed | A comparison with a provider that failed for now is not reused inside a turn |
| flofi-channels | OK with notes | Owner-scoped reads two at a time instead of three (connection pool of the embedded runtime) |
| flofi-admin-analytics | OK with notes | Environment label written last; baseline method and sample flags stated in this report |
| flofi-data-privacy | OK with notes | The telemetry privacy document names the new field; early RPC and provider asks disclosed |
| flofi-transfer-payments | OK with notes | The on-top fee sentence of the skill scoped to EVM |
| flofi-developers | OK with notes | Role text corrected (production key refusal codes) |
| flofi-lending | OK with notes | none (notes below) |
| flofi-liquidity | OK with notes | Token verification overlap limited to the swap Review; liquidity reads sequentially as before |
| flofi-automations | OK with notes | Docstring corrected (observation uses the Review client) |
| flofi-payments-billing | No findings | Skill citation corrected |
| flofi-frontend-ux | OK with notes | none (no component, copy or baseline changed; chat tool outputs reach the model only) |

Notes left open, for the owner:

- `sharedRunsRead` with `evidenceOfRecord`: a run whose second `status` read failed used to be listed as unreconciled with the status
  INCOMPLETE; that second read no longer exists, so the case is gone (the record read either succeeds or the run is omitted and the
  status is INCOMPLETE). Same durable record, safe direction, but it is a lifecycle difference.
- `observeRuntime` keeps the first failure by arrival. With two runs read at once, a deadline may surface as INCOMPLETE instead of
  STATUS_UNKNOWN when failures are mixed. Both outcomes existed before and both say the state is unknown.
- `src/automations/service.ts` calls `sharedRunsRead` for an unbounded number of occurrences at once (as before); each occurrence
  now reads two runs at a time instead of one.
- Coverage gaps named by reviewers: no ordering test for a disabled source network, a wrong chain, or the Solana and Bitcoin branches
  of the bridge Review; no Solana lending repay case through `evidenceOfRecord`; no durable worker suite observes a swap through
  the Review client (the harness and fork suites bypass it, see section 19).

Existing assertions changed on purpose (no test was removed):

| Test | Change | Why |
| --- | --- | --- |
| `src/server/journey-telemetry.test.ts` | fixtures carry `deployment_environment`; report format v3 | the report filters server lines by the label |
| `src/platform/state-host.pg.test.ts` (2 key lists) | `deployment_environment` added, value asserted | the test pins the exact fields of the line |
| `backend/cloud-execution.pg.test.ts` | same | same |
| `backend/workflow-run-worker-startup.pg.test.ts` | same | same |
| `scripts/test_ci_optimization.py` | job sets include `certification-static`; one list comparison sorts both sides as text | topology change; `10/10` sorts before `2/10` |
| `backend/api-failover.pg.test.ts` | no assertion changed; failure-only diagnostics added | section 18 |

Local gates, run on the final code head `c5df9792` (the commits after it change only this report):

| Gate | Result |
| --- | --- |
| `pnpm check` (typecheck, lint, build, schema drift, unit tests) | exit 0; 935 test files, 12,105 tests passed, 2 skipped |
| `pnpm test:postgres` on a local PostgreSQL 16.15 | 1,161 passed, 7 failed. The 7 need PostgreSQL 17 or 18 (`MAINTAIN` privilege in `database-privileges.pg.test.ts`, NOT NULL constraints listed in the catalog in `certificate-0041` and `forward-compatibility`); CI runs 18.6. They are not counted as passes |
| `python3 scripts/governance_lite.py` and `test_governance_lite.py` | passed; 22 tests |
| `python3 -m unittest discover -s scripts -p 'test_ci_*.py'` | 364 tests passed |
| `python3 scripts/agent_guard.py check` | PASS (19 domains, 190 modules) |
| `python3 scripts/skill_registry.py verify` | PASS (30 skills) |
| Fork suite, browser profiles, dependency security, SBOM | not run locally (section 17) |

One of this build's own new tests failed once in a full local run under load (a wait counted in event-loop turns). It was changed to
give up after a time limit instead and then passed three runs under six CPU hogs and the full run above.

## 17. Certification evidence

CircleCI is the certification authority and certifies the exact head of the branch. This file cannot contain the result of the
pipeline that certifies it: adding the result would be a new commit, which supersedes that certification. The certification status of
the final head is therefore reported in the pull request and in the delivery message, not here.

What this file can state:

- The branch was pushed once, after the reviews and the local gates, so that one certification covers the whole build.
- The first certification of this topology is also its measurement: the projected figures of sections 5 to 7 (job durations, wall
  clock, credits) are to be replaced by the pipeline's own numbers, read with the same method as the baseline (job durations from
  CircleCI, credits estimated as duration times class rate).
- Not run locally and left to CircleCI: the fork suite (no Anvil bootstrapped here), every browser profile (no headless shell
  bootstrapped here), the dependency security policy, the production build's function-trace and client-artifact gates, the SBOM.
- `agent_guard.py review --base origin/main` lists all 19 specialists as completed and, truthfully, each as having reviewed an
  earlier revision than the final head: fixes were made after each review. Workflow, swap and security gave a final verdict after
  their fixes; the other specialists did not re-read the later commits.

## 18. Remaining bottlenecks

- Unit job (671 s) is now the CI critical path.
- `api-failover.pg.test.ts` failed its first attempt in two baseline runs (`UNEXPECTED_200_TRANSFER_BUSY`, then three cascading
  failures). Hypothesis, not confirmed: a lease release was delayed, the run stayed locked for its 30 s TTL, longer than the API's
  busy retry of about 9.5 s. 12 local iterations under CPU contention all passed (PostgreSQL 16 locally, 18.6 in CI). The test now
  prints replica warnings when it fails, so the next occurrence can be diagnosed. Not fixed.
- `admin-console.spec.ts` and two flight specs failed once each without an explanation.
- Only browser jobs store test results in CircleCI, so vitest flakes are invisible to its flaky-test list.
- Swap Review still makes 23 to 37 reads. Fewer reads would need a multicall contract or cached state, both outside this build.
- Production is on the public read pacing. The dedicated profile is 4 to 6 times faster on the same model; switching is a production
  configuration change and may need a paid RPC plan. Reported separately, not done.
- Chat turn p50 3.5 s is model time. The Anthropic request sets `cache_control` only on the system block of one mode; tool rounds
  resend the transcript uncached. Not changed (unverified analysis, provider request code).
- Legacy router, liquidity, Jupiter and Batch Payment Review paths still read sequentially.
- Fee plan computed twice per swap (quote and prepare): left alone, fee-policy code.

## 19. Evidence limitations

- The Review read client exists only in live mode (`evm-catalog-runtime.ts`, `robinhood-mainnet.ts`). The MOCKED harness, the fork
  suites and the browser suites bypass it, so certification proves that nothing else regressed, not that the batched client works
  against a real node. Its evidence is unit tests against a mocked `fetch` (envelope validation, refusals, fallbacks, retries) and the
  fact that the indicative quote client has used the same envelope code in production. Swap Review, Execute, observation and
  reconciliation on the four catalog networks will meet a real node for the first time on a hosted deployment. Recommended before
  production: one swap Review and one status observation per network on a Preview deployment. No log line reports a Review envelope
  fallback today (the envelope counters are recorded only around the indicative quote), so the check is the outcome and the
  `flow.call` duration of `prepare` and `begin`.
- The environment label is only as good as its rule: any Railway environment, `FLOFI_DEPLOYMENT=hosted`, or a Vercel deployment with
  an unknown environment name is labelled `production` (the application's existing rule, now relied on by the report). A
  non-production Railway environment would be counted as PRODUCTION. LOCAL and MOCKED accept the same labels, so that distinction is
  the operator's assertion. With `--accept-unlabelled-server-lines` only the count shows that unlabelled lines were admitted.
- No production measurement after the change exists. Every "optimized" latency is a model or a count.
- Production samples for `prepare`, `begin` and `simulate` are below 20 per flow. Railway retains 7 days.
- No event times model calls, simulation or Review separately; no Batch Payment sample exists.
- Credits are estimates from durations and class rates, not invoices.
- Agent savings are bytes of reports, not tokens.
- The local PostgreSQL used for the database suites is 16.15; CI uses 18.6. Fork and browser suites were not run locally (no Anvil or
  headless shell bootstrapped here); CircleCI is the evidence for them.

## 20. Rollback instructions

| Change | Rollback |
| --- | --- |
| Whole build | Revert the merge commit. No schema, migration, environment variable or production setting changed. |
| Review read client | In `backend/flows.ts` (catalogSwapFlow transport) pass no purpose to `network.rpc`: the Review uses the regular client again. |
| Concurrent Review reads | Revert `public-testnet-service.ts` and `universal-router/service.ts`, `evm-chain.ts`; `ordered-reads.ts` then has no caller. |
| MCP request memo | In `src/mcp/gateway.ts` drop the `requestFacts(...)` wrapper (one expression). |
| Chat turn dedupe | In `src/app/copilot-action.ts` and `src/channels/core/interpreter.ts` drop `turnToolkit(...)`. |
| Shard count | `BROWSER_SHARDS = 8`, remove browser jobs 9 and 10, composition back on job 8. |
| Static checks job | Move the three steps back to the head of `certification-checks`, drop `certification-static`. |
| Agent selection | `git revert` of the `agent_guard.py` commit; `domain --full` already gives the old report without a revert. |
| Log label | The `deployment_environment` field is additive; the report accepts unlabelled lines with its flag. |
