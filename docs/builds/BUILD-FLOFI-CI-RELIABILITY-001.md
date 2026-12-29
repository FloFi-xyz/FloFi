# BUILD-FLOFI-CI-RELIABILITY-001

Faster and steadier CircleCI certification with the same gates. Base: `02802d0a`. Maintained guide: [CI.md](../engineering/CI.md).

No product code, migration, dependency, permission, fee, protocol, gate, approval, retry of a test or global timeout changed. The ledger's rules
(`ci-observe.py verify`, `agent_guard.py verify-results`) accept and refuse exactly what they did.

## 1. Evidence

34 pipelines of #385 to #396 (2026-12-27 and 28), read through CircleCI's API: 706 jobs, 775 checkouts, and 336 browser reports of the 24 green
revisions since 2026-12-27 16:00 UTC. Nothing was triggered, rerun or canceled to collect it.

**Critical path of a normal pipeline (about 15.3 minutes):** `certification-build` 3.2, the longest browser job 11.0 (`certification-browser-4`), `certification` 1.1.
The other browser jobs take 8.1 to 10.1, the unit shards 9.7, Cloak 8.8, the PostgreSQL shards 8.2, static 6.7, governance 2.3.

**Why some took longer**

| Cause | Seen | Status |
| --- | --- | --- |
| "Checkout code" waits on its second download, which has no limit | 538, 574, 1,123 and 1,860 s (median 11): `ce05a19c`, `00a9e2bb`, `02802d0a`, `796c63ef` | Open (section 6) |
| Two pipelines at once wait for runners | `f164b554` waited up to 7.5 min for browser runners while `main` ran | Plan limit, not configuration |
| A flaky unit test, then a rerun | `52cbf111` | Fixed here |

**Why revisions failed**

| Revision | Failure | Kind | Status |
| --- | --- | --- | --- |
| `52cbf111` | `uniswap-position-store.test.tsx` | Race in the test, from a race in the product (section 5) | Test fixed here |
| `b92a1fa4` | Type check out of memory; a test tied to the month | Resources; test | Already fixed in `33336e94` |
| `33336e94` | `ENOTEMPTY` while a spec removed a folder its server wrote to | Test | Fixed in `9bd35fb4` for one file; the others CI runs here |
| `4fc4a87b` | A hand-written stub missed an export | Test harness | Fixed in `f164b554` for that export; the pattern here |
| `c48033db` | `guardian-api.pg.test.ts` read `1.21` in a timestamp (`…:11.215Z`) | Test | Fixed here |
| `93be98e8`, `c48033db` | Specs that still expected the previous wording | Test not updated with the change | Already fixed |
| `95ced3ff`, `3affbb52`, `45da7a7f`, `81650fba`, `371e730c`, `c48033db` | Lint, prompt size, wallet inventory, refusals, gasless status, a timer, a page that went down | Real defects the suites caught | Already fixed |
| `1b638d74` (this build) | `supply-store.test.tsx`, unchanged since `main`, read the reopened page before its answer | Test | Fixed here |
| `796c63ef` | Checkout, 31 minutes, then stopped | Infrastructure | Open (section 6) |

## 2. Changes

- **Ledger step.** `verify_results` resolved every reported path again for every required suite. It indexes them once: 39.7 to 0.2 seconds on
  1,649 rows on a workstation, same result.
- **Browser shards.** The timings came from `ddc23b86` and summed 5,045 seconds; the same profiles now measure 5,682. `chat-agent` had none and was placed as 57
  seconds when it takes 158, in job 4. Refreshed from the 336 reports: every shard is planned at 488 or 489 seconds. Still twelve.
