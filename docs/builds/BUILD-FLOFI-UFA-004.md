# BUILD-FLOFI-UFA-004: Cross-chain Funding Engine

Base `c3ddc225` (PR #389). P01 to P07 only. No schema, dependency, environment variable, fee, permission, custody, contract or rollout change.

## Status

| Part | State | Where |
| --- | --- | --- |
| P01 Funding context | Done | `fundingSpend` and `fundingPlaces` in `domain/funding-plan.ts`, over `balanceSources` and `least` |
| P02 Planner | Done | `fundSpend`: the balance where the step runs, a swap there, a bridge, a bridge that converts, or several of them |
| P03 Routes and precision | Done | The live quote the cards already use. A payment is a net amount, a purchase or a bridge is a budget |
| P04 Workflow | Done | One `ADD_SEQUENCE` with an exact last amount, run by the workflow runs FloFi has |
| P05 Reservation and recovery | Done | `workflow-runs/funding-reservation.ts`, inside the transaction that creates the run |
| P06 Chat | Done | The plan, its action and its progress in the web chat. Telegram, MCP and the Developer API are unchanged |
| P07 Acceptance | Done | See the table below |

## What a request does now

1. The model writes the same call as before. The engine makes its one step, or asks what is missing.
2. When the balance that step leaves from covers it, nothing changes.
3. When it does not, the planner looks at the other balances of the wallets connected here, quotes the routes and puts the plan in the place of that step before anyone sees it.
4. The chat shows where the money comes from, what arrives, what the routes cost, how many signatures at least and which coin is missing for network fees.
5. **Run workflow** creates one workflow run, which holds the balances. Each step has its own simulation, Review and signature on the approval page. The chat shows how far it is.

| Goal | Rule |
| --- | --- |
| Send, deposit | What is missing comes to the network of the step. Each leg is sized so that the least its quote guarantees covers its part, FloFi's fee included. The step itself stays as it was asked |
| Swap, bridge | Each balance goes straight to what is wanted. Together they spend exactly what was asked |
| Dollars with no token said | Which balance the others join is a button, never taken. For a purchase, which network it arrives on |
| Several networks could receive it | The same question |
| Enough in all and no route | That, with the balances. Nothing is proposed |
| Not enough in all, or not read | The step as it was asked, with what is available or that it was not read. A question that several balances could have settled gets the answer it had before |
| "Make it 400" after a plan | It is about the payment. The other steps stay, and the chat says so |
| "Cancel that" after a plan | The payment and the steps that complete it leave together |
| The change of a plan whose parts share one amount | Which part is asked |

## The defect this had to solve first

A step that follows a delivery of its own token spends the smaller of its amount and that delivery. With 300 USDC on Base and 200 coming from Solana, a payment of 500 would have
sent 200, with no error. The last step of a funding plan now has its amount locked, with the `lockedParameters` the workflow format already had. A locked amount is never reduced,
it stays locked through edits, and it is simulated and signed only after the steps before it settled.

## Rules

- A source is a balance of a wallet connected here, by its `least`: nothing reserved, in transit, frozen, protected, unread or unsettled.
- A deposit on Solana is not planned: it runs through its own flow and no run can hold it.
- It holds the same issuer's token as the one that is needed. For a verified dollar token, another verified dollar token will do. Anything else would be selling something the person did not say to sell.
- DeFi positions, Cloak and automation wallets are never touched.
- One balance that is enough alone is taken before several, by the lowest route cost. Otherwise the largest first, four at most.
- A route FloFi cannot run is not a route. A provider the person chose is not joined by others.
- The amounts FloFi worked out from the balances are told to no model.

## Routes

| Leg | Networks | Provider |
| --- | --- | --- |
| Swap on the same network | Ethereum, Base, Arbitrum One, Robinhood Chain, Solana | The swap FloFi has on each |
| Bridge of the same token | The certified Router pairs, asked first | Across, LI.FI |
| Any other bridge, also with a conversion | Between those five | The universal Router: Relay and the others it can execute |

What a plan can use on a given day is what those providers quote as executable then.

## Reservation, concurrency and recovery

| Case | What happens |
| --- | --- |
| Two plans want the same money | Every run creation takes one lock per wallet. The plan is checked against the chain's balances and all other open work in that transaction. One gets a run. The other gets none, and its approval ends |
| What a bridge will bring | The check counts what it sends less the slippage it accepts, never what it sends |
| The same link in two tabs | A refused claim ends the approval only while it has no run, decided under that row's lock. An approval that ended makes no run |
| The balances changed or were not read | No run, and the reason |
| A step fails | The later ones never start. What it held is free once the failure is known. The money is in the person's own wallets |
| A result is unknown | The run waits and observes. Nothing is sent again, the next step does not start and the hold stays |
| A quote expired | Each step is quoted again at its own Review. The plan is not executed from its first quotes |
| The payment finds less than it needs | Its Review refuses it. Nothing is paid in part |
| The page is closed | The run is on the server. The chat follows it by its id |
| The same plan is pressed again | The server decides from the run's own record. It starts anew only when nothing of it was done nor may have been. An earlier approval without a run is ended first. A wallet whose sign-in ended proves nothing, and the button stays away |
| The plan is repeated by an automation | Refused. Which balances complete a payment is worked out from what the wallets hold that day |

The hold is the run itself, which `commitments.ts` already counted for every surface. Release follows the states runs already had.

## Reused

`FinancialIntent`, `balanceSources`, `assetIdentity`, the exact command grammar, `editorReducer`, `workflowSequence`, `/api/build-estimate` with the Routers behind it, the Editor's approval handoff,
workflow runs with their runner, worker and approval page, `commitments.ts`, `wallet-holds.ts`, the wallet portfolio reader and the plan card.

## Acceptance

| Criterion | Test |
| --- | --- |
| 1 Direct, 2 networks, 3 swap and bridge, 4 wallets, 5 no route, 6 reserved or unavailable | `domain/funding-plan.test.ts` |
| 6 reserved, 7 concurrency, 8 bridge failure, 10 unknown result | `workflow-runs/funding-reservation.pg.test.ts`, with the brief's 300 + 250 for 500 |
| 7 the same plan twice | `editor/approval.test.ts`, `components/funding-run-action.test.tsx` |
| 9 expired quote | The Review of each flow, already covered by its own suites. The plan's quotes are never an input of an execution |
| 11 what existed | The existing suites, unchanged |
| The chat, desktop and mobile | `e2e/chat-agent.spec.ts` |

## Performance

A request costs no read when the portfolio was read for the same message or in the last 30 seconds. Otherwise one that a balance covers costs one read of the balances, kept for 30 seconds and waited for 5 at most. One that is not
covered costs one portfolio snapshot, waited for 10 seconds at most, and, for each leg, one to three quotes with a limit of 12 seconds in all.
A plan's claim reads the balances of its wallets once, before the lock, and FloFi's records twice. Every other run creation has one more statement per wallet. Nothing was benchmarked.

## Limits

- One EVM and one Solana wallet per plan, the ones connected here: a workflow run binds one of each.
- A coin other than dollars is never sold to complete a payment. The chat says that the balance is short.
- Only a request that is the first of its conversation's workflow is completed. One that goes on with a plan is not.
- FloFi's fee is counted on top of a payment also where a run does not charge it, so a little can be left on the network of the payment.
- The reservation covers what FloFi's records see. A single step signed elsewhere, or outside FloFi, can still spend the money. The next step then stops at its Review.
- A plan that is changed is not worked out again: the other steps stay as they were, and the run refuses one the balances do not cover. Asking again makes a new one.
- While a plan is being quoted (12 seconds at most) the chat has no stop button for a single request, as with any other read.
- When a bridge delivers less than its quote said, the payment waits for the balance to be completed. FloFi does not replan it by itself.
- The plan runs on the approval page, unless every step can be grouped in one wallet request, which then happens in the chat.
- Telegram still says that no single balance covers the request.
- No live wallet, provider, model or settlement was exercised.

## Activation

None of its own. It is offered where the agent, portfolio reads and workflow runs (`FLOFI_WORKFLOW_RUNS`) are on, to a person with a FloFi account. Without workflow runs it stays off, because nothing would
hold the balances.

## Handoff for UFA-005

`FundingPlan` has each leg with its amount, provider, expected and guaranteed output, the cost of the routes in the needed token, and `withoutGas`: the networks where a step runs and the wallet has none of the
coin that pays it. Network fees are known only at each step's simulation, and FloFi's fee is a reserve on top of a payment. UFA-005 can price both before the plan is chosen, let the planner prefer a source whose
network the person can pay, and use the gas abstraction that is there where it is proven.

## Review

One round, read-only: workflow, security and chat. Confirmed in code and fixed:

| Finding | Fix |
| --- | --- |
| A wallet sign-in that ended read as "no run", so a completed payment could be offered again | The button comes back only when the server says that nothing was done, and the server checks again at the start |
| A run whose wallet never answered counted as nothing done | It counts as a doubt, and a doubt is a no |
| "Make it 400" and "cancel that" changed the bridge and not the payment | See the table above |
| A step known to be uncovered was proposed where FloFi used to say so | The earlier answer is kept for that request |
| The check counted what a bridge sends plus two percent | What it guarantees |
| A refused claim could end the approval of a run made in another tab | Decided under the row's lock |
| Amounts of a typed command's plan were not marked as private | Marked as in every other path |
| A Solana swap and the payment it completes shared one signing request | The payment is signed after the swap settled |
| A deposit on Solana was planned and could not run | Not planned |
| A plan whose last part was a swap was dropped | Swaps go first |
| An exact command was not completed, or got silence when no route was found | It takes the same path |
| "Review workflow" led nowhere for a plan | The plan offers its own action |

Not taken: the browser's record of started runs is not split by account. It holds opaque ids, and the server answers each one only to the account and wallets it belongs to.
