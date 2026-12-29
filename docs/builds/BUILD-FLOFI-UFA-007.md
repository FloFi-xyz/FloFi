# BUILD-FLOFI-UFA-007 — Global Route Optimizer

Base `8f23c72c`, after CI maintenance and the run consistency fix. The changes are for V2 Web on public mainnet. No migration, activation, dependency, platform fee, custody, permission, signing, settlement or CI change. Certification belongs to CircleCI on the PR revision.

## Delivery

| Part | Status and scope |
| --- | --- |
| P01 | Implemented bounded comparison in `domain/funding-plan.ts` and existing BEST in `domain/intelligence/goal-routing.ts`. Direct, single or distributed funding, local swap, converting bridge and the two existing linked conversion orders retain their workflow bindings. |
| P02 | Implemented Web checks before selection. The eligibility section describes what the proposal can establish. |
| P03 | Six request-scoped profiles. The Web agent can state `routeProfile` on the existing catalogue entries `propose_workflow_steps` and `plan_workflow_for_goal`. The typed reader checks it. No preference store, extra tool, phrase matcher, or model ranking. |
| P04 | Shared integer policy v1 in `domain/intelligence/route-policy.ts`. |
| P05 | One 12 s budget across funding retries, request-local deduplication, bounded concurrency and partial results. |
| P06 | Existing PT/EN proposals, cost lines, minimum signatures and bridge times where known. A cost tradeoff can explain a faster or lower-signature payment. No new screen. |
| P07 | Focused unit, disposable PostgreSQL and closed browser replay below. Live model acceptance remains unmeasured. |
| P08 | Agents uses the primary Guardian button, shorter aligned cards and existing status, guide and MCP copy controls. Portfolio keeps Bitcoin actions and history in Details inside Native bitcoin. Wallet creation, linking, unlinking and export stay in Credentials. |

## Eligibility and authority

The agent states the goal and preference. `FinancialIntent`, source resolution, `FundingNeed` and funding places still distinguish amounts, budgets, missing choices and compatible networks. A direct payment can compare same-issuer balances of the signing wallet if the network was omitted and the recipient ecosystem is known. Missing asset, conflicting exposure, wallet and recipient choices remain questions. A named bridge origin stays fixed. Where FloFi inferred the source it can try another origin. The Web search does not sell a different stablecoin to complete a named payment. Older draft-only callers retain UFA-004's dollar-token behavior.

The snapshot is scoped to the connected owners. Use `balanceSources`, `least`, coverage, `assetIdentity`, exact contracts, registry capabilities and the workflow linter. A pending debit, a hold, protected or frozen outputs and transit never enlarge an allocation. An exact payment keeps its locked final amount and FloFi's fee on top. Guaranteed incoming amounts must cover the shortfall including token fees. A fixed-input conversion consumes its budget once. `spendWithin` sizes an inclusive limit with the network allowances and worst quoted shortfall. No unpriced inclusive limit is silently turned into a larger authorization.

The existing wallet-scoped estimate reader verifies the workflow hash, node, assets, slippage and executable quote. Reject expired, inconsistent or insufficient results. The alternative direct providers come from the same owner discovery. A different provider must be expressible as a pinned command. Preserve explicit provider pins. Reuse `feeWay`, `feesInOrder`, network charges and token reserves before scoring. The Web search excludes unsupported, unknown and insufficient fee mechanisms. A sure native reserve can cover an unpriced estimate. Token gas remains conditional on the existing eligibility and wallet checks. An unverified standalone draft or a legacy warning is never evidence of execution.

The selection is a proposal. It creates no authorization or reservation. `shownOf`, `AuthorizationTerms`, the existing run creation lock, reservation transaction and per-group preparation still check the reviewed amounts, identities, wallet, fees, fresh minimums and dependencies. A material change requires the existing new consent or refusal. No new ranking takes place inside an authorized run. Single flows retain their own Review. Unknown execution results still go through reconciliation. No balance-derived amount is added to model inputs.

## Policy v1

| Priority | Financial | Operational | Time | Signatures | Complexity |
| --- | ---: | ---: | ---: | ---: | ---: |
| BALANCED (default) | 40 | 25 | 15 | 12 | 8 |
| LOWEST_COST | 100 | 0 | 0 | 0 | 0 |
| MAXIMUM_RECEIVED | 100 | 0 | 0 | 0 | 0 |
| FASTEST | 0 | 0 | 100 | 0 | 0 |
| FEWEST_SIGNATURES | 0 | 0 | 0 | 100 | 0 |
| RELIABILITY_FIRST | 0 | 100 | 0 | 0 | 0 |

Explicit priorities compare the raw criterion first. BALANCED breaks ties. For a common budget maximizing net proceeds and minimizing net loss can agree. For an exact payment the recipient amount is constant.