- **Failure summary.** A job whose stage failed ends with the class of each failure, the failed tests and the first line of each error
  ([Reading a failure](../engineering/CI.md#reading-a-failure)).
- **CI contract tests.** Their parser skipped a reusable command followed by a comment, so the build job's checkout was never read. It is now.

**Measured on the first pipeline** (`d2d77a41`, one green run, still with the prefetch of section 6; the medians before are of the runs in section 1):

| | Before | `d2d77a41` |
| --- | --- | --- |
| Whole pipeline | 15.3 min | 14.3 min |
| Longest browser job | 11.0 min (job 4) | 10.1 min (job 6) |
| Shortest browser job | 8.1 min | 8.5 min |
| `certification` | 1.1 min | 0.5 min |

The longest job is now a unit shard (10.2 minutes), so more balance between browser jobs would not shorten the pipeline.

## 3. Tests made deterministic

- **Dates.** 165 unit files that mention a clock or a near date ran at 2027-01-31 23:40 UTC and on 2028-02-29, and 85 PostgreSQL files a month ahead with the
  database's clock moved too. Two tests had an end date: `automation-changes.test.ts` (from 2027-01-31) and `conversation-asks.test.ts` (from 2027-03-31).
  Both now use their own clock. One PostgreSQL suite (`security-0016-runtime-privileges`) timed out in the probe's slower database and passes on an ordinary
  one. The delegation and automation suites with dates of 2026-12-31 use theirs already.
- **Guardian log privacy.** Two assertions searched raw log lines for digits. Besides the timestamp, `/120/` met a random trace, span or request id in 3.1%
  of simulated runs. The logger now has the test's clock, and only values shaped exactly like an id or a measured time are left out.
- **The position store test** reviewed two wallets in one test, and a late answer about the first run could replace the second. Each wallet has its own test now.
- **Reopened pages.** `supply-store.test.tsx` and `solana-lending-store.test.tsx` waited a fixed number of turns for a read that works on real files. Delaying every
  answer by 40 ms in the eight store tests that wait a fixed time for such a service failed four tests in those two.
  They wait for the answer now and pass with the same delay.
- **Folder removal** in 17 browser fixtures and specs retries while a server still writes, as the first fix did.
- **Component bundles** use `e2e/app-module-stub.ts`: exports the harness does not answer are there and refuse when called,
  also where the component catches the refusal.
- **Fixed waits.** 48 in the specs CI runs. 37 come before a check that nothing changed; the rest hold a state on purpose. None appears in a failure. Left as they are.

## 4. Regression coverage

15 of the 16 product commits of #385 to #396 changed tests with the code; an existing suite found the defect the other one fixes (`9f4698d5`). The declared gaps of the domains
in scope are owner-run or live checks, except one: no browser journey follows a two-part rebalance through a reconciled exit. No case was added for them.

## 5. For the owner

- **A product race, not changed here.** After a reload, `uniswap-position-store.tsx` reads the last run. If that answer arrives after the person has reviewed
  again, the old run takes the new one's place. Reproduced by delaying the read 60 to 120 ms.
  - The old run is of another operation (the reproduced case): Execute says `UNISWAP_REVIEW_REQUIRED` and nothing is sent.
  - The old run is of the same operation and its Review is still valid (read in the code, not reproduced): Execute would ask the wallet for the old run's
    transaction. The person had authorized that Review, the server checks it again and the wallet still asks.
  - **Fix:** ignore the answer once a newer run was accepted, as `jupiter-store.tsx` does (`acceptedSinceMount`), and apply the answer of an invalidation only
    to its own run.
  - **Other stores**, read and not reproduced: `uniswap-liquidity`, `solana-liquidity`, `solana-composition`, `supply` and `router` have no such guard.
    `lending` lacks it for a run in progress. `across` lacks it but refuses the financial steps of a recovered run. `solana-transfer`, `solana-lending` and
    `jupiter-perps` are safe: they refuse every operation until the read ends.
- **62 browser specs are in no CI profile** (among them `supply`, `withdraw`, `jupiter`, `router`, `lending-composition` and `robinhood-transfer`). Provenance or V2 profiles
  cover part of the same flows. Each should enter a profile or be removed.

## 6. Tried and removed

**A prefetch before the checkout.** It downloaded the revision's files first, with a time limit, and offered them to the checkout through
`GIT_ALTERNATE_OBJECT_DIRECTORIES`. On a workstation the checkout then needed no second download. On this pull request's first pipeline (`d2d77a41`) it did not help: the
checkout's median stayed at 10.4 seconds (10.3 before) and the prefetch added 3.3 to every job. Whether CircleCI's checkout reads the variable is not documented. It is
removed, and `.circleci/config.yml` is the one of `main`.

So the main cause of the slow pipelines is still there. The way left is a checkout of our own as a `run` step, which can have a time limit and a retry. It would replace
the step that decides the certified revision, so it needs the owner's decision.

## 7. Not improved

- Runner sizes stay: the type check peaks at 6.6 of 8 GB, browser job 4 at 3.2 of 4, and the unit shards use all their CPU.
- Governance (tests 70 s, credential scan 42 s) stays: it is not on the critical path.
- The checkout's first, small request and `governance`'s full clone have no limit either. On `d2d77a41` the first one ran at 200 KiB/s in the build job (33 seconds in all).
