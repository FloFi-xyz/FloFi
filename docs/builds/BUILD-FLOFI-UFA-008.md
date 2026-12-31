# BUILD-FLOFI-UFA-008 — Universal DeFi Execution

Base `90d0ea55` (merge of #416). The change is for V2 Web, Chat and Canvas, on public mainnet. No migration, dependency, network, protocol, vendor, fee, custody, automatic signing, activation or CI change. CircleCI certifies the PR revision, and only the owner merges.

## P00: base and scope

- Main was certified before work started: 24 of 24 statuses of `90d0ea55` succeeded, and Railway API, worker and Vercel were deployed from the same SHA.
- UFA-001 to 007, #414 and #416 were read. What they already did was reused and not rebuilt.
- CodeGraph is not installed in the repository or in the environment. The impact report of `agent_guard.py` and direct search took its place.

| Gap checked on the base | Result |
| --- | --- |
| A deposit without a place was asked "which network" and "which protocol" | Confirmed. Closed in P01 |
| `funding-plan.ts` left Solana deposits out | Confirmed, and out of date: runs already execute `kamino-lending` and `jupiter-lend` as steps their owner signs. Closed in P02 |
| Repayment was never funded from another balance | Confirmed. Closed in P03 |
| Borrow, repay and withdraw did not look at the positions of the person before asking where | Confirmed. Closed in P03 |
| A rebalance left what is on another network undone | Confirmed. Closed in P04, one press for each bridge |
| Ranking of routes, fee readiness, reservation, terms and recovery | Already there (UFA-004 to 007). Reused |

## What was integrated

| Part | Where | What it does |
| --- | --- | --- |
| P01 | `domain/deposit-choice.ts` | "Put 100 USDC to earn" compares the markets FloFi can execute, each with its whole way of being paid for |
| P02 | `domain/funding-plan.ts`, `editor/workflow-strategy.ts` | Kamino Lend and Jupiter Lend deposits are paid by local balance, a conversion, a bridge, or several balances |
| P03 | `domain/lending-choice.ts`, `domain/funding-plan.ts` | The debt, deposit or collateral comes from the person's own positions. A repayment can be funded |
| P04 | `domain/pool-choice.ts`, `domain/rebalance-crossing.ts` | Liquidity goes to the network that has both tokens. A rebalance offers the bridges it still needs |
| P05 | `domain/copilot-conversation.ts`, `components/copilot-ai.tsx` | The answers above fill the same draft the person would have filled. There is no new screen and no new tool |

### P01: how a deposit is chosen

1. **Filter.** Exact asset by contract, a market of the Action Registry, a wallet that signs there, a rate read in the last five minutes, room under the deposit cap for this amount, enough liquidity to pay the deposit back, and no unusual rate. A wallet whose Kamino account FloFi cannot tell apart, or only shows, is not sent to Kamino. DefiLlama rows and any market FloFi cannot execute never enter.
2. **Way.** `fundSpend` gives each market its funding, its fees and its reserves. A market whose fee cannot be paid is out.
3. **Compare.** The six UFA-007 profiles run on the net result over the time stated: yield less known entry and exit costs, FloFi's own fee among them at its most (0.80% of the deposit, taken out of it), bridge time, signatures and fee readiness. There is no second policy.
4. **Time.** A time that was said is used. Without one, every day from 30 to 365 is compared. The same winner on all of them is chosen, with the days that pay its costs back. Otherwise one question is asked, how long, with the day on which the answer changes.

What the person named (network, protocol, balance, amount) is never replaced. A cost nobody could read, such as the gas price of a network, leaves its market out: nothing is guessed to be cheap. When no market is left, FloFi asks as it did before. The rate is called today's and variable, and nothing promises it. Rent of Solana accounts opened by a deposit counts as a cost, because FloFi has no step that takes it back.

### P03: borrow, repay, withdraw

- **Borrow** looks only at positions that already hold collateral. The debt with the new loan has to stay at half of what liquidates the position, the margin every Review asks (health factor 2.0), and the market has to lend now and have the amount. The portfolio reads that limit only where a debt exists. For a first loan the choice refuses only what half of the whole collateral could never back, says the limit was not read, and leaves it to the simulation. No collateral is moved or opened.
- **Repay** finds the debt of that exact asset. The exact amount is funded like a payment, and never when it is more than the debt, or all of it on Aave: that is said with the debt, before any money moves. Repay-all needs only what the protocol can take now. When the wallet lacks it, it is funded up to the ceiling the person agreed to and stays a repay-all, so interest that grows meanwhile is inside it. What is not used stays in the wallet.
- **Withdraw** reads the real position. Nothing funds it.
- Several debts, deposits or positions lead to one question with the places. None leads to a sentence that says so, except where a protocol was not read, a position was liquidated, or FloFi only shows it: then nothing is claimed.

### P04: liquidity and rebalance

- A pair, its range and its amounts stay as they were said. A stablecoin deposit is never turned into liquidity.
- Swaps inside one network come first. For what is left, up to three buttons each allow one bridge, written in the exact grammar of the chat with BEST. Each has its own quote, Review and signature.
- Deposits, debts, pools, collateral and the coin kept for fees never leave. The answer says what stays undone and how far from the target it is.

## Matrix

"Funded" means from another balance or network, in one Workflow Run. *Before* is main at `90d0ea55`.

| Action | Protocol · network | Before | Now | Still blocked, and why |
| --- | --- | --- | --- | --- |
| Supply | Aave V3 · Ethereum, Base, Arbitrum One | Local and funded, once the place was named | Place compared, local and funded | Nothing known |
| Supply | Kamino Lend · Solana | Local only, place asked | Place compared, local and funded | The deposit is signed by its owner in its own step. No automatic Solana signature |
| Supply | Jupiter Lend Earn · Solana | Local only, place asked | Place compared, local and funded | Same as Kamino |
| Borrow | Aave V3 · Ethereum, Base, Arbitrum One | Place asked | Taken from the collateral, compared when several fit and have a known limit | Never opens or moves collateral. First loans are not compared, because their limit is not read |
| Borrow | Kamino Lend · Solana | Place asked | Same | Same |
| Borrow | Jupiter Lend vaults · Solana | Place asked | Found from the position | The vault's loan rate is not read by the yield service, so with another position that fits it is asked about |
| Repay, exact | Aave V3 | Local, place asked | Debt found, local and funded | Aave repayment stays partial: there is no repay-all step |
| Repay, exact | Kamino, Jupiter Lend | Local, place asked | Debt found, local and funded | Nothing known |
| Repay all | Kamino, Jupiter Lend | Local with a ceiling | Debt found, local and funded up to that ceiling | A debt that outgrows the ceiling is not paid whole, and that is said after it lands |
| Withdraw | Aave V3, Kamino, Jupiter Lend | Place asked | Deposit found | Not funded, by design |
| Add liquidity | Registered pools of Uniswap v3, Orca, Raydium, Meteora | Network asked | Network with both tokens is taken | Two tokens are not funded together: no validated composition covers both |
| Withdraw, collect, close liquidity | Same | Works | Reused, unchanged | Nothing changed |
| Rebalance | Swaps inside one network | Works | Reused, unchanged | Nothing changed |
| Rebalance | Between networks | Said to be left over | Up to three bridges, one press each | Not one run: each is reviewed alone. A symbol that does not name one contract is left out |
| Any of these | DefiLlama markets | Research | Research | Not executable by FloFi |

Modalities: Chat V2 has all of the above. Canvas shows and runs the same steps, and a funded plan with a Solana deposit or repayment is the same Workflow Run from both. Telegram, WhatsApp, MCP, the Developer API and automations did not change.

## P05: continuity and authority

- A choice becomes an ordinary proposal. Review, simulation, `AuthorizationTerms`, the reservation of balances and coins, reconciliation and #416 stay as they are. On the server only three things changed: the wording and one field of the Web agent, the deposit room of a Kamino reserve in the yield read, and a mark on the lending positions FloFi only shows, Aave accounts in E-mode among them.
- Nothing is chosen again inside an authorized run. A material change still needs a new Review.
- The model states the goal. It receives no balance, no size of a position and no amount worked out from them, and there is no extra model call. As before this build, it later reads the plan FloFi proposed, so it knows the network and protocol of the step, which for a debt or a deposit found here is where that position is. This is the rule UFA-003 set for the source of a payment, and the owner may want to narrow it. FloFi's own answer enters the history masked, as UFA-003 does.
- Chat catalogue: this is a way of filling `propose_workflow_steps`, so there is no new row. It gained `horizonDays` (1 to 3,650 days), on the web only. `plan_workflow_for_goal` has no such field, so there the time is asked when it matters. The ceilings of the prompt were not raised.

## Performance

These are bounds the tests assert, not production measurements.

- The markets are read once, by their ids, together with the balances. A question that comes out of the comparison is not worked out again.
- No quote where a balance already covers the deposit, and none for a market that pays no more than one already covered at a lower cost.
- At most three markets are quoted, in one UFA-007 session: 12 s, 24 distinct quotes, three at a time, each once. The plan shown reuses those quotes.
- No polling, cache, service or infrastructure was added. Reading rates and balances calls the same endpoints as before. Their latency was not measured.

## P06: evidence

| Case of the brief | Test |
| --- | --- |
| 100 USDC to earn | `deposit-choice.test.ts`, `chat-agent.spec.ts` |
| Higher rate that does not pay its cost in time | `deposit-choice.test.ts` |
| EVM and Solana deposit, local and funded | `deposit-choice.test.ts`, `funding-plan.test.ts`, `funding-reservation.pg.test.ts` |
| Borrow, repay, withdraw | `lending-choice.test.ts`, `funding-reservation.pg.test.ts` |
| Liquidity, rebalance between networks | `lending-choice.test.ts`, `rebalance-crossing.test.ts` |
| Research market, expired quote, held balance, missing route, explicit choice | `deposit-choice.test.ts`, `funding-reservation.pg.test.ts` |
| Chat and Canvas | `chat-agent.spec.ts` reads the canonical workflow the chat wrote, desktop and phone |

## Review

One round, three specialists in parallel on commit `714c772f`: flofi-workflow (9 findings), flofi-security (5) and flofi-lending (10). Each then checked the fixes for its own findings on `3a7ac90a`. That check found a SOL debt that was not recognised, Aave accounts in E-mode and a sentence about an unread limit, fixed afterwards and tested, but not read again by a reviewer. No finding was critical, and none let an unsafe transaction be signed. All were confirmed in the code first, and each fix has a test unless it says otherwise.

| Finding | Severity | Result |
| --- | --- | --- |
| "All" or "half" of a Solana debt or deposit put a figure of the position in what the model reads next | High. On main too, when the protocol was named | Fixed for both, and for plans of several steps |
| Limit of another wallet of the account used for this one | Medium | Fixed |
| Limit never read without a debt, and the record said only Solana | Medium | Fixed as P03 says |
| A Jupiter vault without debt could be taken for the other vault | Medium | Fixed |
| Money could be bridged for a repayment above the debt, or to a position FloFi only shows (Kamino elevation groups and other types, Aave in E-mode) | Medium | Fixed |
| Repay-all asked for the ceiling when less was enough | Medium | Fixed |
| Two positions with the same button | Medium | Fixed. The same cost is now asked about |
| A sentence typed like the bridge button did not reach the model | Medium | Fixed. Only a press is masked |
| Room of a Kamino reserve and rent of a second kind of Kamino account | Medium | Fixed |
| "No debt" said after a partial read | Medium | Fixed |
| A question FloFi asked was worked out twice | Medium | Fixed. The rule has a unit test, the loop of the page has none |
| The network the money is on was lost when a compared plan expired | Medium | Fixed. No test covers the expiry |
| Closed loan market, contradictory sentences, a third market over time, rent for a guest, this record | Low | Fixed |

The limit of three reviewers left infrastructure, wallet execution, privacy, chat, automations, protocol integrations, bridge, swap, liquidity and frontend without a specialist of their own. Their suites run in CI.

## Validation

Local runs, on fixtures and loopback only. They do not certify.

- Unit, on `3a7ac90a`: 7,172 tests of `src/domain` passed, and 10,791 of components, state, editor, engine, server, channels, platform, automations, workflow runs, evaluation, MCP and lib. Two files failed there because they need a remote server and a live model (`cloud-parity.remote`, `copilot-live.live`). Under load two tests of the language corpus went past their 5 s limit, so these runs used 20 s. The files changed after it were run again and passed.
- PostgreSQL 16, disposable: 97 tests of six suites passed: funding reservation, confirmation, editor and single card runs, and automated deposits. The new cases take a bridge and then a Kamino deposit, a Jupiter Lend deposit and a Kamino repayment through one run: order, holds, an unknown result, a failure, a second plan for the same money and the rent of an account.
- Browser, production build: the 37 journeys of `chat-agent.spec.ts` were run. The new one was adjusted after that run and passed with the three UFA journeys on the last build. It covers desktop and phone. The deployment under test reads no gas price, so the test supplies one.
- Type check, lint, `agent_guard.py check` and the credential scan passed. The ceilings of the prompt hold.
- The look at the page found a real error: the cost of a deposit left FloFi's own fee out. It is in the cost, the payback time and the tests now. It is the same for every market, so it changes no choice.


## Limits

- The search is bounded. Three markets quoted and a partial answer never prove the best of all, and the answer says when some were not compared.
- Only the first step of a request is compared. "Half of my USDC" and a value in dollars with no token named go on as before.
- A deposit's rate changes after it is made. Break-even uses today's.
- The borrow factor of a Kamino reserve and the borrow caps of a market are not in the comparison. The simulation has them.
- A second Kamino account that is empty leaves no trace in the portfolio. A deposit there can be prepared and then refused by the simulation as ambiguous, after a bridge ran.
- A guest without Workflow Runs is not told the account rent of a first Solana deposit before the simulation.
- Not exercised: a live model, a real wallet, a provider, a settlement, staging and production.