Use integer base units. With a fixed input, loss L is negative expected output plus external cost converted conservatively into output units. For an exact payment L is the final debit including the applicable FloFi fee plus leg debits minus incoming amounts plus external charges. Surplus stays in the wallet. C replaces expected output with quoted minima. A linked conversion scales the downstream minimum by the first minimum divided by the first expected amount, an estimate subject to settlement. Protocol fees inside a quote are already reflected in output. The external network estimate includes any separate native route charge. Do not subtract slippage or included fees again.

Prefer covered plans with comparable prices. Where all lack a common price, compare only quoted token economics and known structural signals, without claiming lowest total cost. For each criterion use the fixed-point loss `floor(1_000_000 x / (x + h))`. The weighted sum is minimized.

- Financial x is `(3 L + C) / 4 - min(L)`. The implementation multiplies through before division. Half scale h is 1% of the payment or the largest expected output of a budget. A one-unit spread cannot consume the whole weight through min-max scaling.
- Operational x uses the worst observed fee readiness rank of the steps, h = 1. This describes dependence on wallet capabilities. It is not a provider success probability. Execution eligibility and reconciliation support are prerequisites.
- Time x uses available bridge estimates in seconds, summed for successive funding legs, h = 60 seconds. This gives a minute of waiting half the scale. Wallet response, local swaps and final settlement have no invented duration. The chat labels the bridge portion only.
- Signatures use the existing grouped minimum minus one, h = 1. Complexity uses steps plus funding dependencies minus one, h = 2. A second separate approval and an additional dependent step respectively cost half their scales.
- Missing time or readiness receives the full loss for that criterion. A known value wins an explicit priority over a missing one. Monotonic losses and raw tie breaks leave a dominated plan behind its dominator. Final order uses the command key independently of response order.

For example, the regression suite compares a 900 s route requiring three confirmations with a 15 s route requiring one at a marginal extra cost. BALANCED selects the latter and LOWEST_COST the former. Another case delivers 500 USDC with 300 local and two smaller bridge quotes when the rate for one large leg is worse. The payment stays at 500. A direct payment covered locally needs no funding quote.

## Performance and limits

- No added model call, polling, provider service or RPC client. Full spendable evidence can require one portfolio snapshot in place of a raw balance shortcut. Existing portfolio and price caches still apply. The actual number of underlying chain RPCs depends on coverage and providers and was not measured live.
- Up to three leading sources, largest-first completion, half splits, alternative certified/universal routes and up to four funding legs. At most three simultaneous reads and 24 distinct estimates per funding session, shared across up to three inclusive adjustments. The existing linked BEST search uses up to five estimates in eight seconds. An alternate direct provider uses discovery already read. The two searches do not run consecutively for an already funded sequence.
- Memory is request-local, bounded by the quote cache, queue and candidate lists. No persistent optimization cache. No production heap or p95 measurements. The split test asserts the concurrency and request bounds. Closed replay took 4.3 s for the full multi-source chat case, including page setup and Review checks. This is not a live latency benchmark.
- Search is bounded and does not enumerate every split, chain or provider permutation. A timeout keeps complete live candidates only. A partial response never proves global optimality. No cross-provider historical success rate or full completion SLA is available. The chat has no new alternative browser. Ambiguous choices use the existing questions.
- The wallet can require more signatures. The decision is limited to network and provider combinations the current router and run can express. The Web agent changes do not expand Telegram, MCP or Developer API routing.

## Verification and handoff

The first certification found seven goal-authoring regressions and a missing shared catalog entry. Standalone drafts now stay on their simulation path when runs are unavailable. The Bitcoin disclosure uses the shared Details label. All 173 cases across questions, catalog, Bitcoin wallet and BEST passed locally after the fixes.

Focused Vitest coverage includes funding, source intent, authorization terms, network fees, BEST, agent schema parity and provider contracts, presentation, Agents, Guardians, Portfolio, Bitcoin activity and run authorization. Disposable PostgreSQL covered funding reservations and authorization changes. The Web tool size ceiling initially failed and passed after shortening lifecycle instructions without increasing the ceiling. The full local TypeScript process was stopped under memory pressure. Next compiled in separate compile and generate phases. CircleCI performs full type checking and all release suites.

Playwright on closed loopback passed three UFA chat journeys, three Guardians journeys and three V2 Portfolio journeys including phone and desktop. Five rollback-only Portfolio cases were initially launched on V2 by mistake and all passed under the documented rollback surface. The local CLI used a short initial TCP connect timeout because unopened loopback ports did not return connection refused. No test or CI configuration was changed.

One parallel review round covered workflow, security and chat. Findings included the raw balance shortcut, preserving the requested asset and origin, net proceeds, same-token BEST, avoiding stale direct fallback and avoiding needless fee reads. The three-reviewer cap precluded separate infrastructure, wallet, privacy and frontend reviews. The hooked review reporter cannot see Codex reviews. No live model, hosted database, real wallet, provider or settlement was exercised.

For UFA-008, carry forward the same terms, wallet proofs and recovery semantics. Any extension needs comparable duration and reliability evidence and its own scope. No UFA-008 work or activation is included.
