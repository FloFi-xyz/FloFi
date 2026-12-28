# BUILD-FLOFI-UFA-005: Universal Fee & Gas Engine

Base `94eeeb19` (PR #390). P01 to P07 only. No migration, dependency, environment variable, platform fee, sponsorship, contract or rollout change.

## Status

| Part | State | Where |
| --- | --- | --- |
| P01 Gas capability | Done, web chat | `feeWay` in `domain/network-fees.ts`, over `selectGasMechanism` of ADR-0010. `server/network-fee-facts.ts` says what the deployment has on |
| P02 Estimate | Done, web chat | `networkFee`, `networkLines`, `totalOf`, and `FundingPlan.fees` |
| P03 Fee-aware planner | Done | `domain/funding-plan.ts` |
| P04 Gas abstraction | Done in the planner and the chat. Execution is the one that was there | `purseWay`, `inOrder` |
| P05 Gasless reliability | Done | `gaslessRows` in `backend/flows.ts` |
| P06 Chat | Done on the web. Telegram, MCP and the Developer API: gap below | `feeNotes`, `proposeWithin`, `refuseUnpaid`, `state/plan-costs.ts` |
| P07 Acceptance | Done with scripted models and closed chains | See the table below |

## Who pays the network fee

The wallet's own coin always goes first. Another way is taken only when the coin falls short, as ADR-0010 decided.

| Network | Without its coin | For | Wallet | Signatures more |
| --- | --- | --- | --- | --- |
| Ethereum, Base, Arbitrum One | USDC, through Circle | A step of a plan the wallet signs in groups: send, swap, deposit, certified bridge | One that can sign it: a FloFi wallet or a supported smart account. Never a plain external account | 1 |
| Solana | USDC or USDT, through Kora | A swap or a payment of a token. Never a bridge | Any | 0 |
| Robinhood Chain | Out of the trade, through 0x | A swap of a token for a token. Never one that sells or buys ETH | A plain address, with no code | 0 or 1 |
| Bitcoin | Nothing | Its own flow, not planned here | | |

Each of the three is off until its existing switch is on. Why one does not serve is told apart: it does not carry the operation, it is off, it needs a plan, or the token is missing. The provider's
availability and what a wallet can sign are never claimed before Simulate: the chat says "only if your wallet accepts it". Without a price for the coin, whether a token pays is unknown, not refused.

## What a cost is

| Kind | What | Certainty |
| --- | --- | --- |
| Route | What the bridge or swap keeps, from its live quote | Quoted, and already inside what arrives |
| Network | Typical gas of the step at the gas price now, plus what the route asks for in the coin | Estimate |
| Network, by 0x | Out of the trade | Unknown until quoted |
| FloFi | Unchanged. On top of a payment, inside anything else, and not charged in a run | As the policy says |

Integers only, in millionths of a dollar, rounded up. One unknown line makes the total unknown: "in the simulation". A provider's own estimate of network gas is ignored, so gas is counted once.

## Rules of the planner

- A balance whose own step cannot pay its fee is not used. When no other is enough, nothing is quoted or proposed, and the missing coin is said.
- A step never counts on a coin that another step is to bring. That would be circular.
- Two steps on one network do not count on the same coin twice.
- A fee paid in a token is set aside beside what the step spends. A payment stays exact and the fee is gathered with it.
- When ETH is sent, enough ETH is left to send it. On Solana the rent an account keeps, and the one a payment of a token must be able to pay, are needed in full.
- A swap that pays its fee in the token the payment needs brings that much more.
- Between routes, the route cost and the network fee decide together when both are known. A balance that may fall short comes last.
- "At most 100 dollars, fees included" is a limit: the step becomes the largest one that fits with FloFi's fee, the least the routes guarantee, and the network fees with room (what
  is set aside of a token that pays them, twice the estimate where the coin does). When a cost is unknown the amount stays, and the chat says that the fees are on top. When nothing fits, nothing is proposed.

## The gasless defect

The record of a 0x Gasless swap is copied to `execution_attempts`, whose check accepts a closed list of states. The copy wrote the provider's own words: `SIGNING`, `SUBMITTED`, `ABANDONED`, `REFUSED`,
`FAILED`. PostgreSQL refused the first record, so the swap stopped with `JOURNAL_WRITE_FAILED` before it began. A second defect was behind it: the hash of a revert that was not final was
stored, and a later settlement with another hash was refused. A third was found in review: a swap the wallet sent itself after a declined gasless prompt was recorded as that prompt.

Each state now maps to the one the table has, and a hash is copied only when it is final. An unknown result stays unknown and is reconciled. No migration: the table was right.
`backend/gasless-swap-cloud.pg.test.ts` runs the whole life of a swap on PostgreSQL, in 9 tests. The first 8 were seen failing on the code before.
`server/zeroex-gasless/robinhood-gasless.test.ts` asserted two of the refused states in the copy, without a database. It now asserts the accepted ones, beside the provider's in the record.

