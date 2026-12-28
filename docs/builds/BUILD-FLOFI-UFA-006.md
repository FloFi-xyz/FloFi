# BUILD-FLOFI-UFA-006: Universal Authorization

Base `e9e2ea59` (PR #392). P01 to P07 only. No migration, dependency, environment variable, platform fee, contract, network, protocol, custody or delegation change. No layout or CSS change.

## Status

| Part | State | Where |
| --- | --- | --- |
| P01 Authorization context | Done for a plan that several balances pay for | `domain/authorization-terms.ts` |
| P02 Financial review | The lines the chat already has. No new screen, by the owner's decision | `fundingNotes` in `domain/copilot-conversation.ts` |
| P03 Signatures | The groups that were there, unchanged. One count, always "at least" | `signaturesAtLeast` |
| P04 Integrity | Done | `workflow-runs/run-authorization.ts`, `editor/approval.ts`, `limitAsked` |
| P05 Continuity | Done | `workflow-runs/funding-reservation.ts`, `automations/commitments.ts` |
| P06 Chat | Reviewed, started and followed from the chat. Signed on the approval page. The Canvas is never needed | `components/funding-run-action.tsx` |
| P07 Acceptance | Done with scripted models, a disposable PostgreSQL and mocked chains | See the table below |

## What is agreed

The terms of a plan are one document: the wallets, what each step takes, from which network and asset, the least it brings, who is paid, which step waits for which, the most that leaves each balance, how each
network fee is paid, the limit when there is one, and the least number of wallet requests.

1. The page builds it from the workflow and the figures of the plan it proposed, and sends it with the press.
2. The server builds it again from the workflow it received. Another text is refused, and nothing is created.
3. The server writes it in the approval, which the database never changes. The run writes it as an append-only event in the transaction that creates it, and only for the very wallets it names.
4. Each group is compared with it after it is prepared from fresh quotes, before it is stored or handed to anybody.

| What is prepared | What happens |
| --- | --- |
| As good as what was agreed, or better | It goes to the wallet, with no question |
| Less than the least agreed, or a least nobody had said | The new bound is shown on the approval page. Nothing is stored or handed out until it is accepted |
| A fee that a token pays, beyond what was set aside, or where the coin was to pay it | The same |
| The coin's own fee above its estimate | The wallet shows it. Inside a limit it is asked too |
| Another asset, recipient, a larger amount, or not the exact one | Refused. No answer makes it valid |

The figures come from the owner's own page. A page that changed them could only change what its own owner is asked again. Without figures (a reload, or 10 minutes later) they are unknown: they bind nothing, and
the least of each step is asked for before it is signed.

## A limit

"At most 100 dollars, fees included" that FloFi cannot work out is a question now, with one button: "Add the fees on top". Before, the whole amount was proposed with a note. This holds on the web and in the
channels, for one step, several steps and a change of a step. The limit of a plan stays in the browser with that very plan: when its fees are not known any more, the plan does not run.

## Fees of a plan

The limit left by UFA-005 is closed. When a run is created, every step must have a way to pay its own network from what the wallets hold then, in the order they run. Otherwise there is no run:
`FUNDING_FEE_UNPAID` when it is missing, `FUNDING_FEE_UNREAD` when nobody can tell. What a token has to pay is held with the plan until its step ends, so a second plan cannot spend it first. The coin of a network
is checked and not held.

## Reused

The approval handoff and its immutable context, the run's append-only events, the execution groups and their preparation (EIP-5792, EIP-7702, ERC-4337, Privy, Solana), `feeWay` and the plan of UFA-004 and
UFA-005, the wallet locks and commitments.

## Acceptance

| Criterion | Test |
| --- | --- |
| The terms say every material part, and change with it | `domain/authorization-terms.test.ts` |
| The server refuses other terms, and writes its own copy | `editor/editor-run.pg.test.ts` |
| Kept whole, for the longest plan, and for its wallets alone | `workflow-runs/run-authorization.test.ts` |
| Withheld, accepted or refused at preparation. The run can still be ended | `workflow-runs/authorization-run.pg.test.ts` |
| No wallet is asked before the answer | `components/workflow-run-panel.authorization.test.tsx` |
| Fees checked and held, and two plans for one balance | `workflow-runs/funding-reservation.pg.test.ts` |
| A limit is asked about | `domain/funding-plan.test.ts`, `channels/core/conversation-agent.test.ts` |
| The page and the server agree on the terms of a real plan | `e2e/chat-agent.spec.ts`, desktop and mobile |

## Limits

- Only a plan that several balances pay for carries terms. A workflow authorized in place is bound by its hash and its groups on the server, and its minimums are compared in the page, as before.
- A step signed in its own flow has that flow's Review as its approval. It is not compared with the terms.
- A plan is signed on the approval page and not inside the chat.
- The chat does not show the least that a bridge brings to a payment. It is agreed to all the same, and shown when it gets worse.
- The coin that pays a network is not reserved. Every wallet keeps a reserve of it, and it is checked again at each preparation.
- The fee of a step is an estimate until it is prepared.
- No live wallet, provider, model or settlement was exercised.
- For the chat's catalogue: no new tool. Accepting a new bound is a press on the approval page, never a message.

## Activation

None of its own. A run started before this has no terms and keeps the rules it had. A page left open from before is refused until it is reloaded.

## Handoff for UFA-007

`AuthorizationTerms` is the one place that says what a plan may do. A route chosen later must build new terms, never change the ones of a run. To hold the workflows authorized in place to terms too, give
`startEditorRun` their `review` from the Review they already show, and answer `changes` in `continueGroup`.
