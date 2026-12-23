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
| One check: state per target, alerts, recovery, next check | `automations/guardian-evaluator.ts` |
| Save, edit, prepare, views | `automations/service.ts` |
| Alert text and the consent of a chat | `automations/copy.ts`, `automations/notify.ts`, `automations/subscriptions.ts` |
| Prepared workflows | `server/guardian-prepare*.ts`, `domain/guardian-workflow.ts`, `domain/liquidity-rebalance.ts`, `domain/lending-restore.ts` |
| Every wallet of a session, and changes across them | `server/guardian-operation.ts`, `app/api/guardians/route.ts`, `app/guardian-action.ts` |
| What a person means | `domain/guardian-intent.ts`, `domain/guardian-authoring.ts`, `domain/guardian-question.ts` |

**Where it is stored.** A `PRICE_TRIGGER` rule without `condition` or `expression`, with `definition.guardian`. No new table and no migration.
A process that does not know the block finds no condition and answers `CONDITION_UNSUPPORTED`, so a deploy or a rollback evaluates nothing wrong.
Editing in place needs migration 0048, as for every automation.

**One rule per wallet.** A Guardian over several wallets is one rule in each, sharing `guardian.id`. A rule reads only its own wallet.

**One state per target.** A target is a position (LENDING, LIQUIDITY, REWARDS), one deposit of a position (YIELD) or an asset (STABLECOIN, IDLE).
Each arms, fires, cools down and recovers by itself in `trigger_state.guard`. A rule follows 10 targets (`GUARDIAN_LIMITS`), the most that fits
the 1,024 bytes migration 0010 allows with a clock and a baseline each. The rest are counted and shown as not followed.

## 2. What it reads

| Type | Figures |
| --- | --- |
| LENDING | health factor (Aave only), loan-to-value, distance to liquidation, collateral, debt, borrow rate, supply APY, liquidity of the market |
| LIQUIDITY | in range, distance to the range edge, position value, pool TVL, fees to collect |
| STABLECOIN | distance from the peg, amount held (wallet, supplied and in pools) |
| YIELD | APY, without rewards, rewards, market TVL, market liquidity, extra APY of another market |
| IDLE | balance available after the gas reserve and what open workflows need, highest APY available |
| REWARDS | fees to collect |

Rates and amounts can also be compared as a **change** from the figure of the first check. Points and percent are different units and are never
converted into each other.

- **Each protocol keeps its own risk figure.** Only Aave states a health factor. Distance to liquidation, `(limit − LTV) / limit`, is the one that
  means the same everywhere.
- **Peg.** USD coins by exact network and address. USDC and USDT are read from Chainlink; away from the peg the market price of the exact address
  is asked too, and two sources that disagree give no answer. Other coins need a market with at least $1M of reserves.
- **Another market** is one FloFi can use now, for the same issuer's asset. On one EVM network Aave is the only lender, so an EVM deposit has an
  alternative only when its owner accepts other networks.
- **Unknown is never a yes.** A figure that was not read, is old or is partial changes no state, tells nobody and ends no alert.

Not read, and not offered: Raydium, Orca pools other than the registered SOL/USDC, yield of a pool, impermanent loss, Aave and Kamino reward
claims, euro and real pegs, a sum across networks. Orca fees are the recorded ones and can be higher.

## 3. A check

1. The worker's sweep finds due rules, as before. Rules of one wallet fall due together and share one read; wallets are spread over the interval.
2. If the Guardian was made under a FloFi account and the wallet left it, nothing is read: the rule pauses with `GUARDIAN_WALLET_REVOKED`.
3. The wallet's positions are read once. Types that need no balance ask for positions only: no balance, token index or CoinGecko request.
4. Each target is evaluated with the grammar, the three truths and the clocks of every other condition.
5. The new state, at most one alert that lists every target that crossed, the history and the notification are one transaction.

**Differences from a price rule, on purpose.** A condition that already holds at the first check does alert. A crossing inside the cooldown is told
when the cooldown ends, if it still holds. While it keeps holding nobody is told twice. A pause keeps what was told; a change of the question
clears it.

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
| REBALANCE | two workflows, below |
| CONVERT | one swap of the coin to the coin the owner named, on the same network |
| MIGRATE | withdraw and supply, with a bridge between Aave networks |
| SUPPLY | the available balance minus what the owner keeps |

**A rebalance is two workflows.** The engine keeps a position operation alone in its workflow. Step 1 removes the liquidity and collects. Step 2 swaps
what is needed and opens the new position from exactly what step 1's reconciled receipt delivered, never from the rest of the wallet. Step 1 is
offered only when step 2 can be built: catalog tokens, a range that compiles for the pool, and on Orca tick arrays that exist. Between the
steps the tokens are in the wallet. Estimates are labelled as estimates.

A refusal is a closed code with words (`domain/guardian-prepare-text.ts`), and says what is missing or what can be picked.

## 5. Who sees what

A Guardian's targets and figures are its owner's own. They are drawn by FloFi and never reach an AI model, a log or an MCP client. A Telegram chat
gets them only while it holds the portfolio consent (migration 0047), asked again at the moment of delivery; without it the alert says which kind
of Guardian needs attention and links to the app. An alert is never dropped for that.

MCP and Telegram can read, and can draft or propose a change as a link its owner confirms in FloFi. Neither changes a Guardian.

## 6. Limits

- 10 targets a rule, 25 live rules a wallet (shared with ordinary automations), 6 wallets a session.
- History keeps changes for 90 days. An open alert waits 72 hours.
- Deleting archives the rule: it is never evaluated again and its history stays.
- Tokens discovered outside the catalog are not followed as idle balances.
