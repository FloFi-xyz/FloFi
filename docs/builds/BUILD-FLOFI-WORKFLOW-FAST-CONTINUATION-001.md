# BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001

Base `3b5dadbe` (main after [#415](https://github.com/FloFi-xyz/FloFi/pull/415), certified). A step no longer waits for the bridge before it to reconcile when the bridge's delivery is already verified and
usable for that step. The bridge goes on reconciling in the background. No dependency, migration, variable, service, replica or signing authority was added. Paths are relative to `apps/reference-dapp/src`.

## Result

Swap on Base → bridge to Arbitrum → deposit and withdraw on Aave, from the delivery until the deposit can be signed:

| | Before | Now |
| --- | --- | --- |
| Reported bridges (KAN-161, public chain data) | 11.4 and 13.8 min | |
| The same run on the chain doubles, with Arbitrum's measured times (`workflow-runs/fast-continuation.pg.test.ts`) | about 12.5 min | 15 s, one turn of the worker |
| The run is called completed | when the bridge reconciles | the same moment |

The second line is a test, not a mainnet execution. No real transaction was sent in this build.

## What the networks take

Public RPC, read only, 2026-12-31. Seconds from a block until FloFi's reader saw it at each point: least, median, most.

| Network | FloFi's own depth | Batch on Ethereum, 3 blocks deep | `safe` |
| --- | --- | --- | --- |
| Base (76 blocks) | 2.1 / 2.5 / 3.0 | does not apply | 15 / 32 / 95 |
| Arbitrum One (14) | 3.0 / 3.5 / 4.7 | 73 / 120 / 159 | 498 / 729 / 840 |
| Robinhood Chain (14) | 3.0 / 3.5 / 4.1 | 59 / 87 / 181 | 486 / 724 / 824 |
| Ethereum (7) | 27 / 27 / 41 | does not apply | 388 / 390 / 774 |

One of the sampled blocks left its chain: Ethereum's block 26750981, read at 14:53:11 UTC, was replaced by another twelve seconds later. That is why a delivery counts only at the network's own depth
and not when it is first seen. Solana went from confirmed to finalized in 1.2 to 2.0 s.

Where the time went before, for a bridge into Arbitrum:

| Part | Time | Now |
| --- | --- | --- |
| Deposit to inclusion on Base | 2 to 3 s | the same |
| Inclusion to delivery | the provider's, seconds | the same |
| Delivery to usable for the next step | 11.4 to 13.8 min, waiting for `safe` | 2 blocks |
| Worker, page and run looking again | 12 to 18 s, 15 s and up to 20 s, one after another | one of them is enough, see below |
| Delivery to reconciled | 11.4 to 13.8 min | the same |

Actions on one network never had this wait: their next step already started at the network's own depth (2 blocks, 3 on Ethereum, finalized on Solana).

## The rule

`domain/delivery-credit.ts`. A credit is a fact on the bridge's own durable record. Only the server writes it, after the bridge's own verifier proved the order, wallet, network, asset and amount on the
destination chain. A provider's status only names a transaction to look at. The next step then uses the amount that arrived, never the quoted one.

| Level | Means | The next step may be signed |
| --- | --- | --- |
| `CONFIRMED` | the delivery has the depth FloFi asks of its own transactions there | only if it takes an exact amount of the delivered token, and more of it than the wallet holds without the delivery |
| `POSTED` | Arbitrum One and Robinhood Chain: the block's batch is on Ethereum, three blocks deep (`NodeInterface.getL1Confirmations`) | yes |
| `FINAL` | the block is `safe`, or finalized on Solana | yes |
| `LOST` | another block stands in its place | no, and never again on this credit |

Why the first line is safe: if the network goes back, the wallet does not hold enough and that transaction fails. It cannot spend what the owner had before. What the wallet holds is read now, just before
the delivery and at the `safe` block, and the most is kept. While the bridge is observed it is read again within 45 s, and a reading older than two minutes allows nothing, so an RPC that stops answering
holds the step back. The credit is checked again before each wallet request, and before FloFi sends anything already signed. A second step that takes of the same delivery waits for `POSTED` or `FINAL`.

What is left: money of the same token that reaches the wallet after the last look and before the transaction is included, together with a reorganization that drops the delivery. For a batch open in an
outside wallet that time is at most the ten minutes the batch is valid. An ordinary step's prompt in an outside wallet has no deadline FloFi controls: there it ends when the delivery's block is `safe`.

`RECONCILED` and `COMPLETED` mean what they meant. A credited step is not reconciled, reports no received amount, is never green and does not count as completed. A run completes only when every step reconciled.

## Matrix

When the next step can be prepared and signed, after a bridge that delivers on:

| Network | Exact amount the wallet did not hold | Anything else | Reconciles | What holds the rest |
| --- | --- | --- | --- | --- |
| Arbitrum One, Robinhood Chain | 2 blocks | batch on Ethereum, 3 blocks deep | both sides `safe` | without the batch only the sequencer says the block exists |
| Base | 2 blocks | `safe` | both sides `safe` | no earlier proof of the batch is read |
| Ethereum | 3 blocks | `safe` | both sides `safe` | nothing comes between the block and the network's vote |
| Solana | finalized | finalized | both sides final | at most 2 s to gain |
| Bitcoin (delivery) | 6 confirmations | 6 confirmations | 6 confirmations | a block can be replaced and its coins spent again |

By action:

| Next step | From | Why |
| --- | --- | --- |
| Transfer, swap, deposit on Aave, another bridge, of a token | `CONFIRMED` | takes exactly the reviewed amount, or fails |
| A swap on Robinhood Chain | `POSTED` or `FINAL` | it may be signed for 0x to send later, when the wallet holds other funds |
| The network's own coin (ETH), and a bridge that unwraps WETH first | `POSTED` or `FINAL` | a transaction that cannot be paid stays pending, it does not fail |
| Repayment and liquidity | `POSTED` or `FINAL` | they take up to an amount |
| Withdraw, borrow, or a step that does not use the delivery | `POSTED` or `FINAL` | nothing in it depends on the delivery |
| A batch | as its first step, if that is the only one that uses the delivery | it runs whole or not at all |
| An operation signed before the delivery that FloFi sends, delegated runs, automations | reconciled | no owner looks at it again; unchanged |
| Two bridges in a row, step by step in the Editor | reconciled | its page follows one bridge at a time; a run does not have this limit |
| After a local swap, transfer, batch, Aave or liquidity action | its network's depth | unchanged |

By bridge:

| Bridge | Its delivery is seen | Note |
| --- | --- | --- |
| Relay, LayerZero, Across and LI.FI | at FloFi's depth | it was written down at the first block; a transaction the network only moved to the next block then ended the bridge as divergent |
| Across inside a wallet batch | at FloFi's depth, from the deposit status | the scan up to `safe` still decides the bridge |
| Mayan into an EVM network | at FloFi's depth | kept apart until `safe`; from an EVM network by CCTP the deposit must be `safe` first |
| Bitcoin origin (Relay) | at FloFi's depth | the deposit's six confirmations are only for reconciling |

## FloFi's own wait

- A page that shows a bridge goes on following it until its delivery is verified when another step waits for it. It uses the schedule that existed (2, 4, then 10 s, four and a half minutes at most), only while
  the page is in front, and no longer holds the card.
- The worker or a status poll that finds a new credit moves the run at once, and the open page offers the step without a reload.
- The next step is made ready in the same transaction that moves the run.
- No interval got shorter, and a single bridge asks nothing more. While a delivery is not final, each look reads its credit too: 3 or 4 RPC calls, 2 once it is posted. A bridge inside a wallet batch asks Across
  for its status on each look until the fill is found.

## When something goes wrong

- **The delivery disappears, or the record can no longer prove it:** the next step is refused as a wait. The Editor goes back to the bridge as "not confirmed". Nothing is offered or sent again.
- **The bridge fails or is refunded after all:** a next step no wallet was asked for is blocked, the run stops as partly done and Resume is not offered. One already in the wallet ends by itself first, at the
  latest at its own deadline. A page left open on the stopped step can neither sign it nor review it again for an hour, or until the run is ended.
- **Reload, another tab, closed page:** the credit and the step are in the records. Both tabs get the same step. The worker settles the bridge also for a stopped run.
- **RPC down:** the run stays as it is, and within two minutes nothing more is released on a credit that needs the wallet's balance.

The person sees "Delivered · awaiting final confirmation" on the bridge and the next step's own action. When the last step is done first, the workflow says the same until the bridge ends: it is not completed,
not edited and not started over meanwhile. No card was redesigned. Telegram, WhatsApp and the MCP panel say it too, and a stopped run with nothing reconciled no longer says that steps are done.

## Evidence

- `workflow-runs/fast-continuation.pg.test.ts` (PostgreSQL): the reported workflow with its times; batches and single steps; prior balance; lost delivery; a reading that is too old; a bridge that fails before, during and
  after the next request; stopped runs; two tabs; another wallet's delivery; the sweep; a wrong provider hint; an RPC that stops answering.
- `domain/delivery-credit.test.ts`, `server/delivery-credit.test.ts`: the rule and its reads.
- `automations/commitments.pg.test.ts`: what the run goes on to spend is held from then on, so another plan or a Guardian does not count on the same money.
- `universal-router/service.test.ts`, `mayan-swift-service.test.ts`, `router-service.test.ts`, `bitcoin-wallet/bridge-service.test.ts`: each record, a delivery moved one block, a reorganization and a corrupt log.
- `domain/sequence-restore.test.ts`, `state/workflow-store.test.tsx`, `state/flofi-conversation.test.ts`: the Editor and the chat, reloads included.
- `e2e/universal-bridge.spec.ts`: in the browser, a bridge hands over to a deposit on Aave while it settles, on a phone and a desktop, and after a reload.

## Limits

- The measured gain is on doubles with real network times. It was not measured on a real execution.
- For half an hour at most a `CONFIRMED` credit is read again. On a network whose `safe` block stands still longer, the step waits for the next level.
- `getL1Confirmations` was read on both Arbitrum chains and grows with Ethereum's blocks. It is Ethereum's depth, not its finality.
- A wallet that already holds enough of the token waits for `POSTED` or `FINAL`. On Ethereum that is still minutes.
- In the Editor's step by step the page itself holds the next step, reading the credit again every 15 s. The server's own check is for workflows it runs.
- For the chat: no new capability. It goes on by itself, as it did after a reconciled step.

## Releasing

Release while no workflow run has a bridge on its way: `SELECT count(*) FROM workflow_run_steps s JOIN workflow_runs r USING (tenant_id, run_id) WHERE r.state IN ('RUNNING', 'ATTENTION') AND s.state IN ('DELEGATED', 'UNCERTAIN')`
answers 0. Otherwise stop `flofi-worker`, move web and `flofi-api` together, and start the worker on this revision.

Why: web, `flofi-api` and `flofi-worker` read the same runs. A process on the earlier revision that meets a run this one moved past an open bridge stops it (`WORKFLOW_RUN_ORDER_INVALID`: ended if nothing before it reconciled, else
stopped), or calls it completed too early. The funds stay in the owner's wallet, and nothing is sent. The same holds for going back: only once `SELECT count(*) FROM workflow_run_steps WHERE state = 'UNCERTAIN' AND code = 'STEP_DELIVERED'` answers 0.
