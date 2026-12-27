# BUILD-FLOFI-UFA-003: Universal Financial Intent Compiler

Base `dfc174cf` (PR #388). P01 to P07 only. No schema, dependency, environment variable, fee, permission, custody or rollout change.

## Status

| Part | State | Where |
| --- | --- | --- |
| P01 Financial intent | Done | `FinancialIntent` in `domain/financial-intent.ts`, read from the open request by `financialIntentOf`. Token amount, value in dollars and share are three kinds |
| P02 UFA-001 and UFA-002 | Done | `balanceSources` and `least` decide what fits. Held, in transit and unknown amounts are never counted |
| P03 No network needed | Done | `resolveSource`: one place that covers it is used and said, several are asked |
| P04 One source | Done | The request then takes the planner it always had. What needs several sources is said, and kept as `FundingNeed` |
| P05 Agent | Done | `share.kind: "USD"` on new steps and goals. No new tool, agent or phrase list for understanding |
| P06 Surfaces | Done | Web chat and Telegram, from the request to Simulate and Review. The others are listed below |
| P07 Acceptance | Done | `financial-intent.test.ts`, the Telegram suite and one browser journey |

## What a request does now

1. The model writes the same workflow call as before. What nobody said stays empty. Dollars go in as dollars.
2. The engine validates it. A complete request goes on as it always did, and no balance is read.
3. When it would ask for the network, the token or how much dollars are, the surface reads the portfolio once.

| Found | Answer |
| --- | --- |
| One place covers it | The proposal, with "From: USDC · Base" and, for dollars of a token they named, "US$ 20 ≈ 20 USDC" |
| Dollars, and no token was said | Which balance, also when only one covers it: a dollar token first, any other when there is none |
| Several do | Which balance, with only those as buttons |
| Only several together | That no single balance covers it. Nothing is composed |
| Another wallet of theirs has it | That it is not connected here |
| Not enough | That, with what is available after FloFi's fee |
| It is there but cannot pay this here (another network, kind of address or precision) | The question that was open. It is not called a small balance |
| Something was not read or is not settled | The question that was open, and that the balance was not checked. When one place already covers it, that one, and that the others were not checked |

A goal such as "50 USDC of SOL on Solana" with USDC on Base becomes the bridge FloFi already composes. A deposit with no network named is
made where the money is, in the protocol that was named; on Solana the protocol is still asked.

## Rules

- A value in dollars becomes an amount only at the snapshot's observed price, in integers, rounded down. It is never read as that many USDC.
  "$50 USDC" is fifty USDC.
- Dollars name no coin (KAN-108). A token the model wrote and the person did not is dropped, and the balance is theirs to press.
- A figure in dollars must be one the person said. One the model made up is asked, and no balance is read for it.
- After "another amount?" a bare figure is dollars again, "0.01 ETH" is ETH, and the 25% to Max buttons are not shown, because they write tokens.
- A token is known by its contract in the registry. The network must have the operation, the other token of a swap, and the recipient's kind of address.
- A network, token, wallet or protocol that was said is never changed for one with a better balance.
- FloFi's fee is counted on top of what a payment sends. The network fee stays with Simulate and Review.
- A step already in the plan that touches the token turns the lookup off, because today's balance does not say what will be left.

## Privacy and authority

- The reads are the ones each surface had: the web page's own, and Telegram's under its grant, whose tag goes with every answer that shows a balance.
- The model hears that FloFi asked, never what it found. It can later see the plan the person has, with its network and amount, as before.
- Nothing is approved, signed, reserved or sent. Every balance is checked again by Simulate, Review and the wallet.

## Reused

The workflow intent and its parser, the agent's tools and provenance checks, the planners, the goal planner, the capability catalogue, Wallet
Context, Portfolio Snapshot, `balanceSources`, `shortcutAnswer`, `platformFeeAmount` and the chat's own question and buttons.

## Surfaces

| Surface | Change |
| --- | --- |
| Web chat | Resolves the source with the connected wallets |
| Telegram | Same, with the wallets of the portfolio grant, bound to the wallet when only one has it, also when the request is completed a message later. A change of token or network ends that. Without the grant it asks as before |
| Canvas | None. Its cards take exact values and it gets the same proposal |
| WhatsApp, MCP, Developer API | None. They read no balance for a request, and no permission was widened |

## Performance

A complete request makes no extra read. Any other makes one portfolio read, the one the Portfolio page uses with its cache of 30 seconds, in place
of a turn of questions. It also saves the second model call that used to word the question. The model's instructions stayed inside their size limits. Nothing was benchmarked.

## Limits

- A request of several steps still asks for the network of each step, and for the amount of a step in dollars.
- With an explicit network, token and amount, a short balance is still found by Simulate, not in the chat.
- Dollars only. Other currencies are asked as before.
- A token without a price cannot answer for a value in dollars.
- "Part of my funds" and "sell my ETH" still ask how much and for what: those are the person's decisions.
- What a live model understands was not measured. The tests script its calls.

## Review

One round: chat, channels and security. Fixed, each with a test: token figures and shares read as dollars after a dollar question, a change of
value that kept the old one, "not enough balance" for money that was only on another network, a bridge that started where it ended, wallets left out of the
read, a named protocol dropped when the goal also says for whom, and the Telegram wallet binding. Kept as it was: one place that covers the request is used
although another network was not read. It is certain money, it is named on the proposal, and the proposal says the others were not checked.

## Activation

None. It follows the agent and the portfolio reads where they are already on.

## Handoff for UFA-004

`resolveSource` returns DISTRIBUTED with a `FundingNeed`: the goal, the amount as tokens or dollars, the destination, and every source with its
wallet, network, asset key, decimals and `least` in base units, plus `signsHere`. It reaches the surface as `reply.funding` and is neither stored
nor sent to a model. It is no plan: it has no route, fee, order or reservation. The request stays open as a draft, so a funding plan can complete it.
UFA-004 must read every source again, count the cost of moving each one, keep two plans from claiming the same source, and ask for each signature.
