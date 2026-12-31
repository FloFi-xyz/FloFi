# Position Guardian

A Guardian watches the positions and assets of one wallet, one by one, tells their owner when something they named happens, and can prepare a
workflow for it. Built on [DEFI-INTELLIGENCE.md](DEFI-INTELLIGENCE.md). Build record:
[BUILD-FLOFI-POSITION-GUARDIAN-001](../builds/BUILD-FLOFI-POSITION-GUARDIAN-001.md). Paths are relative to `apps/reference-dapp/src`.

It is an automation rule, not a second engine. It never signs, submits, approves or holds a key, in any mode.

## 1. Model

| Piece | File |
| --- | --- |
| Model, closed reader, metrics, presets, words | `automations/guardian.ts` |
| Readings of loans, pools and fees | `automations/guardian-observer.ts` |
| Readings of stablecoins, deposits and idle balances | `automations/guardian-assets.ts`, `automations/commitments.ts`, `domain/pegged-assets.ts` |
| Raydium positions, pool volume, what opened a position, Aave rewards | `server/raydium-positions.ts`, `server/raydium-owed.ts`, `server/pool-volume.ts`, `server/position-openings.ts`, `server/aave-rewards.ts` |
| Kamino rewards | `packages/reference-compiler/src/kamino-farms.ts`, stated with the position by `server/defi-positions-solana-lending.ts` |
| Readings of a portfolio against a target | `automations/allocation.ts`, `automations/guardian-allocation.ts`, `domain/portfolio-allocation.ts` |
| One check: state per target, alerts, recovery, next check | `automations/guardian-evaluator.ts` |
| Save, edit, prepare, views | `automations/service.ts` |
| Alert text and the consent of a chat | `automations/copy.ts`, `automations/notify.ts`, `automations/subscriptions.ts` |
| Prepared workflows | `server/guardian-prepare*.ts`, `domain/guardian-workflow.ts`, `domain/liquidity-rebalance.ts`, `domain/lending-restore.ts` |
| Every wallet of a session, and changes across them | `server/guardian-operation.ts`, `app/api/guardians/route.ts`, `app/guardian-action.ts` |
| What a model or a connected app asks for, in closed fields | `domain/guardian-spec.ts`, `server/copilot-guardian-tool.ts` (`manage_guardians`), `mcp/guardians.ts` |
| What a person means, where no model reads it | `domain/guardian-intent.ts`, `domain/guardian-authoring.ts`, `domain/guardian-question.ts` |

**Where it is stored.** A `PRICE_TRIGGER` rule without `condition` or `expression`, with `definition.guardian`. No new table and no migration.
A process that does not know the block finds no condition and answers `CONDITION_UNSUPPORTED`, so a deploy or a rollback evaluates nothing wrong.
Editing in place needs migration 0048, as for every automation.

**One rule per wallet.** A Guardian over several wallets is one rule in each, sharing `guardian.id`. A rule reads only its own wallet. ALLOCATION is the exception:
one rule, in one wallet, reads every wallet of its scope as one portfolio. All of them belong to the rule's account, asked for at the save, each check and each preparation.

**One state per target.** A target is a position (LENDING, LIQUIDITY, REWARDS), one deposit of a position (YIELD) or an asset (STABLECOIN, IDLE).
Each arms, fires, cools down and recovers by itself in `trigger_state.guard`. A rule follows 10 targets (`GUARDIAN_LIMITS`), the most that fits
the 1,024 bytes migration 0010 allows with a clock and a baseline each. The rest are counted and shown as not followed.

**Who gets a place.** What is already followed keeps its place. A free one goes to the largest known value (of a loan, its debt), then to the unknown
ones. Anyone can send a position to a wallet, so a Guardian of the whole wallet takes on a pool position only when both tokens are in the catalog or
FloFi verified the pool, and only when it is worth $1 or more. One that fails either test is not counted as left out. A Guardian of one position follows
it whatever it is worth.

