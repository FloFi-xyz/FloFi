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

1. **Filter.** Exact asset by contract, a market of the Action Registry, a wallet that signs there, a rate read in the last five minutes, no cap reached, enough liquidity to pay the deposit back, and no unusual rate. DefiLlama rows and any market FloFi cannot execute never enter.
2. **Way.** `fundSpend` gives each market its funding, its fees and its reserves. A market whose fee cannot be paid is out.
3. **Compare.** The six UFA-007 profiles run on the net result over the time stated: yield less known entry and exit costs, bridge time, signatures and fee readiness. There is no second policy.
4. **Time.** A time that was said is used. Without one, every day from 30 to 365 is compared. The same winner on all of them is chosen, with the days that pay its costs back. Otherwise one question is asked, how long, with the day on which the answer changes.

What the person named (network, protocol, balance, amount) is never replaced. The rate is called today's and variable, and nothing promises it. Rent of Solana accounts opened by a deposit counts as a cost, because FloFi has no step that takes it back.

### P03: borrow, repay, withdraw

- **Borrow** looks only at positions that already hold collateral. The debt with the new loan has to stay at half of what liquidates the position, the margin every Review asks (health factor 2.0), and the market needs the liquidity. No collateral is moved or opened.
- **Repay** finds the debt of that exact asset. The exact amount is funded like a payment. Repay-all is funded up to the ceiling the person agreed to and stays a repay-all, so interest that grows meanwhile is inside it. What is not used stays in the wallet.
- **Withdraw** reads the real position. Nothing funds it.
- Several debts, deposits or positions lead to one question with the places. None leads to a sentence that says so.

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
| Borrow | Aave V3 · Ethereum, Base, Arbitrum One | Place asked | Taken from the collateral, compared when several fit | Never opens or moves collateral |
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

- A choice becomes an ordinary proposal. Review, simulation, `AuthorizationTerms`, the reservation of balances and coins, reconciliation and #416 stay as they are. No server module changed except the wording and one field of the Web agent.
- Nothing is chosen again inside an authorized run. A material change still needs a new Review.
- The model states the goal. It receives no balance, position, market choice, or amount worked out from them, and there is no extra model call. FloFi's own answer enters the history masked, as UFA-003 does.
- Chat catalogue: this is a way of filling `propose_workflow_steps`, so there is no new row. It gained `horizonDays` (1 to 3,650 days), on the web only. `plan_workflow_for_goal` has no such field, so there the time is asked when it matters. The ceilings of the prompt were not raised.

## Performance

These are bounds the tests assert, not production measurements.

- The markets are read once, by their ids, together with the balances.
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

<!-- VALIDATION -->

## Limits

- The search is bounded. Three markets quoted and a partial answer never prove the best of all, and the answer says when some were not compared.
- Only the first step of a request is compared. "Half of my USDC" and a value in dollars with no token named go on as before.
- A deposit's rate changes after it is made. Break-even uses today's.
- The liquidation limit of a Solana position without debt is not always read. Such a position is used only when it is the only one, and the simulation checks it.
- Not exercised: a live model, a real wallet, a provider, a settlement, staging and production.
