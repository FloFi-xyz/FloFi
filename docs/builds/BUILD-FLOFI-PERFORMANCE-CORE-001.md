# BUILD-FLOFI-PERFORMANCE-CORE-001

CORE-001, CORE-002 and CLOAK-CI-OPTIMIZATION-001 in one build, plus two owner requests of 2026-12-24: open Agents, Automations and the
Portfolio without an empty page first, and remove "Tokens outside FloFi's list" and "Wallets" from the Portfolio. Base: `fcbc6aa5`.

No migration, environment variable, dependency, network, fee, permission, signing or authorization change.

## 1. Status

| Item | Status | What changed |
| --- | --- | --- |
| P01 Observability | Done | Every operation's log line states its database, RPC and provider work. Four page reads got a line of their own. |
| P02 Conversation history | Done | Status, list and messages are read side by side; saving many messages is one statement. |
| P03 PostgreSQL | Done | One query for a list instead of one per item. No index was needed. |
| P04 Worker and polling | Done | The sweep no longer stops the claims; retention runs every 10 minutes instead of every sweep. |
| P05 Shared automation reads | Done | Rules on one Chainlink feed share one observation for 10 seconds. |
| P06 RPC and providers | Done | Networks are read in parallel (at most three); the pacing of the public RPC is measured. |
| P07 Portfolio and Guardians | Done | One account session per request; the pages open with their answer. |
| P08 Agentic chat | Done | Settings and glossary in parallel; feedback after the answer; one run for identical simultaneous reads in a turn. |
| P09 Evidence | Done | Section 3. Production latency is not measured (section 7). |
| P10 Rust and Solidity | Done | Section 6: no candidate has evidence today. |
| P11 Cloak CI | Done, with a limit | Repeated work removed where the variants run one after the other. CircleCI's Cloak time is not reduced (section 5). |
| Owner: sections open slowly | Done | Section 4. |
| Owner: Portfolio sections removed | Done | Section 4. |

## 2. Bottlenecks corrected

- **The Automations overview** ran its 18 statements one after the other. On a hosted database each one costs a round trip.
- **The automation sweep** opened a locked transaction for each approval still waiting for its person, to learn that nothing had happened.
- **The worker** ran its sweep inside the claim loop, so work that became due during a sweep waited for the whole of it.
- **Retention** (deletes of expired rows) ran in every sweep.
- **Conversations** checked the same session twice, read header and messages one after the other and saved each message with its own statement.
- **The workflow list** read each executed run by itself.
- **Agents, Automations and the Portfolio** asked for nothing before they were on screen.

## 3. Measurements

Local measurements, on one machine, of `origin/main` and this branch. None is a production number.

### Database

Statements against a disposable loopback PostgreSQL 16. "Deep" is the longest chain of statements that wait for each other, which is what
network distance multiplies.

| Operation | Before | After |
| --- | --- | --- |
| Automations overview | 18 statements, 18 deep | 14 statements, 6 deep |
| Automation sweep, 7 waiting approvals | 30 statements | 11 (4 fewer between retention passes) |
| Save 50 conversation messages | 57 statements | 7 |
| Open a conversation; list conversations | 2 deep | 1 deep |
| History status | 4 statements | 3 |

`read-depth.pg.test.ts` asserts the overview, sweep and conversation numbers, so a later change cannot undo them silently.

### Worker

Virtual clock, a 90-second sweep (`worker-loop.test.ts`).

| Case | Before | After |
| --- | --- | --- |
| Work due while a sweep runs | starts after the sweep, 90 s | starts at once |
| Sweep every 60 s | starts at 0, 64 and 128 s | starts at 0, 60 and 120 s |
| Retry of an item put back | up to 9 s late | within 10 ms |
| Idle claims in 10 minutes | 63 | 63 |

### Shared price observations

Ten rules on one feed in one pass: 10 round reads before, 1 after. Guardians and expressions keep their own source.

### Section opening

Chromium with the production build. Every read is held for 1,200 ms by the test, to stand for a slow answer.

| Section | Before | After |
| --- | --- | --- |
| Agents, pressed after the app was idle | 1,261 ms, 1 empty frame | 28 to 38 ms, none |
| Portfolio, pointer on the link for longer than the read | 1,266 ms, 2 empty frames | 33 ms, none |

A person who presses faster than the read answers still waits for the rest of it. `quiet-loading.spec.ts` asserts both openings.

## 4. Owner requests

**Opening.** `early-sections.ts` starts a page's own reads when the pointer or the keyboard reaches its link, and once when the app has been idle for
two seconds (Agents and Portfolio; never with "save data"). `early-reads.ts` hands the answer to the page once, for at most 5 seconds, in memory only,
under a key that names the account and wallets. A wallet proof, a settled operation, a changed rule and returning to the tab discard it. The reads are the
ones the page already made, with the same server checks. The kept first page of a wallet's history now follows the same rules (`dashboard-overview.ts`). The history is only drawn early:
the page always reads it again, so an execution that began in between is never missing (found by `acceptance-workflows.spec.ts` in CircleCI). Automations' overview is already read for the count beside its link, and is now kept for the page.