## Reused

`selectGasMechanism`, the three token-paid mechanisms with their signing, authorization and reconciliation, `balanceSources`, `least`, `feeOnTopCapacity`, `/api/build-estimate`, `goalPrices`, the read RPCs,
the plan of UFA-004 with its reservation, and the Review.

## Acceptance

| Criterion | Test |
| --- | --- |
| 1 Enough of the coin | `domain/funding-plan.test.ts`, `domain/network-fees.test.ts` |
| 2 Paid in a stablecoin | The same two, for Circle, Kora and 0x |
| 3 No coin and no other way | The same, and `e2e/chat-agent.spec.ts` on desktop and mobile |
| 4 Several steps and costs | `domain/funding-plan.test.ts` |
| 5 Budget and net amount | `domain/funding-plan.test.ts`, `server/copilot-agent-typed.test.ts` |
| 6 Expired quote or changed cost | The Review of each mechanism, already covered by `gas-abstraction`, `user-funded` and the flow suites. A plan's estimate is never an input of an execution |
| 7 The gasless defect | `backend/gasless-swap-cloud.pg.test.ts` |

## Review

One round, on the diff before these fixes: `flofi-workflow` (10 findings, 1 high), `flofi-chat` (9) and `flofi-security` (4). Each was confirmed in the code first, and three were the same in two reports.

| What was wrong | Now |
| --- | --- |
| The amount left of a limit reached the model, though it can come from a balance | Marked as worked out from balances: masked in the transcript, the history and the next request |
| A payment of a token on Solana was called paid with 14 times too little SOL | The rent and what the account keeps are needed in full |
| Two steps could replace a step that came from a limit, and drop the limit | The limited step stays. Two steps are not taken when one cannot pay its network |
| A native swap after a declined gasless prompt was recorded as cancelled | The latest request is the state, and attempts are in the order they were asked |
| 0x was offered for a swap that buys ETH | Only a token for a token, and only "if your wallet allows it" |
| A swap could take its fee out of what the payment needs | That much more is brought, and a plan where a token falls short is not proposed |
| A limit counted a token-paid fee as the ordinary one, and was called a maximum | What is set aside is counted, and the line says "estimated" |
| A gas price that was late was said as a missing balance | Unknown, with its own words |
| "All of it, fees included" took the fees twice. A limit too small proposed the whole amount | Taken once. Nothing is proposed |
| The remembered estimate kept one language and any wallet | Both languages, and only those wallets |
| The signature count was too high, and four tests did not prove their title | A true minimum. The tests assert the exact case |

Base's posting cost got a margin and not a reading. `flofi-automations` and `flofi-infrastructure-ci` were not run: only status words and the coverage map changed there.

## Performance

One gas price read per network, shared by the process for 15 seconds and waited for 2 at most. The page waits 2.5 at most, while it reads the balances. No new database query and no new provider quote.
Working out a limit can ask for up to three sets of quotes. A bridge that becomes two steps reads the balances once more, from the ones kept for 30 seconds. The tools sent to the model have one field more in two of
them, so five size ceilings rose: by 50 characters on a lean start (web, Telegram) and by 200 with every capability open (web, Telegram, WhatsApp). Nothing was benchmarked.

## Limits

- The gas of a step is a typical figure, not measured against settled transactions. The simulation has the real one. What Base charges for posting to Ethereum is a margin of half the gas, which can be too little when
  Ethereum is busy.
- What is set aside for a fee paid in a token is not part of what a run reserves. A second plan could spend it first, and the step would then be refused when it is prepared.
- "At least" in the signatures is the case of a wallet that signs the steps of one network together. Another one asks more often.
- Telegram, MCP and the Developer API do not say the fees before the simulation. A limit with the fees inside is said there as an amount with the fees on top.
- A limit is worked out for a request of one step, and once: a later change of that step says that its fees are on top.
- Circle does not serve a step that runs alone. Kora does not serve a bridge, a pool or a deposit.
- The estimate that answers "how much in all?" before the simulation lives in the page for 10 minutes and for that exact plan.
- Whether a real model marks a limit as one was not measured. No live wallet, provider, model or settlement was exercised.

## Activation

None of its own. To pay fees in a token, the owner turns on what ADR-0010 already has: `FLOFI_CIRCLE_USDC_GAS`, `FLOFI_KORA_TOKEN_GAS`, `FLOFI_ZEROX_GASLESS`, with their providers.

## Handoff for UFA-006

`FundingPlan` has `ways` (what pays each step, in order), `fees` (each cost once, with its certainty) and the outcome `NO_GAS`. `InclusiveSpend` has the limit and the most it can take. `feeWay` answers for
any step without a read. UFA-007 can compare whole routes with `fees`. Today only balances that are enough alone are compared.
