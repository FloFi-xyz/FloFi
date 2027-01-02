# BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001

One pull request over `main` at `22b1d867` (#423), in two parts: a Solana bridge signed in Phantom is accepted with the checks Phantom adds (P01, KAN-158), and how a person's strategies really did (P02). No schema, variable, hosted setting or record was changed, and nothing was signed or sent.

## P01. Phantom on the Solana bridges

### What Phantom added

From the record of the run in KAN-158 (read-only, Relay):

| | Reviewed | Returned by Phantom |
| --- | --- | --- |
| Instructions | compute limit, compute price, deposit | the same three, two checks before the deposit, two after |
| Compute limit | 30,748 | 42,656 |
| Compute price | 50,000 | 50,000 |
| Network fee | 6,538 lamports | 7,133 lamports |

All four are instructions of Lighthouse (`L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95`), a program that only compares state and makes the transaction fail when it differs. They take 17 and 52 bytes before the deposit, 26 and 27 after. They move nothing and add no signer.

The record kept sizes, not bytes. A public mainnet deposit with the same 17-byte check was found and decoded (token account: no delegate). **The 52-byte one is inferred** (account info compared with a hash), because no public sample had it.

### What is accepted now

- Only Lighthouse, only its four read-only kinds FloFi decodes, only accounts the reviewed transaction already names, and around the deposit only on bridges. Everywhere else the place did not change, and Orca's and Meteora's policies were not touched.
- The payer, signers, recipient, amount, assets, deposit bytes, blockhash and lookup tables are the reviewed ones, byte for byte.
- The network fee has a ceiling in the Review: 15,000 lamports for Relay, 40,000 for Mayan, 55,000 for Mayan Swift, plus account rent. Above it, or with anything else changed, the transaction is refused before it is sent, and a new Review is asked for.
- The Review says that the wallet added checks and that the fee stayed within the limit.

### Going on from the step that stopped

#423 had the recovery, but it could not be found again: once the conversation was left, neither the status nor the saved run offered the Review. Now the answer about a stopped step has the Review action, and a run's page has **Continue in the chat**. A confirmed step is not repeated, one whose result is unknown is verified and never sent again, and the history is not changed.

Which steps are done is known only to the browser that ran them. So the run's page first asks which runs of that workflow were sent, archived ones too. If this browser does not know one of them, it says to go on in the browser where the workflow was started. If that cannot be read, it offers nothing.

Two gaps remain. Opened from **Recents** in another browser, a workflow still starts at its first step, as before this build: a new Review and signature are asked for, but nothing says that the step was already done. And a workflow reopened on a stopped EVM transfer does not announce it by itself; asked about it, it answers with the Review.

### Order of deployment

**Worker, then API, then web, each only when the one before is the only version running.** Any older process that follows a Mayan deposit, worker or API, judges the signed transaction by the old rule. It would mark a good deposit with Phantom's checks as divergent, and no later check repairs that record. Relay and Mayan Swift are not affected. If the services deploy by themselves on a merge, the API and the web have to be held first.

With an older API, the strategies panel says that it could not be read, and the run's page does not offer to continue. To go back: web, API, worker, after open Mayan deposits are reconciled.

## P02. How strategies did

A strategy is an automation that acts, with the ones it replaced or was started again from. Nothing new is stored: its executions are read from the approvals, workflow runs, automatic executions and records that exist.

| Where | What |
| --- | --- |
| Agents | One panel: each strategy is a row that opens on its figures and its evolution |
| Portfolio | One line with all of them together. It adds nothing to the totals |
| Chat | "How did my ETH strategy do?", "Compare my two strategies": a card with the same rows. The model only sends the request; it gets no name and no figure |

### Method

- **Attribution.** Automatic executions of the strategy, and runs bound to an approval of it, of the owner's wallet. Most swaps keep no such binding. Their run is the owner's run of exactly the approved workflow, begun after that approval and before the next approval of the same workflow, whoever asked for it, and only up to the first that settled. A run named by two strategies is counted in neither, and that is said.
- **Status** is what FloFi already settled of each date. What was sent and has no final answer is pending, never "not carried out".
- **Money put in** is what the strategy did not already hold. A bridge, or a step that spends what the one before brought, is not new money.
- **Value** uses the last CoinGecko daily close. A dollar stablecoin is one dollar. A missing day stays open.
- **Costs.** The network fee comes off the result. FloFi's fee, the bridge's cost and the difference from the quote are already in the amounts, so they are shown and not taken off again.
- **Return** is the net result over the money put in, and over the time the money was in (modified Dietz). The second one puts strategies in order. Neither is turned into a yearly rate.
- **Comparison.** The same dollars on the same days in Bitcoin, and the existing backtest of the strategy's own plan. The backtest is shown only for a recurring purchase with dollars, once a day at most, that is running, was never changed or paused, and has nothing missing.

### Measured, and not

| Measured | Counted, not measured |
| --- | --- |
| Swaps, bridges and deposits, alone or in a plan | Plans that pay, borrow, repay or provide liquidity |
| Realized and unrealized result | Interest of a deposit: its principal alone is counted, so the strategy reads as partial |
| Network, FloFi, bridge and quote costs, when the record has them | Network fee of a Bitcoin conversion, which its record does not have: said as unknown |
| Completed, pending, partial, failed, cancelled and not carried out | An execution whose record does not prove both amounts |
| The price of ETH, SOL, BTC and tokens of the market networks | The SOL that Solana holds for a new account |
| | Assets without a close, and closes older than 92 days. A network fee without a price is said beside the result |

What was bought is counted even if it was moved later: the layer does not read the wallet.

### Limits

- In one read: forty strategies, 120 dates of each automation and 2,000 in all, the latest 200 runs, and six wallets. What is left out is said.
- There is no question about a period: a result is since the strategy began.
- Telegram and WhatsApp answer with a link to Agents. MCP and the Developer API do not offer it: a gap, out of this scope.

### Two retention periods for the owner to decide

They exist today, and this build does not change them.

| What is deleted | After | What it does to a strategy |
| --- | --- | --- |
| The link between an automation and the one it replaced | 90 days | They become two strategies. The older one reads as ended |
| The approval of an execution | 30 days | A swap without a binding can no longer be attributed: its date leaves the figures, and the strategy says that older executions are not included |

To keep a strategy whole for longer, only those rows would have to be kept for 400 days, as the dates themselves are. It needs no new table or column. It is a privacy decision, so it was not taken here.

## Configuration and migration

None. The prices come from the CoinGecko key that already serves the charts; without it there is no current value, and that is said.

## Checked

| What | How |
| --- | --- |
| The Phantom case, and what is refused around it: another program, an unknown kind or account, one changed byte of the deposit, a fee above the ceiling | Unit tests over the #423 fixtures, and the browser spec of the bridges (closed replay) |
| What ran of a workflow, archived or not, for its own wallet only | PostgreSQL |
| Recurring purchases, several money flows, real costs, a bridge inside a plan, partial, failed, cancelled and missed dates, no history, two strategies, two owners, a run claimed twice, deleted approvals, more runs than one read opens | PostgreSQL, with invented records |
| The arithmetic, and a missing price | Unit tests with figures worked out by hand |
| Chat: the request, what "it" and "the second" mean, a reload, another account, a wallet left unread, and that no figure reaches the model | Scripted model |

Not checked: a real Phantom signature, a live model choosing this tool, live prices, production data. The panel was looked at on desktop and mobile, light and dark, before the last review corrections; those were checked by tests only.

## To test next

1. KAN-158: open the saved run, **Continue in the chat**, review the bridge and sign in Phantom. Step 1 must not be asked for again.
2. A Mayan bridge signed in Phantom.
3. In the chat, in Portuguese and English: "Qual foi o desempenho da minha estratégia de ETH?" and "Compare minhas duas estratégias".
4. Agents and Portfolio on a phone, with a strategy that has at least two purchases.