**What a pool position is worth.** The sum of its sides that have a price, and that is enough when it reaches $1. When it does not, CoinGecko is asked for
the tokens of the other sides at each check until the position is followed: 20 tokens at most, in one batch. Where it says nothing, a side is valued at the
pool's own price, only when FloFi verified the pool and never above what the pool holds of the other token. Anyone can open an unused pool at any price, so
a position valued that way waits behind every one that a feed or CoinGecko values. A registered dollar coin without a feed (USDG) counts as $1 here. A
position that is still not known to reach $1 is not taken on and does not alert; it is counted as not followed. None of this is a figure the Guardian
compares or shows.

## 2. What it reads

| Type | Figures |
| --- | --- |
| LENDING | health factor (Aave only), loan-to-value, distance to liquidation, collateral, debt, borrow rate, supply APY, liquidity of the market, rewards to claim (Aave and Kamino) |
| LIQUIDITY | in range, distance to the range edge, position value, pool TVL, pool fee rate, impermanent loss, fees to collect, total of fees collected in FloFi and still to collect, rewards to claim (Raydium only) |
| STABLECOIN | distance from the peg, amount held (wallet, supplied and in pools) |
| YIELD | APY, without rewards, rewards, market TVL, market liquidity, extra APY of another market |
| IDLE | balance available after the gas reserve and what open workflows need, highest APY available |
| REWARDS | fees to collect |
| ALLOCATION | largest difference between the share of an asset and its target, over what is available in the wallets |

Rates and amounts can also be compared as a **change** from the figure of the first check. Points and percent are different units and are never
converted into each other.

- **Each protocol keeps its own risk figure.** Only Aave states a health factor. Distance to liquidation, `(limit − LTV) / limit`, is the one that
  means the same everywhere.
- **Pool fee rate.** The last 24 hours of CoinGecko's volume for that exact pool address, times the pool's own fee and the part of it that goes to the liquidity, for a year, over what the pool holds. It is simple, measured and of the
  whole pool: not a forecast and not the position's own rate. A pool whose fee changes by itself has none.
- **Impermanent loss.** What the position holds against having kept the tokens that opened it, both at the pool's price of the moment, fees apart. The tokens that opened it are the exact amounts of the FloFi run that did. What its owner took out of it through
  FloFi is in the same records, so what is left is compared with the same share of those tokens. A position opened elsewhere, or changed elsewhere since, has no benchmark and says so.
- **Total of fees collected in FloFi and still to collect.** What FloFi's own collections and withdrawals paid beyond principal, plus what waits in the position now, each token at today's price. It is measured: no rate and no
  forecast. Fees collected in another app leave no trace here and are not in it, which is why it has this name. Only of a Uniswap or Orca position opened in FloFi whose liquidity its records account for; a run settled after the
  position was read makes it unknown until the next read.
- **Raydium.** Concentrated liquidity positions are read from the chain by the wallet's NFTs, with range, value, and the fees and pool rewards up to now, worked out as Raydium's program does from the pool, both ticks and the chain's clock at one
  slot. When those cannot be read, what the position recorded is the least it is owed. A position locked in Raydium's own locking program is found by the NFT the lock left in the wallet, when the whole chain of proof holds. It is in no total:
  nobody can take its liquidity out. FloFi prepares nothing for any of them.
- **Kamino rewards.** What Kamino's farms program owes the obligation now, less the program's own fee on a claim, over the farms of its deposits and debts and of the three reserves FloFi registers, which may still owe an obligation that left them. A reward the program does not let be claimed yet is left out of this figure. FloFi prepares no claim.
- **Jupiter Lend rewards** are paid into the exchange rate of the deposit: they are in its balance, and there is nothing to claim.
- **Aave rewards.** What the market's own rewards contract says can be claimed now over every reserve of the market, also of a deposit that was withdrawn, each reward at its own price. FloFi prepares no claim. Rewards paid outside the protocol are not in it.
- **Euro and real coins.** EURC, EURS and BRS are compared with one euro or one real: the market price of the exact address against Chainlink's EUR/USD or BRL/USD on Base. The rate may be six hours old while the currency
  market is open, and as old as the weekend while it is closed.