The idle Portfolio read is served only where the CoinGecko plan is `pro`. On another plan every person shares one small budget, so a page
nobody opened must not spend it: there, the read starts at the link.

**Portfolio.** The two sections, their styles and texts are gone. The totals did not change: a token outside the list that has a price still counts and
appears in "Allocation", and the badge beside the total still says when something could not be read. A wallet that holds only such tokens reads "No token of
FloFi's list was found", not "No balances found". The previous shell (rollback) is unchanged.

## 5. Cloak CI

Kept: three variants, both certification jobs in parallel, one Next.js build each, every browser journey, artifact gate, function trace and leak check,
disposable PostgreSQL, loopback only, the ledger and the mandatory checks. `.circleci/config.yml` and `turbo.json` are unchanged. No Playwright
worker was added and no test became conditional.

Changed:

- `scripts/bootstrap-cloak-circuits.py`: pinned version, size and SHA-256; a run-scoped copy is checked again on every use, and one that does not
  match is discarded and downloaded again. Measured: 1.7 s to download, 0.12 s to reuse. A whole attempt is limited to 120 s, with a pause before the next.
- `scripts/ci-cloak-bundle.sh`: the shared packages are built without the variant's variables, then only the application with them. Where the two variants
  run in one checkout (GitHub Actions backup, Cloud Build), the second finds the packages built. Equivalence: the 532 output files have the same digest
  under the neutral, Production and Preview variables. Turbo keys the reuse on the sources, the lockfile and the environment. The application is built with
  `--force`, so neither variant can come from a cache.
- Each phase prints its duration.

Not done, because it was not safe or not faster:

- **Sharing the package build between the CircleCI jobs.** Over five green runs `certification-build` ended 164 to 204 s after the start and governance
  after 126 to 163 s. Waiting for it would cost more than the 25 s the packages take, and add a dependency between jobs.
- **Taking the variant variables out of `turbo.json`'s global environment.** Vercel's remote cache could then serve a Preview output to Production.
- **More build concurrency.** The packages take 25.5 s at 2 and at 4.
- **Caching installed dependencies between jobs.** The supply-chain rules forbid it.

The five baseline runs took 780 to 876 s. The Cloak jobs took 476 to 565 s and are not the critical path: the browser shards are. No reduction of
CircleCI time is claimed.

## 6. Rust and Solidity assessment

Documentation only. Microbenchmarks in Node 24 on this machine:

| Work | Time |
| --- | --- |
| Keccak-256 of 32 bytes | 5 µs |
| EIP-712 digest | 136 µs |
| Native swap calldata, encode and decode | 40 µs |
| Canonical JSON of a 17 KB provider answer | 143 µs |
| Domain hash of 17 KB | 19 µs |

One database round trip or RPC answer takes milliseconds to seconds, so the CPU work of a request is a small part of its wait.

- **Rust**: no candidate now. If the new log lines ever show an operation whose duration is far above its database, RPC and provider time, the first
  places to look are EIP-712 hashing and canonical JSON, where a native module would save microseconds per call today.
- **Solidity**: no candidate. The product keeps no contract of its own, and one would add an audit, a deployment and a new authority. Reading several
  balances in one call already works through the public Multicall contract.

## 7. Limitations

- Production latency before and after is unknown: this build had no access to production logs. After the release, `scripts/journey-latency-report.mjs`
  gives p50 and p95 per operation from the log lines (at least 20 samples each).
- Database gains depend on the distance between the services and Neon. Statement counts are exact; milliseconds are not claimed.
- A shared price observation can be up to 10 seconds old, so a rule can miss a round published in that moment until its next check. One that is past the
  maximum age when a rule asks is read again, and each rule still checks its own freshness limit.
- The local PostgreSQL is version 16. Seven certificate and privilege tests need the newer version CircleCI uses; they fail the same way on `main` here.

## 8. Review

One round of read-only specialists, at most three at a time. Each confirmed finding was fixed and, where it can be tested, has a test.

| Specialist | What it changed |
| --- | --- |
| flofi-workflow | A due hint that a running claim could have missed is kept; the fee pass counts its minute from the start of the sweep |
| flofi-security | The kept history of a wallet is dropped on focus, a proof and another account, also with no page of it on screen |
| flofi-automations | A changed rule discards what was read early; a shared price past its maximum age is read again |
| flofi-frontend-ux | A failed early read is never handed to the page; a deleted record does not come back; the empty Assets sentence |
| flofi-infrastructure-ci | The circuit download is limited as a whole and pauses before it asks again; the application build is forced |
| flofi-protocol-integrations | An open page never joins a read the server may refuse; 429 and 5xx count as failed |
| flofi-chat | A failed availability check is not kept for everybody; messages are read again when the header speaks of a newer one |
| flofi-data-privacy | A retention pass that failed is repeated by the next sweep; the last wallet's disconnect discards early reads |
| flofi-admin-analytics | The report says which rows cover only operations that waited, and how many there were |
| flofi-wallet-execution | No finding |

flofi-bridge and flofi-swap were not asked: one line of each transport changed (it is counted), which flofi-protocol-integrations read.

## 9. Owner actions

None is required to release. The usual order applies: Railway (API and worker) before Vercel.
