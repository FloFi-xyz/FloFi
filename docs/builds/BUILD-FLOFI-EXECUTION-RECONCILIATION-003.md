# BUILD-FLOFI-EXECUTION-RECONCILIATION-003

Corrective build over the shared execution, observation and reconciliation path. Branch `build/flofi-execution-reconciliation-003` from `main` after
BUILD-FLOFI-AI-ORCHESTRATION-001. It continues [002](BUILD-FLOFI-EXECUTION-RECONCILIATION-002.md): no new execution engine, dependency, migration or variable.

Three kinds of evidence are kept apart here: **certified implementation** (tests and CircleCI), **on-chain evidence** (public read-only calls) and **production
acceptance** (what the owner sees after the deploy). The first two never stand for the third. Production identifiers, amounts and transactions are not in this
public repository; the owner holds them. Fixtures use synthetic wallets, ids and amounts.

## 1. Proven root causes

| Incident | Root cause | How it was proven |
|---|---|---|
| Swap + Across bridge in one wallet batch, delivered, run stuck in ATTENTION (`WORKFLOW_RUN_STALE`) | To record what the chain had already decided, the worker composed the workflow again with ITS catalogs. It holds no official token list, so a listed token failed (`ASSET_CATALOG_UNAVAILABLE`), was read as a stale workflow, and the observed delivery was thrown away on every pass. | Reproduced with a worker in its own module graph; the stored strategy composes to its stored hash once the official list is loaded |
| Confirmed Base transfer, never reconciled, 1,500 deliveries spent | The duplicate scan read logs from ONE provider. That provider refused every `eth_getLogs`, so no window ever completed, no cursor moved and the error never changed. Range refusals sent as HTTP 400 were dropped, so windows did not narrow. Once the budget ended nothing armed the check again. | Public Base RPC measured refusing even a one-block range; reproduced end to end with a refusing provider |
| Two wallet batches with "outcome unknown" | FloFi waited for the wallet's answer and never read the chain, although each batch carries its own on-chain deadline and can only have run inside a closed window of blocks. | Reproduced with an executed and a never-executed batch |

The same causes affected every catalog token, network and user-funded group, every EVM transfer and swap flow that scans logs, and every EIP-5792 batch: nothing
here names an incident, a run or a wallet.

## 2. Matrix

| Scope | Result |
|---|---|
| P01 reconciliation independence | A submitted step is recorded from, in order: the identity frozen at preparation, a composition with its catalogs loaded on demand, or the approved artifact itself. New executions keep every gate; an unreadable catalog makes an unsent operation wait instead of failing. |
| P02 cross-chain settlement | The observed bridge progress is saved before anything can stop the pass; an expired run is still observed; delisting, a catalog outage, a restart or an earlier release's artifact do not matter. Destination scans narrow to 500 and 100 blocks for providers that refuse wide ranges, and keep what they covered, also when the provider then stops answering. Nothing is sent again. |
| P03 EVM transfers | Log reads fail over among the providers already configured; one answer always comes whole from one provider and a refusal is never an empty result. Range refusals narrow the window. Scans resume in process and keep the persisted `finalized` cursor. A spent budget is armed again after 6 hours. |
| P04 wallet batches | `batch-window.ts` lists what the account did between the preparation and the first final block past the deadline: EXECUTED, NOT_EXECUTED or UNPROVEN. An open run records the lost answer and reconciles it, or ends as an expired request; anything else stays unknown. A run waits up to an hour for its deadline to be final on chain. One transaction completes one run of its owner. |
| P05 worker | Progress-aware cadence, slower repetition of an unchanged answer (never a give-up), automatic re-arm, release of a flag that a later check resolved. Logs: `reconcile.settled`, `reconcile.renewed`, `reconcile.resumed`, `workflow_run.recovered`, `workflow_run.batch_window`, `workflow_run.step_recorded_from_artifact`. |
| P06 state parity | One run is read through the owner's view, MCP and copilot status, MCP panel, Telegram, chat, Canvas, Automations and Admin in one test. Found and fixed: the chat called an unknown outcome "did not complete" and "Stopped before submission". History reads a proven batch as an expired request. Portfolio reads balances from the chain, not from runs. |
| P07 regression and recovery | Section 4 and section 6. |

## 3. What did not change

Fees, custody, permissions, wallet authorization, capability gates, registries, Bitcoin, Nora, Cloak and the AI orchestration. The copilot still receives no balance or
position. No UI element was added; two Support diagnostics have text.

## 4. Regression evidence

Each regression was seen failing on the previous code for its own reason, then passing.

| Suite | Covers |
|---|---|
| `workflow-runs/submitted-run-recovery.pg.test.ts` | Swap + Across, catalog absent, down or without the token, expiry, earlier artifact, restart, idempotence, narrow ranges, surfaces |
| `backend/exhausted-transfer-recovery.pg.test.ts`, `server/log-scan-rpc.test.ts`, `server/evm-transfer-reconciliation.test.ts` | Confirmed transfer, interrupted scan, exhausted budget, flag released |
| `workflow-runs/lost-batch-answer.pg.test.ts`, `user-funded/batch-window.test.ts` | Lost answer, never executed, unreadable chain, late answer, operator procedure, surfaces |
| `cloud-runtime/test/dispatch.pg.test.ts`, `backend/reconcile-pacing.test.ts`, `workflow-runs/worker-transient.test.ts` | Re-arm, pacing, transient against deterministic |
| `backend/database-privileges.pg.test.ts` | The operator command under the least-privilege logins |

Locally the affected suites ran on PostgreSQL 18.6, the version CI uses. CircleCI certifies the revision.

## 5. The four historical incidents