- **Peg.** USD coins by exact network and address. USDC and USDT are read from Chainlink; away from the peg the market price of the exact address
  is asked too, and two sources that disagree give no answer. Other coins need a market with at least $1M of reserves.
- **Another market** is one FloFi can use now, for the same issuer's asset. On one EVM network Aave is the only lender, so an EVM deposit has an
  alternative only when its owner accepts other networks.
- **No market qualifies is an answer.** When every market was read and none is open, usual and large enough, "more than" is false and an earlier alert
  ends (`NO_QUALIFYING_MARKET`). "Less than" has no answer then.
- **Unknown is never a yes.** A figure that was not read, is old or is partial changes no state, tells nobody and ends no alert. A Kamino loan rests on
  the prices its reserves keep, so each reserve's own age limit is checked, for the reserves FloFi does not register too.
- **Available balance.** Open work counts what a withdrawal or a loan will bring only for its exact amount. What a swap or a bridge will bring counts only
  for the step that is bound to it.

Not read, and not offered: Orca pools other than the registered SOL/USDC, a pool rate of the position alone, campaigns and points paid outside a protocol's own program, and any claim of a
reward (`domain/claim-capabilities.ts` says of each protocol what it pays and why there is no claim). Orca fees are worked out from the ticks of the range at one slot (`orcaPositionFees`), because the program records them only when a position is touched; when those
accounts cannot be read, what was recorded is the least they are. A balance added over the wallet's networks is a condition of the Automations page (`TOTAL_BALANCE`), not of a Guardian.

## 3. A check

1. The worker's sweep finds due rules, as before. Rules of one wallet fall due together and share one read; wallets are spread over the interval.
2. If the Guardian was made under a FloFi account and the wallet left it, nothing is read: the rule pauses with `GUARDIAN_WALLET_REVOKED`.
3. The wallet's positions are read once. Types that need no balance ask for positions only: no balance or token index, and no CoinGecko request but the one
   above. Idle
   balances always ask CoinGecko to value the wallet, because their $1 floor is in dollars. Stablecoins ask it only when the condition compares dollars;
   their floor is one whole coin.
4. Each target is evaluated with the grammar, the three truths and the clocks of every other condition.
5. The new state, at most one alert that lists every target that crossed, the history and the notification are one transaction.

**Differences from a price rule, on purpose.** A condition that already holds at the first check does alert. A crossing inside the cooldown is told
when the cooldown ends, if it still holds. While it keeps holding nobody is told twice. A pause keeps what was told; a change of the question
clears it. An asset that was spent and comes back waits for the same cooldown.

**A liquidation is an alert of its own**, once for each, whatever was told before and whatever the cooldown. The alert about the danger before it ends as
`POSITION_LIQUIDATED`. A loan that was repaid is over, not closed, so its alert ends with the recovery message. That message names only
the targets that the check that ended the alert read and found clear.

**What is gone.** Only a scan that found and read every position proves that one was closed. An amount that is missing, or a position in an Orca pool FloFi
does not list, takes nothing away from that. More than 20 Uniswap NFTs does.

**On a schedule.** ALLOCATION has a day and a time in place of an interval. A run that finds the portfolio away alerts again once the alert of an earlier
run has ended. A check that could not read everything tries again each hour, 12 times at most for each run, and then waits for the
next one. An edit that leaves the schedule alone keeps a run that is due. Such a Guardian can be of several wallets: whoever did not prove all of them sees
nothing it found (`automations/portfolio-shown.ts`), and only a session of their account changes it or prepares its swaps.

**Next check.** The owner's interval, or sooner (never under 5 minutes) when a figure is within 10% of its threshold or a time is being counted. A
process with no room for the read tries again in a minute, at most three times in a row.

