# BUILD-FLOFI-AUTOMATION-COMPLETE-001: the whole cycle of an automation

Branch `build/automation-complete-001`, from `origin/main` `a3e25ac` (merge of [PR 369](https://github.com/FloFi-xyz/FloFi/pull/369), certified). Scope is P01 to P06 of the
owner's request (KAN-110, 111, 115, 116) and nothing else. No execution without the owner's own signature, no new signing power, custody, contract, network, service, dependency, fee or
migration. The "Automatic within limits" choice is as it was. Paths are relative to `apps/reference-dapp/src`.

CircleCI `governance` and `certification` on the last commit of the pull request certify this build. No local result here stands in for them.

## 1. Status

| | Item | State | Where |
|---|---|---|---|
| P01 | New conversation | Done. The chat and the Canvas start clean. The rule and its history stay, and an old conversation has its card again | `state/automation-card-store.ts`, `state/workflow-store.tsx` |
| P01 | Use an ended rule again | Done on the Automations page. New rule, new id, every step reviewed. Period limits count both | `automations/service.ts`, `components/automations-workspace.tsx` |
| P01 | Next check, edit, pause, resume, zone, expiry, notices | Reproduced first. Next check shown for every kind, recomputed on edit and resume. A past last day is refused by the form and by the server | `automations/schedule.ts`, `automations/explain.ts` |
| P02 | Recurring lending | Done for Aave V3, Kamino Lend and Jupiter Lend: supply, withdraw, borrow and repay, where the registry has the market | `automations/plan.ts` |
| P03 | Transfer, batch, bridge, add liquidity, workflows of up to 8 steps | Done, by date or by condition | `automations/plan.ts`, `automations/workflow-plan.ts`, `workflow-runs/automation-gate.ts` |
| P03 | Remove liquidity, collect, rebalance | Stay with the Position Guardian, which builds them from the position as it is | unchanged |
| P04 | Calendars | Done: daily and weekly kept; every two weeks, monthly, chosen days and times added | `automations/schedule.ts`, `components/schedule-fields.tsx` |
| P05 | Raydium | Done, read only: range, value, recorded fees, alert | `server/raydium-positions.ts` |
| P05 | Pool rate and impermanent loss | Done where the figures exist (section 4) | `server/pool-volume.ts`, `server/position-openings.ts` |
| P05 | Euro and real coins | Done: EURC, EURS, BRS against Chainlink EUR/USD and BRL/USD on Base | `domain/pegged-assets.ts`, `automations/price-source.ts` |
| P05 | Balance over networks | Done, from one snapshot, each row once | `automations/condition-observer.ts` |
| P05 | Rewards | Aave: done, read only. Kamino: not read (section 4) | `server/aave-rewards.ts` |
| P06 | Conditions edited on the Canvas | Done with the editor, schema and validation of the Automations page | `components/canvas-automation-card.tsx`, `domain/canvas-automation.ts` |
| P06 | Price history (KAN-116) | Done: change, volatility, EWMA volatility and beta over a stated window | `domain/price-series.ts`, `server/price-history.ts` |
| P06 | Same rule on every surface | Section 3 | |

Reused, not rebuilt: the Aave supply of PR 369 and its single-use approval, the action registry, compilers, simulation, Review, workflow runs, the scheduler and its fenced claims, the
condition engine, the portfolio snapshot, the Guardian and its recipes.

## 2. One occurrence, one proposal, one run

A repeated operation is stored by value: market, asset, amount, network, recipient and wallet. Each occurrence is one approval and one workflow run of its own.

- The approval is consumed in the same transaction that starts the first wallet request, also when several steps are signed at once. It cannot be used twice.
- A step has one wallet request at a time. Opened in two browsers, the request belongs to the one that asked last, and only that one is let through to the chain, under a lock. It passes to another only while nothing
  of the first can land: never let through, cancelled, or refused by the wallet itself (`AUTOMATION_OPEN_ELSEWHERE`). What a wallet signed is not sent once the occurrence closed.
- A prompt the owner closes binds the step to nothing: they can ask again, or it ends an hour after its own time.
- A payment nobody can confirm, or a wallet request that was never answered, keeps its occurrence open. A later one of the same operation waits for it (`AUTOMATION_PREVIOUS_UNSETTLED`). A person's word that nothing
  was sent never releases it. A batch known to have run in part holds nothing back and still counts.
- Never signed, it ends one hour after its own time and counts against no limit. One that already moved something goes on to its end. Steps that ran are not offered again.
- What cannot be repeated is refused before the rule is saved, with the step it is about. It never becomes a single operation.
- Dates: a month without the chosen day runs on its last day, once. A time the clocks skip runs one gap later. One that happens twice runs the first time. The page, chat and Canvas say so. Two times of one day are
  at least 30 minutes apart.
- After an edit, a replacement or a reuse, the period already paid is not paid again, on the clock and under the schedule it was paid with.
- An amount "a month" for a rule that runs more often is asked: each time, or in total.

## 3. Surfaces

| | Web chat | Canvas | Automations page | Telegram | MCP |
|---|---|---|---|---|---|
| Create, any calendar | Yes | Yes | Yes | Fills in the form behind a link | No |
| Repeat an operation or workflow | The plan on screen | The linked card | From the Canvas's workflow | Says so and links to FloFi | Lists what can be repeated |
| Conditions with several parts | Yes | Yes, editable | Yes | Link | Reads |
| Pause, resume, archive | Yes | Yes | Yes | Link | No |
| Use again | Links to the page | No | Yes | Link | No |
| Proposal and progress | Yes | Yes | Yes | Notice and link | Status only, private figures withheld |

No OAuth scope, grant or wallet access was widened. The model receives no balance, position, recipient or derived amount.

## 4. Limits

- **Pool rate** is the last day's volume of that exact pool times the share of its fee that goes to the liquidity, for a year. It is of the pool, not of the position, and not a forecast. Pools
  whose fee moves by itself have none. It needs `COINGECKO_API_KEY`, as token prices already do.
- **Impermanent loss** needs the exact amounts that opened the position: only positions opened in FloFi, with unchanged liquidity, have them.
- **Kamino and Jupiter Lend rewards** are not read: their reward accounts have no verified reader here. **No reward is claimed**: FloFi has no claim action.
- **Raydium**: nothing is prepared. Positions locked in another program, fees since the last touch and pool rewards are not read.
- **Private balance (Cloak)** is unavailable to conditions. It exists only in the person's unlocked browser, and the scheduler is a server. The editor says so.
- **Native Bitcoin payments** and lending compositions are not repeated. A deposit or loan for another wallet is refused.
- **Guardians** are not used again from an ended one. They are created with their own form.
- An edit withdraws the proposal that is waiting. The next one comes at the next run, which with a monthly rule is the next month, as on main.
- A wallet request with no answer, and no refusal recorded from the wallet, stays open and counts against the limits until the network settles it.
- An Aave operation that landed differently from its review keeps blocking an identical later one until a person settles it, as in PR 369. A repayment at or above the remaining debt is proposed and
  refused at Simulate.
- While the currency market is closed, a euro or real coin is compared with Friday's rate, and the reading is dated so.
- Lending due checks read the reserve and the wallet's allowance limits. Position, balance and risk are checked again by the simulation of each occurrence.

## 5. Configuration

Nothing new is needed and there is no migration. These already exist and decide what a deployment offers: `FLOFI_WORKFLOW_RUNS=enabled` and `FLOFI_AUTOMATION_HANDOFF_MAINNET_NETWORKS` for proposals that execute,
migrations 0032 and 0033 for a repeated single operation, `COINGECKO_API_KEY` for history and pool volume. Euro and real rates have pinned feeds, and `FLOFI_AUTOMATION_CHAINLINK_FEEDS` can still replace them.

## 6. Evidence

- Reviewers, read only: flofi-workflow, flofi-security and flofi-lending first, then flofi-automations, flofi-protocol-integrations and flofi-chat, then flofi-wallet-execution, flofi-frontend-ux and flofi-mcp.
  Every finding was fixed or is a limit of section 4. The ones about money (a grouped run that did not consume its approval, two browsers on one approval, a decline that blocked later payments) are covered by
  `automations/plan.pg.test.ts` and `server/borrow-service.test.ts`. Marked must-review and not run on their own: admin-analytics, channels, infrastructure-ci, liquidity.
- Unit and PostgreSQL suites script the wallet, networks, prices and models. No real transaction, wallet, key or paid model was used. Chainlink descriptions and decimals and the Aave rewards interface were read once
  from public mainnet RPCs on 2026-12-25.
- Not verified: a live occurrence signed on mainnet, a live model choosing the new fields, live CoinGecko history.