| Incident | On-chain evidence (public, read-only) | Expected after the deploy | New signature |
|---|---|---|---|
| Swap + Across | Source confirmed; the exact prepared output was delivered on Base. The corrected code reads both and classifies the delivery as DELIVERED. | Its work item is still queued: it reconciles by itself on its next pass | No |
| Base transfer | Confirmed on two providers in 002, with no duplicate found then | The check is armed again by itself and completes if one configured provider answers log queries | No |
| Wallet batch, larger amount | With an approximated window: the account's only other transaction is not this batch | Closed run, unchanged by the deploy. Eligible for section 6 | No |
| Wallet batch, smaller amount | With an approximated window: the request did not run; the account made the same payment on its own | Closed run, unchanged. FloFi cannot know whether that payment replaced the request, so it stays unknown | No |

The windows of the two batches were approximated because their original artifacts were not available to this build; the Support check reads the real ones. **None
of the four counts as resolved until production shows it.**

## 6. Recovery procedure

The first two incidents need no procedure. For a run that already closed with an unknown wallet batch, in this order:

1. Admin, Support, the run's incident: **Check batch evidence**, with both wallet fields blank. Read-only and audited. It now proves non-execution from the account's own window.
2. Dry run, the default. It runs in a READ ONLY transaction and lists each run with its last check:

```bash
node apps/reference-dapp/backend/admin-cli.ts settle-wallet-batches --tenant default
```

3. Apply, only with the owner's approval, one run at a time:

```bash
node apps/reference-dapp/backend/admin-cli.ts settle-wallet-batches --tenant default --run <run id> --apply --approval-ref <reference>
```

The result is read in Support: a settled run leaves the incidents, one that could not be proven stays. The command's own list cannot show it.

The command refuses a run whose check was not conclusive. It writes an audit event and queues the run; the worker then proves it **again** and adds one append-only
event beside the closed records. The operator cannot state an outcome. Closed rows, balances and transactions never change, and a wallet answer that arrived
after the stop outweighs the proof. `reconcile-history` and `release-attention` are unchanged.

## 7. Variables and migrations

None. `settle-wallet-batches` uses `DATABASE_ADMIN_OPERATIONS_URL`, as the other operator commands do, with its existing privileges.

## 8. Residual risks

- The providers configured in production were not visible to this build. If none of them answers `eth_getLogs` on Base, the transfer stays pending: said as such, never called failed.
- A batch window needs a provider with historical state. Without one the outcome stays unknown, as before. Its logs come from one provider that holds the same final block:
  a provider that silently omits a log is not detected, as in the existing decline proof. A refusal or an error never counts as an empty answer.
- Ending a run while no provider answers still closes its unanswered batch as unknown. Section 6 covers it afterwards when the batch never ran.
- Outside Batch Payment, a native batch that the wallet itself reported still reconciles when the account's code at that block cannot be read, as before.
- A call that the wallet altered (another approval amount) and sent on its own is not recognized as a piece of the batch.
- A batch whose owner's account runs code other than the pinned delegates, or that made more than 24 transactions in the window, is never classified.
- A group put back to its plan after several handed-out requests keeps "unknown" when nothing is prepared on it.
- Platform fee ledger (out of scope, fees untouched): a process without the token's catalog records a permanent `PLATFORM_FEE_WORKFLOW_UNREADABLE`.
- Doubles and loopback only: no real wallet, signature or transaction took part.

## 9. Specialist review

Read-only: flofi-workflow, flofi-security and flofi-wallet-execution, with a follow-up on their findings; then flofi-bridge, flofi-transfer-payments and flofi-admin-analytics, with a follow-up on theirs.
Every behaviour below was reproduced by a failing test before it was fixed; texts were only corrected.

| Severity | Finding | Fix |
|---|---|---|
| High | A self-call to an address without code succeeds and does nothing; the window called it executed, and a native payment would reconcile as paid | The account must be the delegate that reads the calldata, in that block. The reconciler refuses such a self-call for every batch with native value, also when the wallet reports it |
| Medium | The account acting through the Delegation Manager or an EntryPoint itself leaves no log the proof reads | Unproven |
| Medium | Ending a halted run turned "never ran" back into "may have executed" | The recorded proof is kept |
| Medium | A deadline not final yet, or one failed read, closed the run as unknown for good | Bounded wait at expiry; End answers "still in flight" until the deadline is final |
| Low | One transaction could complete two runs | Claimed under a lock per transaction, in every writer |
| Low | A wallet answer after a settlement was hidden; an answer under the wallet's own id was refused | The answer outweighs the settlement; its transactions are compared instead of its id |
| Low | A reverted copy hid a separate payment or an incomplete list of requests | Told as unknown |
| Medium | Follow-up: the claim on a transaction covered every person of the deployment, so a hash that somebody else reported first, or a bundle shared by sponsored batches, blocked its real owner | Only batches of the same owner on the same network; a sponsored one is identified by its operation, or, when the owner paid after all, counted once at reconciliation |
| Medium | Bridge, transfers: a log query refused with HTTP 400 in unknown words no longer reached the next provider of the bridge pool | It is that endpoint's refusal again, whatever its words or code; only what it says about the range is taken from it |
| Low | A read that failed late in a narrow bridge scan lost what the pass had covered | Kept |
| Low | Progress of a later discovery kept a recovery run's duplicate check from advancing | Progress counts from its own first block |
| Low | Admin: the audited basis of a release was always "archive"; a found transaction was neither named nor checked against other executions; three texts were outdated | Corrected |

## 10. Certification and acceptance

CircleCI status, the certified revision and the deployed one are on the pull request of this branch. Production acceptance is the owner's: the first two incidents settling by themselves, then section 6 if approved.
