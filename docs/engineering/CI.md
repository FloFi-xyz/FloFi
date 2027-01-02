# CircleCI certification: architecture, lifecycle and maintenance

CircleCI is the certification authority (only [staging sync](../deploy/CLOUD.md#staging-synchronization) uses GitHub Actions; Cloud Build runs the same plan on one worker when the owner
submits a source snapshot). This page describes the topology introduced by
[BUILD-FLOFI-CI-ARCHITECTURE-002](../builds/BUILD-FLOFI-CI-ARCHITECTURE-002.md), as adjusted by
[BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002](../builds/BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002.md)
(static checks in their own job) and BUILD-FLOFI-ENGINEERING-EFFICIENCY-002 ([critical path](#critical-path)), and the rules that keep
pipelines from being wasted.

GitHub Actions holds three workflows. `staging-sync.yml` is the only active one: it merges a `main` commit into
`staging` after both required CircleCI statuses pass on that SHA. `governance.yml` and `contracts.yml` are
manually disabled backups of the same commands. Keep them disabled while CircleCI certifies, or every
revision is certified twice. Merging and deploying stay with the owner.

## Topology

```
t=0      governance (small) ─────────┐            certification-build (large: install, pnpm build, function traces, client artifact scan, pack)
                                     │                         │  workspace: build.tar + manifest (this revision only)
after governance:                    ├─ certification-supply-chain (small): dependency security, production audit, SBOM
                                     ├─ certification-static (large): typecheck, lint, schema drift, anvil + fork suite
                                     ├─ certification-cloak-production, -staging (large + PostgreSQL): one enabled Cloak build each, gates and browser journeys
                                     ├─ certification-checks (2 × large + PostgreSQL): package build, PostgreSQL suites, one Vitest shard each
                                     ├─ certification-unit (2 × large): package build, unit and contract suites, one Vitest shard each, exported API
after governance + build:            └─ certification-browser-1 … -12 (medium + PostgreSQL): verify and unpack the build,
                                           anvil, headless shell; job 1 runs the critical tier first; job k runs shard k/12;
                                           job 12 then runs the composition fork and browser step
fan-in:  certification (small): `python3 scripts/ci-observe.py verify` (the ledger), then the required suites over the Vitest shard reports
```

| Job | Runner | Work |
| --- | --- | --- |
| `governance` | small | governance unit tests, CI tests, `governance_lite.py`, whitespace over every commit the branch adds and the advisory engineering knowledge report |
| `certification-build` | large, no database | the one production build of the revision (with synthetic server-secret sentinels, `scripts/ci-build-sentinels.sh`), its function-trace gate (which also re-proves that contained advisories do not ship), the client artifact credential gate (`scripts/client_artifact_scan.py`: credential formats, source maps and the sentinels in every client-delivered file; it never prints a value); `scripts/ci_build_artifact.py pack` |
| `certification-supply-chain` | small | dependency security policy (whole graph; DEC-0058 containment), `pnpm audit --prod --audit-level low`, SBOM: a new upstream advisory blocks certification without hiding any other job's results |
| `certification-static` | large, no database | typecheck, lint, schema drift, then the fork suite (typecheck already built the packages it imports) |
| `certification-cloak-production`, `certification-cloak-staging` | large + PostgreSQL | `scripts/ci-cloak-bundle.sh production` or `staging`: that enabled variant's own build, artifact gates and Cloak browser journeys (`playwright.cloak.config.ts`, loopback fixtures only). Neither build leaves its job |
| `certification-checks` | 2 × large + PostgreSQL | `turbo run build` of the packages, then one of two shards of the PostgreSQL suites, each container with its own database |
| `certification-unit` | 2 × large, no database | `turbo run build` of the packages, then one of two shards of the unit and contract suites |
| `certification-browser-1..12` | medium + PostgreSQL | `ci_build_artifact.py unpack`, then the browser shards (critical tier first in job 1, composition last in job 12) |
| `certification` | small | the ledger: every required stage and exactly one passing record per planned browser profile, all for this revision; then `agent_guard.py verify-results --shard-report …`: every required unit and PostgreSQL suite exactly once over both shards |

Every job keeps its own loopback ports and disposable PostgreSQL. Status contexts keep their names
(`ci/circleci: governance`, `certification-checks`, `certification-browser-1`, `certification-browser-2`, `certification`); the
new jobs add their own contexts. `certification` stays the gate: it only runs when every job passed, and it fails closed.

### Critical path

Measured on `1e5174d7` (26m11s): `certification-static` ended the workflow alone, 9m42s after the next job. 1,132 of its 1,401 seconds were the
two Cloak builds and their journeys, one after the other. The jobs above remove these waits without removing a command:

- Each Cloak variant has its own job, in parallel, with its own Next.js build. Nothing crosses the two jobs. BUILD-FLOFI-PERFORMANCE-CORE-001 removes repeated
  work where both variants run one after the other on one machine (the GitHub Actions backup and Cloud Build): the shared packages are built once, without the variant's
  variables (their 532 output files are byte-identical with and without them), and the circuit files are downloaded once per run into a run-scoped directory whose
  every use checks size and SHA-256 again (`scripts/bootstrap-cloak-circuits.py`). Making the CircleCI jobs wait for a shared package build was measured and
  refused: `certification-build` ends 164 to 204 seconds after the start, governance after 126 to 163, and building the packages takes about 25. Each phase prints its duration.
- `next build` repeats the whole-project type check (118 of the 234 seconds of the production build, in three builds per pipeline).
  `FLOFI_CI_TYPECHECK=certification-static` skips that copy in CircleCI's builds only: `certification-static` runs `pnpm typecheck` on the same
  tsconfig and generated route types, and `certification` cannot run without it. Vercel, Railway, Cloud Build and local builds check types themselves.
- Vercel is not a certification. `deploy/vercel/ignore-build.sh` skips its build of a Preview that changed only `docs/`, `.github/` or root Markdown.
  CircleCI runs every job on that commit all the same. Production and `staging` always build.
- The unit and PostgreSQL suites run as two Vitest shards each (`parallelism: 2`). `vitest.config.ts` starts the one unit file that runs for
  minutes first; Vitest's size order started it last, with three workers idle.
- `governance_lite.py` skips a secret pattern on a file that lacks a text every match needs (23 to 5 seconds, in governance and in the build).
- Browser job 1 carries the critical tier (440 seconds measured), so no shard count makes the browser jobs shorter than that plus setup.
  Twelve shards bring the average job to the same length. More shards would only add setup time.

BUILD-FLOFI-CI-RELIABILITY-001 ([record](../builds/BUILD-FLOFI-CI-RELIABILITY-001.md)) measured 34 pipelines. A normal one takes about 15.3
minutes: the build, then the longest browser job, then `certification`. What made some take 19 to 37 was mostly one job's checkout:

- **The checkout's download is bounded.** CircleCI clones without file contents and downloads them (150 MB) in a second request while it checks
  out. That request had no limit and took 9 to 31 minutes in six checkouts (median 11 seconds; a pipeline makes 23). `checkout-revision` in
  `.circleci/config.yml` sets Git's own minimum speed around the unchanged `checkout` step: below 1 MiB/s for 30 seconds Git drops the connection and
  downloads again from the same repository, three attempts in all. The step after it prints each download with its remote, exit code and seconds, removes the settings and refuses a
  revision other than `CIRCLE_SHA1`. A download with another exit code than 0 was dropped and made again. "WARNING: a file download did not read the limit"
  means CircleCI changed its checkout and nothing may bound it. The first request (5 MB) has the limit without another attempt, and `governance`'s full clone has neither
  ([record](../builds/BUILD-FLOFI-CI-RELIABILITY-003.md)). A checkout that fails is infrastructure: the one "Rerun failed jobs" applies.
- **The ledger step** resolved every reported file again for every required suite, most of its 45 seconds. It reads each report once now.

BUILD-FLOFI-ENGINEERING-EFFICIENCY-003 ([record](../builds/BUILD-FLOFI-ENGINEERING-EFFICIENCY-003.md)) measured 18 green pipelines: 904 seconds in the
median, 215 until the build and governance end, 652 in the longest browser job (the average job takes 588) and 22 in `certification`.

- **Stale placement.** Three profiles had grown by 32 to 58 seconds since their measurement, so the same jobs (4, 12 and 8) ended last. The timings are fresh.
- **A cache nobody reads.** Each `next build` wrote 600 MB of compiler cache into `.next/cache` (11 seconds), which the artifact leaves out and no job restores.
  CircleCI's builds no longer write it (`next.config.ts`). Hosted and local builds do.

After the governance gate, the engineering knowledge report uses the existing
`origin/main` fetch on PR branches and the first parent on `main`. The report
uses local Git data and adds no ledger stage. Review its recommendations with
the PR diff. [Agent Evolution procedure](AGENT-EVOLUTION.md)

On a warm tool archive hit the bootstrap hashes the bounded stream as it copies to a private file.
A bad size, short copy, growing entry or digest mismatch falls back to the original verified download.
CircleCI restores only the raw archives each job uses. Node/pnpm, Anvil and Chromium
have separate Linux x64 keys that name the branch, bootstrap and verifier, with no
fallback key. The first also includes Node, package and lockfile inputs. Browser 1
writes each set once before the ledger. Keep dependencies installed from the frozen
lockfile in each job. Never restore an executable store, credentials or a previous build.

Tool archive cache, known limit: CircleCI matches cache keys by prefix and restores the
newest match. The branch in the key separates pipelines that run this configuration. It
does not stop someone with push access from editing the configuration on a branch to
save a longer key that `main` would restore. Archive bytes are digest-checked before
use, but a restored tarball can also write other paths. Fork pull requests use a
separate cache. Removing the cache closes this at the cost of a download per job; that
is an owner decision.

### The build artifact

`certification-build` writes `build.tar` (every workspace `packages/*/dist` and `apps/*/.next` without `.next/cache`) and a manifest
with the revision, the `pnpm-lock.yaml` SHA-256 and the tar's SHA-256 (a build output with hard links fails the build job). Each browser
job, after its own checkout and frozen install, refuses an artifact of another revision or lockfile, a digest or byte count mismatch, missing or duplicate declared roots, outputs that
already exist, members outside those output roots, absolute or `..` paths, devices and hard links, any member below a link of the
archive, and links pointing anywhere but the checkout's `node_modules/`; it then extracts, from the same open file it hashed, with the
tarfile `data` filter. Because the build job starts beside governance, it runs `governance_lite.py` itself before installing. CircleCI
workspaces belong to one workflow (one revision; "Rerun failed jobs" keeps the revision), so a build never crosses commits or branches,
and no cache is involved. Every browser profile now certifies the same build.

### Browser shards

For product work, use [V2 at /app](README.md#application-map). Start with
`node scripts/guarded-release-browser.mjs profile product-v2` in the prepared
browser environment. It uses public network scope, a loopback Base catalog and
a disposable embedded database. Automation, Chat and other domain profiles
can use engineering networks with the same presentation. Cloak has separate
enabled builds. Neither test funds nor fixtures establish public execution.

Every profile's server draws V2 unless the runner lists the profile under `rollback`
(`node scripts/guarded-release-browser.mjs list` prints the set). There are three kinds:

- **V2 journeys** open `/app` as deployed. Every customer journey is one: authoring, swap,
  transfer, bridge, lending, liquidity, automations, Chat, MCP approval, wallets and history.
- **Shell-independent** profiles use `/approve`, `/connections`, `/mcp/approve`, `/admin` or the
  loopback `/__engineering` diagnostics. They run without the switch but are not V2 evidence.
  A spec that reads engineering diagnostics opens with `openDiagnosticBuilder`. A component
  harness mounts on V2 through `openHarnessHost`.
- **Rollback** profiles set `FLOFI_APP_SURFACE=legacy` on their loopback server and certify that the
  [documented rollback](../deploy/RELEASE-V2-OFFICIAL.md#rollback) still works. The six run only the tests tagged
  `@rollback`: the previous shell's rail, drawer, header, docked toolbar, Build 0 entry, Dashboard
  pages and pixel baselines. No customer journey runs on that shell: `execution-continuity-new-visit`
  checks on V2 the Canvas and run a new browser visit gets back.

`chat-agent` is the V2 journey of the chat with the agent on. The profile's server has no Copilot and no key. The spec answers the chat's assistant endpoints at the
browser boundary and runs FloFi's own agent turn in the test process over model rounds it wrote (`e2e/chat-agent-fixtures.ts`), on the public scope, a loopback
Base and a disposable database. It proves what the page sends, which card or proposal appears and what is stored after a press, never what a model
understands. The other chat profiles run replay recordings or no assistant, where the previous interpreter and FloFi's readers answer, so a change to the agent's chat needs its
case here. The real-model evaluation is owner-run and stays outside CircleCI ([command](../builds/BUILD-FLOFI-AI-ORCHESTRATION-001.md#8-semantic-evaluation)).

A test tagged `{ tag: '@rollback' }` asserts something only the previous shell draws. The V2 profile
of its spec ends with `--grep-invert @rollback` and one rollback profile with `--grep @rollback`;
`scripts/test_ci_optimization.py` fails when a tagged test runs on V2, twice or nowhere. Never tag a
test to avoid a V2 failure: a journey a customer can do on V2 is tested there.

Write specs with the helpers in `apps/reference-dapp/e2e/build-entry-navigation.ts`
(`openBuilder`, `addCanvasStep`, `walletInfo`, `tokenPicker`, `openPortfolioPositions`,
`openExecutionHistory`, `switchLanguage`, `chooseWorkflowMenuItem`). Never use rollback snapshots as
new design baselines.

`scripts/guarded-release-browser.mjs` computes the shards: a deterministic balancer (longest first, then moves and swaps that lower the
most loaded shard) over the median measured seconds in `scripts/ci-browser-timings.json`. Shard 1 counts the critical tier and the last
shard the composition step as fixed load. A profile without a measurement counts as the median profile, so adding a profile needs no
manual placement. Each shard runs shortest first. `node scripts/guarded-release-browser.mjs list` prints the plan with
`shardSeconds`. Cloud Build and the dormant GitHub Actions backup run all shards in one place.

Profiles longer than a shard's share run as parts with identical settings (`default-product-1`, `-2` and `-v2`,
`execution-continuity-1..3`); each part starts its own servers and database, and together the parts run exactly the former spec
lists, with the `@rollback` tests of those specs in `rollback-default-product` and `rollback-pages` (`scripts/test_ci_optimization.py`).

The ledger checks each result against its exit code and requires finite, nonnegative timings. Browser
spec arguments must match the current plan in order. Refresh fixtures when the runner report schema
changes. A report from another commit cannot fill a gap. Duration observations only guide placement.

## Pipeline lifecycle

Triggers: `pull_request` opened/synchronize for branches and `push` for `main` (one pipeline per revision; no duplicate trigger was found
in 60 consecutive pipelines). Every `main` revision is certified; nothing cancels it.

1. **Superseded revisions stop.** Owner setting: CircleCI → Project Settings → Advanced → **Auto-cancel redundant workflows** (it never
   applies to the default branch). Independently, the repository guard `scripts/ci_supersede.py` (enabled by `FLOFI_CI_SUPERSEDE_CHECK=1`
   in the CircleCI executors) runs at every stage start and between browser profiles: when the job's pull-request branch now points to
   another commit (`git ls-remote` with the checkout's own access, at most once per 45 s), the job stops with exit 75, records
   `superseded` and is never a pass. It never acts on `main`, on other branches or on other pipelines, and any read error lets the job
   continue.
2. **Consolidate before pushing.** All jobs of a failing certification run to completion, so one run shows every failing job. Read all
   of them, fix everything, run only the affected tests locally, then push once. A push while a needed certification runs supersedes it.
3. **No manual pipelines** for a revision that already has one (no API trigger, no "Rerun workflow from start").
4. **Reruns: at most one, same revision, failed jobs only**, and only for a failure shown to be transient: an infrastructure error
   (download, spin-up, out of memory, agent), or a test in CircleCI's flaky-test list failing on timing, unrelated to the diff. Use
   "Rerun failed jobs"; the ledger accepts the original passing jobs' records of the same revision. Deterministic failures (assertions,
   visual baselines, governance, dependency policy, typecheck, lint, schema drift) are fixed before any new certification. A new
   development/CI-only advisory with no compatible fix prints the one `contained_advisories` record to add after assessing its
   exposure ([DEC-0058](../security/DEPENDENCY-SECURITY.md#contained-advisories-dec-0058)); any other advisory needs the update.
5. **Visual baselines.** A test stops at its first differing screenshot, so its later screenshots only render once the first matches. After
   a screenshot difference the guarded runner renders every screenshot of the failed tests once more into
   `playwright-results/<profile>-candidate-baselines/` (the `e2e/` layout; `FLOFI_CANDIDATE_BASELINES`, never set in a certifying run;
   committed baselines are neither read nor written; the profile stays failed). Review those renders, copy only the intended changes into
   `apps/reference-dapp/e2e/*-snapshots/`, and push them together.

### Reading a failure

When one of its stages failed, a build, static, unit, checks, browser or Cloak job ends with "What failed" in its "CI timing summary after failure" step (`scripts/ci-observe.py`): each failed stage with its class, then
the failed tests with the first line of each error. The class only describes. The ledger never reads it, and it allows no rerun by itself.

| Class | Meaning | Next step |
| --- | --- | --- |
| `CHECK` | A gate or test failed (exit 1). For a browser profile the line says if the diagnostic rerun failed again, or passed (intermittent, still a failure). | Fix the code or its test, then one push. An intermittent test is a defect of the test or a race of the product: find which. |
| `RESOURCES` | Out of memory: exit 134 is a Node heap limit, 137 or a kernel kill is the runner's memory. | Usually repeats on the same revision. Lower the memory of the step, or raise that one limit with a measurement. |
| `INFRASTRUCTURE` | A download or install. A checkout that fails or hangs shows as the "Checkout code" step itself, before any stage. | One "Rerun failed jobs", unless the log names a digest, version or lockfile mismatch. |
| `SUPERSEDED` | A newer push replaced the revision (exit 75). | Nothing. Read the newer pipeline. |
| `STOPPED` | A cancel, a lost runner or the step's limit (exit 130, 143 or none). | "Too long with no output" is a hang: find what hung, do not rerun. A cancel says nothing about the code. A lost runner is infrastructure. |

### Tests that stay deterministic

Each of these failed a certification or was going to:

- **Dates.** Give the code under test the test's own clock (`now`, or `vi.useFakeTimers({ toFake: ['Date'], now })`). A fixed date in the future is a failure on that date.
  A limit one second away, read twice on the real clock, fails when the second ends in between (webhook tolerance, `main` after #424).
- **Log privacy.** A pattern of digits must not meet the logger's own output: give the logger the test's clock and leave out its random ids and duration, only where they have exactly that shape.
- **Removing a folder a server may still write to:** `rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })`.
- **Component bundles.** Stub a module of `src/app` with `appModuleStub` (`e2e/app-module-stub.ts`), so an export added later does not break a bundle that never calls it.
- **A store mounted again** in one test still answers for the run before. Give each case its own test and storage.
- **Waiting for a store that works on real files.** Wait until its answer is there (`until`, bounded by time), never a fixed number of turns.

## Maintenance

- **Rebalance** when profile times drift, and after adding a profile that runs for minutes (without a measurement it counts as a median one:
  `chat-agent` took 158 seconds in a place for 57 and made its job the longest): download the `playwright-results/guarded-*.json` artifacts of a few green certifications and run
  `python3 scripts/ci_timings.py update <directory>`; review `node scripts/guarded-release-browser.mjs list` (`shardSeconds`).
- **Change the number of browser jobs:** `BROWSER_SHARDS` in `scripts/guarded-release-browser.mjs` and the `certification-browser-<n>`
  jobs, their `requires` and the fan-in in `.circleci/config.yml` (the CI tests require them to match).
- **Split a long profile** into parts with identical settings and add it to `SPLIT_PROFILES` in `scripts/test_ci_optimization.py`.

## Rollback

| Change | Rollback |
| --- | --- |
| Whole build | Revert the merge commit of BUILD-FLOFI-CI-ARCHITECTURE-002; nothing persistent depends on it (no schema, cache key or setting changed). |
| Medium browser runners | `resource_class: large` in the `certification-browser` executor (one line). |
| Supersede guard | `FLOFI_CI_SUPERSEDE_CHECK: "0"` in the shared executor environment (one line). |
| Shared build | In `prepare-browser`, replace the attach/unpack steps with `production-build` and drop `certification-build` from the browser jobs' `requires` (the CI tests document the expected shape). |
| Shard count | Change `BROWSER_SHARDS` and the browser jobs together (ten until BUILD-FLOFI-ENGINEERING-EFFICIENCY-002). |
| Vitest shards | Remove `parallelism: 2`, restore the unsharded commands of `.github/workflows/contracts.yml` in the two jobs and drop the shard reports from the fan-in. |
| Checkout limit | Use `checkout` in place of `checkout-revision` in `prepare-workspace` and `certification`, and drop `CheckoutDownload` from `scripts/test_ci_optimization.py`. |
| Build type check | Remove `FLOFI_CI_TYPECHECK` from the shared executor environment (one line): every build checks types again. |
| Build cache | Remove the `turbopackFileSystemCacheForBuild` condition from `apps/reference-dapp/next.config.ts`, and its test in `scripts/test_ci_optimization.py`. |
| Cloak jobs | Run `ci-cloak-bundle.sh production` and `staging` one after the other in one job with PostgreSQL and `bootstrap-browser`. |
| Advisory containment (DEC-0058) | Revert its commit (the whole-graph audit step and BLOCK-only advisories return); removing one `contained_advisories` record makes that advisory BLOCK again. |
## Local credential scanning

Use Gitleaks 8.30.1 on your PATH. From the repository root, run the mode that
matches what you intend to publish.

```sh
python3 scripts/secret_scan.py --staged
python3 scripts/secret_scan.py --range "$(git merge-base origin/main HEAD)" HEAD
python3 scripts/secret_scan.py --artifact /path/to/generated-file.zip
```

The staged scan reads index blobs, so partial staging checks the bytes Git will
commit. Range scanning checks each introduced commit, including a credential
removed in a later commit. Run the range command before pushing existing local
commits or when a change spans multiple commits. Repeat `--artifact` to scan
additional explicit files. The existing production-build client scan continues
to check browser-delivered assets for source maps, credential formats and
encoded server-secret sentinels.

To opt in to pre-commit scanning, run:

```sh
python3 scripts/secret_scan.py --install-hook
```

The installer uses Git's effective hooks path, preserves existing hooks, and
limits a generated hook to the current worktree. If a pre-commit hook already
exists, add this as a fail-fast command in that hook before it exits successfully:

```sh
python3 "$(git rev-parse --show-toplevel)/scripts/secret_scan.py" --staged || exit $?
```

Exit 1 identifies findings and exit 2 identifies an incomplete scan. Output
uses input numbers and line numbers when available. Resolve input numbers
against the selected files in order, or isolate one candidate with
`--artifact`. Keep raw audit material outside Git. The scanner uses upstream
rules and context-specific FloFi rules without provider verification. Its
format and archive coverage is limited to recognizable content and the
configured decoding depth. Keep local credentials, database dumps and
unredacted diagnostics outside the publication tree.

CircleCI runs the digest-pinned scanner and its focused tests in the existing
governance job. Branch pipelines scan from their merge base with main. The
normal main merge scans the commits introduced after its first parent. Run the
range scan with the actual prior tip before any direct multi-commit push.

## Publishing operational evidence

Keep the original capture in restricted storage outside the checkout. Publish a
reviewed summary when readers need the result. For hosted estimate captures and
isolated migration rehearsals, generate and verify the corresponding summary:

```sh
python3 scripts/public_evidence.py --project /path/to/private/capture.json > capture.public-evidence.json
python3 scripts/public_evidence.py --check capture.public-evidence.json --source /path/to/private/capture.json
python3 scripts/secret_scan.py --artifact capture.public-evidence.json
```

The summary retains the capture classification and a SHA-256 reference to its
original bytes. Use public test inputs for hosted quote captures. The projection
retains amounts, public networks and assets, quote results and limits, and migration
versions, checksums and outcomes. It omits raw provider exchanges, free text,
credentials, session material, personal data and deployment identifiers.
The scanner enforces the summary formats at the three registered paths, at
`*.public-evidence.json` paths, and for JSON carrying either capture classification.
The optional source comparison checks derivation against the supplied original.
Evidence that other verifiers hash or replay keeps its canonical bytes.

Keep production captures, operator links, private messages, debug logs and raw
investigation material in restricted storage. Use the `private-evidence/` directory
name or the `.private-evidence` filename marker for restricted exports. The scanner
rejects those paths in staged files, commit ranges and explicit artifacts.
It also rejects operator incident links carrying record identifiers in build
reports and `*.public-evidence.md` files.

Use synthetic data for public Admin, FinOps and wallet screenshots. The existing
Admin operations and FinOps fixture collections, and images marked
`.admin-screenshot` or `.finops-screenshot` before their extension, require a
reviewed SHA-256 digest in the validator. Review the rendered content, fixture
provenance and metadata before adding a digest. Apply that review to other
evidence formats before sharing as well.
