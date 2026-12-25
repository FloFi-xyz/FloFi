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
- A payment nobody can confirm, or a wallet request that was never answered, keeps its occurrence open. A later one of the same operation waits for it (`AUTOMATION_PREVIOUS_UNSETTLED`). A person's word that nothing
  was sent never releases it. A batch known to have run in part holds nothing back and still counts.
- Never signed, it ends one hour after its own time and counts against no limit. One that already moved something goes on to its end. Steps that ran are not offered again.
- What cannot be repeated is refused before the rule is saved, with the step it is about. It never becomes a single operation.
- Dates: a month without the chosen day runs on its last day, once. A time the clocks skip runs one gap later. One that happens twice runs the first time. The page, chat and Canvas say so. Two times of one day are
  at least 30 minutes apart.
- After an edit, a replacement or a reuse, the period already paid is not paid again, on the clock and under the schedule it was paid with.
- An amount "a month" for a rule that runs more often is asked: each time, or in total.

## 2.1 Open reviewer findings: do not merge before the high ones are fixed

The last round (flofi-wallet-execution, flofi-frontend-ux, flofi-mcp) was read, not yet confirmed one by one and **not fixed**. Where it contradicts a line of this report, the finding stands.

| Severity | Finding | Where |
|---|---|---|
| High | One approval can pay twice when a Solana owner step is open in two browsers and both prompts are signed: `begin` accepts any run of the step and `submit` is not gated | `workflow-runs/external-step.ts` |
| High | A decline recorded while the wallet prompt was being observed leaves the step UNCERTAIN: the occurrence never ends and later ones of the operation are refused | `workflow-runs/runner.ts`, `observe.ts` |
| High | `get_automation_status` and the History say "No run of it is recorded yet" for a repeated operation that was sent or confirmed | `automations/explain.ts`, `components/automations-workspace.tsx` |
| High | The Telegram notice of a due plan says "This automation only notifies you" | `automations/copy.ts` |
| High | A started "every two weeks" rule cannot be edited in the form without changing its first date | `components/schedule-fields.tsx` |
| Medium | A quick decline keeps the first step open; the nonce takeover never runs for a loan, withdrawal or repayment; a later group signed upfront opens the gate | `workflow-runs/`, `server/supply-service.ts` |
| Medium | In Telegram a plan with a condition on the person's wallet becomes an alert, without saying so | `domain/automation-rules.ts` |
| Medium | A Guardian accepts figures and steps its protocol never has (Raydium with PREPARE, claims outside Aave) | `domain/guardian-spec.ts` |
| Medium | Form and Canvas: "Next" can name a run that will not happen; a hidden condition blocks Create; typed values are lost during the workflow check or on reload; limits stay from another workflow | `components/`, `domain/canvas-automation.ts` |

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
- A single wallet request that was opened and abandoned stays open, and counts against the limits, until its owner opens it and FloFi checks it. Workers do not read a request that was prepared and never sent.
- An Aave operation that landed differently from its review keeps blocking an identical later one until a person settles it, as in PR 369. A repayment at or above the remaining debt is proposed and
  refused at Simulate.
- While the currency market is closed, a euro or real coin is compared with Friday's rate, and the reading is dated so.
- Lending due checks read the reserve and the wallet's allowance limits. Position, balance and risk are checked again by the simulation of each occurrence.

## 5. Configuration

Nothing new is needed and there is no migration. These already exist and decide what a deployment offers: `FLOFI_WORKFLOW_RUNS=enabled` and `FLOFI_AUTOMATION_HANDOFF_MAINNET_NETWORKS` for proposals that execute,
migrations 0032 and 0033 for a repeated single operation, `COINGECKO_API_KEY` for history and pool volume. Euro and real rates have pinned feeds, and `FLOFI_AUTOMATION_CHAINLINK_FEEDS` can still replace them.

## 6. Evidence

- Reviewers, read only: flofi-workflow, flofi-security and flofi-lending first, then flofi-automations, flofi-protocol-integrations and flofi-chat, then flofi-wallet-execution, flofi-frontend-ux and flofi-mcp.
  The one critical finding, a grouped run that did not consume its approval, is fixed and covered by `automations/plan.pg.test.ts`.
- Unit and PostgreSQL suites script the wallet, networks, prices and models. No real transaction, wallet, key or paid model was used. Chainlink descriptions and decimals and the Aave rewards interface were read once
  from public mainnet RPCs on 2026-12-25.
- Not verified: a live occurrence signed on mainnet, a live model choosing the new fields, live CoinGecko history.