**Modes.** `MONITOR` records. `NOTIFY` also opens an alert and tells the owner. `PREPARE` also offers a workflow.

## 4. Prepared workflows

Nothing is computed or stored when the alert fires. When its owner opens it, the server asks the condition again, reads the position again and
returns one authoring command for a new workflow. Simulate, Review and the wallet's own signature follow as always.

| Recipe | What is built |
| --- | --- |
| REPAY, ADD_COLLATERAL | the exact amount that reaches the owner's own target |
| WITHDRAW | what the protocol lets out |
| COLLECT, EXIT | the position operations that exist |
| REBALANCE | two workflows, below; Uniswap and Orca |
| COLLECT_BRIDGE | two workflows, below: the fees of an Orca or Meteora position, and then exactly what that collection paid, to Arbitrum One as ETH |
| CONVERT | one swap of the coin to the coin the owner named, on the same network |
| MIGRATE | withdraw and supply, with a bridge between Aave networks |
| SUPPLY | the available balance minus what the owner keeps |
| ALLOCATE | the swaps of one wallet on one network, a step for each; with several, the owner picks which first |

**A rebalance is two workflows.** The engine keeps a position operation alone in its workflow. Step 1 removes the liquidity and collects. Step 2 swaps
what is needed and opens the new position from exactly what step 1's reconciled receipt delivered, never from the rest of the wallet. Step 1 is
offered only when step 2 can be built: catalog tokens, a range that compiles for the pool, and on Orca tick arrays that exist. Between the
steps the tokens are in the wallet. A Guardian of the whole wallet keeps the closed position in its report for 72 hours, so step 2 can still be
offered. Estimates are labelled as estimates.

**Fees sent on are two workflows** (`server/guardian-prepare-send.ts`). Step 1 is the collection, offered only when step 2 could be built with the fees of now and the bridge costs at most half of them.
Step 2 is one bridge for each token the collection paid, for the amount of its own reconciled record: never the principal, an estimate or the rest of the balance. The router delivers ETH, so nothing is
signed on Arbitrum. The owner signs each, and is told so before the Guardian is saved. Collecting ends the condition, so for 72 hours the alert's Guardian offers step 2 instead. It is refused while a
bridge of one of the coins is on its way (`…_COLLECT_MOVING`), after one left or a swap sold one (`…_COLLECT_MOVED`), when the wallet no longer holds all of it (`…_COLLECT_SPENT`), and when the collection is not
settled or not proven. A bridge whose money came back on Solana whole and in the same coin does not count. The check is made when step 2 is prepared: two copies opened before either is signed are two bridges if both are signed.

**Asked for with the deposit.** A Guardian asked for in the message that opens the position is kept as it was asked, in the memory of FloFi's own answer (`GuardianMemory.waiting`), and nothing is created. When
the deposit completes, its confirmation offers a button that opens the card; the card's own button creates it.

**Step 2 is built once.** Its swap is a run of its own, so step 2 is refused (`GUARDIAN_PREPARE_EXIT_SWAPPED`) while a swap of this wallet on this network
that sells one of the two exit coins is in flight or landed after the exit: a run of the swap flow, a group its owner signed in a workflow run, or a
delegated step (`server/guardian-prepare-runs.ts`). Swaps of other coins do not count. A record that cannot be read refuses as well, and what is left
can be done by hand. Only runs that were sent are listed, so simulations never hide an exit.

A wallet can send a swap and its answer never reach FloFi. A swap or a wallet batch asked for after the exit, whose transaction nobody looks for, never
turns into "nothing sold" with time: step 2 stays refused (`GUARDIAN_PREPARE_EXIT_SWAP_UNKNOWN`) and the position can be opened by hand. On Ethereum and
Arbitrum FloFi looks for a swap by its owner's nonce, so one it has not found when its time is over does not count. Nor does a request its owner rejected
in the wallet, unless the network shows that it was executed; a rejected batch counts while it is valid, because it can still be confirmed. Nor does a
batch whose time was over before the exit, or an unwrap, which has no deadline, asked a day or more before it.

