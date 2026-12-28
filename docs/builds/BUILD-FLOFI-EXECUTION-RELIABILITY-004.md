# BUILD-FLOFI-EXECUTION-RELIABILITY-004

Residual defects of execution, reconciliation, performance and the execution cards, over `main` after BUILD-FLOFI-UFA-005. It continues
[RECONCILIATION-003](BUILD-FLOFI-EXECUTION-RECONCILIATION-003.md). No new engine, dependency, migration, variable, fee, sponsorship or authentication change.

**Certified implementation** (tests and CircleCI), **on-chain evidence** (public read-only calls) and **production acceptance** (after the deploy) are kept apart.
Production identifiers, amounts and transactions are not in this public repository; the owner holds them.

## 1. Result

| Scope | Root cause | Change |
|---|---|---|
| P01 wallet batches with an unknown outcome | The proof of a batch's window always asked for logs. The public Base endpoint answers an account's whole history and refuses every log query, so the proof never ended. The Support check then replaced that reason with "the owner's nonce advanced". Nothing asked again once the run had closed. | An account without code, whose every number in the window is one of its own transactions, cannot have been acted for by a contract: that case needs no log. The Support check states the window's own reason and names the transaction it found. The worker asks again by itself. |
| P02 slow preparation and status | Reads went out one by one, 250 ms apart on a public endpoint. An approval took 8.7 s, of which 0.85 s was the network. | Reads that do not depend on each other leave together, and reads waiting for their turn share one JSON-RPC envelope. Every check stays, in its order. An observation that changed nothing is written once. |
| P03 delivered, not final | The Across card did not say what had arrived until finality. The Dashboard waited for its timer when the page came back to the front. | "Delivered, awaiting final confirmation" with the delivered amount; "completed" still needs the network's finality. The Dashboard reads at once on return, as Chat and Canvas do. |
| P04 execution details | A disclosure repeated the card and showed internal data. | Removed in Chat and Canvas for every operation, PT and EN. The card keeps status, amounts, fees, explorer links, actions, and the reason of a request that was not sent. Records are unchanged in the backend and Admin. |
| P05 audit findings | See section 3 | Four fixed, one false positive |
| P06 notices | Long amber notices about token approval and delivery; "Exactly" in English; mixed separators | One short notice only where the delivery is not simulated or has no separate minimum. "Exatamente". Decimal comma in Portuguese on access limits and plan amounts. |

## 2. P01: what the worker does with a closed unknown batch

- Up to three runs per sweep, each at most once in 6 hours, for 90 days after it stopped. It reads the chain; it never sends, resends or closes anything.
- Proven that it never ran: an append-only fact beside the closed group. The run reads as an expired request and leaves the incidents. No record is rewritten.
- It ran: its transaction is recorded as evidence; the incident stays for the operator.
- It never ran, but the account made the same payment on its own in the window: FloFi cannot know whether it replaced the request. Written down once, not asked again, and the incident stays open.
- The wallet answered after the stop: an operator compares both; the worker does not ask.
- The operator procedure of RECONCILIATION-003, section 6, still works. Its approval step no longer gates a proven non-execution: the owner asked for automatic recovery in
  this build, and the worker adds only what the same proof shows.

On the chain, with the two production artifacts and the public Base endpoint (read-only, 2026-12-28): the larger batch is proven never to have run, with nothing in its
place; the smaller one did not run either, and the account made the same payment by itself. **Expected after the deploy:** the first incident leaves the list by itself; the second
stays until the owner says what that payment was. Neither counts as resolved until production shows it.

An account that is already a smart account still needs its logs: with an endpoint that refuses them its outcome stays unknown, and Support now says so.

## 3. P05: findings revalidated on this `main`

