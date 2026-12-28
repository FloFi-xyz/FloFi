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
| Another asset, recipient, a larger amount, not the exact one, or something that cannot be read | Refused. No answer makes it valid |

The bound that is asked for has room: a quarter of a percent of what arrives, and a quarter of a fee. A fee is one for its whole group. A run can agree to 24 new bounds, no more. The approval is claimed only
by the wallets the terms name: another one of the account leaves it open.

The figures come from the owner's own page. A page that changed them could only change what its own owner is asked again, or let a plan of theirs start past their own limit: the server checks the form of the limit
and that every fee is known, and does not work it out again. Without figures (a reload, or 10 minutes later) they are unknown: they bind nothing, and
the least of each step is asked for before it is signed.

## A limit

"At most 100 dollars, fees included" that FloFi cannot work out is a question now, with one button: "Add the fees on top". Before, the whole amount was proposed with a note. This holds on the web and in the
channels, for one step, several steps and a change of a step. The limit of a plan stays in the browser with that very plan: when its fees are not known any more, the plan does not run. A limit the balances do not reach is answered about the balances. When a higher fee is
accepted, the question says that the limit may be exceeded.

## Fees of a plan

The limit left by UFA-005 is closed. When a run is created, every step must have a way to pay its own network from what the wallets hold then, in the order they run. Otherwise there is no run:
`FUNDING_FEE_UNPAID` when it is missing, `FUNDING_FEE_UNREAD` when nobody can tell. What a token has to pay is held with the plan until its step ends, with what its owner agrees to since, so a second plan cannot spend it first. The coin of a
network is checked and not held.

Two estimates of UFA-005 were too low for this and changed. What is set aside for Circle covers what its permit asks for: on Ethereum at 1 gwei and 4,000 dollars, a payment sets aside 10.60 USDC, not 2.08. Inside
a limit, the coin counts as the most a wallet is asked to allow. The floor of half a dollar stays, so at the usual gas price of Base and Arbitrum nothing changes.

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
| No wallet is asked before the answer | `components/workflow-run-panel.authorization.test.tsx`, `components/flofi-wallet-circle-flow.test.ts` |
| Fees checked and held, and two plans for one balance | `workflow-runs/funding-reservation.pg.test.ts`, `domain/network-fees.test.ts` |
| A limit is asked about | `domain/funding-plan.test.ts`, `channels/core/conversation-agent.test.ts` |
| The page and the server agree on the terms of a real plan | `e2e/chat-agent.spec.ts`, desktop and mobile |

## Review

One round on `29a6d6de`: `flofi-workflow` (8 findings), `flofi-security` (8) and `flofi-wallet-execution` (8). None critical or high. Each was confirmed in the code first, and many were the same in two reports.

| What was wrong | Now |
| --- | --- |
| Accepting a higher fee for a group of several steps kept more than was shown | One fee for the group, replaced and not added |
| The channels still proposed a limit with the fees on top when a button or a balance completed the request | Asked wherever the request is completed |
| What was set aside for Circle was less than its permit asks for | Worked out from the permit's own limits |
| A plan was refused when gas rose 1% between the review and the claim | What was agreed is kept while it is at least four fifths of what is needed now |
| Another wallet of the account used the approval up | The wallets are compared before the claim |
| "Not now", or a refused mismatch, went on to load the step in its own flow for a FloFi Wallet | Said, and nothing is loaded |
| New bounds could be written without end | 24 for a run. One already agreed to in another tab writes nothing |
| A step added on the Canvas to a plan could make it impossible to run | A withdrawal, a loan and a step after the exact one are counted. What arrives is counted once |
| The limit was lost in a browser that keeps nothing, or when a server reordered the plan | Kept in the page, and compared by content |
| Something that could not be read passed as agreed | Refused |
| A route's own charge could not be told from gas that moved | It is a figure of its own in the terms |
| A renewed fee was not held, small moves asked again, and the wrong dollar token could be named | Fixed |

A second, short look of `flofi-security` and `flofi-wallet-execution` at the fixes (`b92a1fa4`) found the four and three medium ones closed, and six low ones, fixed too: the last ones of the table, the limit with two
tabs open, its notice when only a minimum gets worse, a delivery to Bitcoin, the priority fee of Circle's permit, and the rent of a payment on Solana.

`flofi-automations`, `flofi-channels`, `flofi-chat`, `flofi-frontend-ux`, `flofi-infrastructure-ci` and `flofi-data-privacy` were not run: three reviewers is the most for a scope. The two lines of channels and the limit
question were read by `flofi-workflow`, and the isolation of the terms by `flofi-security`.

## CI

Three things that were not of this build stopped its certification, and are fixed here.

- The type check ran out of memory, in CircleCI and in Vercel's build. `main` already used nearly all of the 5 GB heap (1.69 million types), and this build adds 0.4%. The heap is 6 GB now. A whole `next build` with it was
  measured at 5.8 GB in all, on runners of 8 GB.
- `e2e/delegated-execution.spec.ts` expected a run of the next Monday in the budget of this month, which is false from the last days of a month: today it is January 4. It now reads from the ledger which month the
  spend was counted in, and expects the card of this month to say so.
- `e2e/universal-bridge.spec.ts` empties the server's folder before each test, and failed once because the server was still writing to it (`ENOTEMPTY`, before any page was opened). It tries again now. The race was
  reproduced apart from the suite: 1 in 60 without the retry, none with it.

## Limits

- Only a plan that several balances pay for carries terms. A workflow authorized in place is bound by its hash and its groups on the server, and its minimums are compared in the page, as before.
- A step signed in its own flow has that flow's Review as its approval. It is not compared with the terms.
- A plan is signed on the approval page and not inside the chat.
- The chat does not show the least that a bridge brings to a payment. It is agreed to all the same, and shown when it gets worse.
- The coin that pays a network is not reserved. Every wallet keeps a reserve of it, and it is checked again at each preparation.
- The fee of a step is an estimate until it is prepared.
- On another browser the limit of a plan is not known. Its amounts are the reduced ones all the same, and what is not known is asked, except the coin's own fee.
- A Batch Payment added on the Canvas to a plan that several balances pay for keeps that plan from running, and it says so.
- That the coin covers a step is still told from twice an ordinary fee. The preparation checks the exact figure.
- No live wallet, provider, model or settlement was exercised.
- For the chat's catalogue: no new tool. Accepting a new bound is a press on the approval page, never a message.

## Activation

None of its own. A run started before this has no terms and keeps the rules it had. A page left open from before is refused until it is reloaded.

## Handoff for UFA-007

`AuthorizationTerms` is the one place that says what a plan may do. A route chosen later must build new terms, never change the ones of a run. To hold the workflows authorized in place to terms too, give
`startEditorRun` their `review` from the Review they already show, and answer `changes` in `continueGroup`.