**Where a deposit goes.** MIGRATE and SUPPLY only use markets the Guardian's own condition counts (its networks and minimum size). When the highest rate
is on another network, the counted markets are named and the owner picks. FloFi's fee is added and shown only where the flow that runs the step
collects it: not for a Solana lending market, a bridge or a swap on Robinhood Chain. The owner's Aave account is read again for each preparation.

**Opening it.** A prepared workflow never takes the place of one that is being executed or is not finished, nor of a card that is still being set up:
Build keeps it and the page says why.

A refusal is a closed code with words (`domain/guardian-prepare-text.ts`), and says what is missing or what can be picked.

## 5. Who sees what

A Guardian's targets and figures are its owner's own. They are drawn by FloFi and never reach an AI model, a log or an MCP client. A Telegram chat
gets them only while it holds the portfolio consent (migration 0047), asked again at the moment of delivery; without it the alert says which kind
of Guardian needs attention and links to the app. An alert is never dropped for that. Its title is the type alone when the Guardian's name reads like a link.

**Names.** By default a Guardian is named after what it watches, so its name is private too: an MCP client gets the type in its place, and the
condition as it was set, without the asset the last check found. Of a Guardian of one position it gets "One position", never the protocol or the network.

**A prepared workflow.** Its amounts come from the position. The chat's context card says its steps and none of the amounts it came with, nor the figures of
its simulation, live and when it is opened again (`privateAmounts`, `domain/intelligence/operational-state.ts`). They stay out wherever they stand: in a step
the person adds with "the same amount", beside an amount they changed, in the lines FloFi writes in the history and saves with an answer, and in a pressed
step button, which is kept as a neutral choice (`optionChosen`). An amount the person writes may be said on that page; after a reload none of that
workflow's is. A request that takes one of these amounts into a workflow of its own makes that one private too. Workflows people write are as before.

**In a conversation.** With the agent on, the model reads "warn me if my Aave position gets close to liquidation" and calls `manage_guardians` with an
operation: LIST, ATTENTION, STATUS, HISTORY, CREATE, EDIT, PAUSE, RESUME, DELETE, PREPARE or DISMISS. It says which Guardians are meant ("the second one", "my loans",
"all but the pools") and every number, time and place the person gave. A call that is not whole goes back to it with a code and a field: what is left out
in silence is an alert its owner believes they have. It never learns whether a Guardian exists, its name, its threshold or what a check found.

FloFi finds the Guardian where the person is and answers. On the web a change is a card with its button, on Telegram a link. An EDIT changes what it
names and keeps the rest. A number that is not in the person's messages is used and marked as a starting point to check, never dropped or replaced. For PREPARE
such a number waits for the person, because a workflow is prepared at once: the position is read again and an ordinary workflow opens, with its own
Simulate, Review and signature. MCP builds its drafts and changes with the same builder. Without an agent the readers of section 1 answer as before. WhatsApp has
no Guardians.

MCP and Telegram can read, and can draft or propose a change as a link its owner confirms in FloFi. Neither changes a Guardian. An edit lists every
setting it changes as "was → new", in the answer and above the button of the form, as its link carries it: a price difference above 1% is brought down to
1%, and Telegram says so. A question opened by a link starts on Cancel.

## 6. Limits

- 10 targets a rule, 25 live rules a wallet (shared with ordinary automations), 6 wallets a session.
- History keeps changes for 90 days. An open alert waits 72 hours.
- Deploy the worker before the web when you can. An older worker that meets a Guardian puts it off by up to an hour; the first sweep of a newer one takes
  it up again within five minutes.
- A log says that a Guardian was checked, postponed, not supported or revoked, never what the check found.
- Deleting archives the rule: it is never evaluated again and its history stays.
- Tokens discovered outside the catalog are not followed as idle balances.