| Finding | Verdict | Change |
|---|---|---|
| FA-03 | Confirmed | A refused resend no longer fails an owner-paid operation: it stays in flight and is only observed, and reconciles if included later. One refused only for want of ETH is offered again once a minute, so adding ETH is enough. It closes as cancelled when its nonce is used in a finalized block and either no block since holds its event or the owner's own cancellation is what used it (no log query needed). `/approve` offers the cancellation meanwhile. |
| FA-12 | Confirmed | A batch with native value whose account code cannot be read, or whose receipt names no block, waits, and says for what. With that block's state gone everywhere, the code now is accepted only while the account used no number since. |
| FA-17 | Confirmed | With native value (a transfer or FloFi's fee) a self-call that does not decode to exactly the prepared calls is a mismatch, and so is one sent to a pinned delegate that reads the other encoding. Batches without native value keep the previous rule: their token logs prove them. |
| FA-25 | Confirmed | The minute of a chain proof is taken before the read, simultaneous requests share that read, and a full map drops one entry. |
| FA-27 | False positive | Resume refuses a group that holds a signature (`WORKFLOW_RUN_GROUP_SIGNED`), and the database refuses to plan it again (migration 0023). Both were already so in the audited revision, with a test (`solana-step-run.pg.test.ts`). |

The other findings of the audit are out of this build.

## 4. Performance

Local benchmark of the Across flow, same 250 ms pace, 25 ms latency, before and after:

| Operation | Before | After | RPC reads |
|---|---|---|---|
| Simulation | 6.9 s | 2.0 s | 31 → 10 requests |
| Preparing the approval | 8.1 s | 1.7 s | 33 → 9 |
| Preparing the deposit | 8.0 s | 1.7 s | 33 → 9 |
| Handing the request to the wallet | 1.7 s | 0.5 s | 7 → 2 |
| Status, approval | 2.0 s | 1.5 s | 8 → 6 |
| Status, deposit | 2.8 s | 2.3 s | 12 → 10 |
| Status, waiting for the delivery | 1.6 s | 0.7 s | 8 → 6 |

These are not production times. Production before this build: 7.6 s, 8.7 s, 9.3 s and up to 4.3 s. After the deploy they have to be read again. A dedicated endpoint
(`GRYLOO_RPC_READ_PROFILE=dedicated`) would remove the pace; it is the owner's configuration and was not touched.

## 5. Evidence

| Suite | Covers |
|---|---|
| `user-funded/batch-window.test.ts`, `wallet-batch-investigation.test.ts`, `workflow-runs/lost-batch-answer.pg.test.ts` | Proof without logs, its limits, the real reason, the automatic read |
| `server/bridge-read-turns.test.ts`, `server/router*.test.ts` | Shared envelopes, refusals, failover, unchanged checks |
| `user-funded/groups.test.ts`, `evm-reconcile.test.ts`, `decline-proof.test.ts`, `workflow-runs/user-funded-pass.test.ts` | FA-03, FA-12, FA-17, FA-25 |
| `domain/execution-ux-reliability.test.ts`, `components/execut*.test.tsx`, `editor-workflow-run*.test.tsx`, browser specs of Execute | P03, P04, P06 |

`execute-details-choice.test.tsx` tested only the removed disclosure and was deleted. Browser specs that opened it now read the card.

## 6. Limits

- The Dashboard's read on return to the page has no test of its own.
- `/approve` keeps its own disclosures: it is the signing surface.
- An owner-paid operation refused by the relay for another reason than its fee stays open until its owner cancels it, by design.
- A batch with native value sent by a wallet whose own contract uses an encoding FloFi cannot decode stays "needs attention": its bytes do not prove that the ETH moved.
  Batch Payments already had this rule.
- For a wallet's own contract that is not one of the two pinned delegates, the exact decoded calls remain the proof of a native payment.

## 7. Review

One round, three read-only reviewers (workflow, security, bridge). No blocking finding. Fixed after confirmation in the code: a universal delivery whose latest check failed was worded as
delivered; an endpoint that fails envelopes with another status was never asked read by read; two flows on one endpoint added up their paces; the allowance read was lost when an
observation stopped; a batch read by the wrong pinned delegate counted as paid; a cancellation depended on logs; missing ETH was final; the automatic read of a closed batch
repeated within the hour; a request without a preparation date was queued for nothing.
