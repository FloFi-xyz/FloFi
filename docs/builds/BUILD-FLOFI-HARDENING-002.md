# BUILD-FLOFI-HARDENING-002

Five financial gaps left after UFA-004 to 007, EXECUTION-RELIABILITY-004 and the compact Review (#396). Base `d6b2e24a`, which includes #400. No new network,
protocol, dependency, contract, signing power, migration, variable or production change.

## 1. Result

| Scope | What was left | Change |
|---|---|---|
| P01 real spending limit | The server compared the limit with a figure the page stated and nobody worked out again. A page could leave a fee out. FloFi's fee on top of a payment was not in the budget, and a prepared FloFi fee was never compared with what was agreed. | `provenSpend`: the last amount, FloFi's fee on top of it and every network fee paid in the very asset of the limit. The server refuses a figure below it (`AUTHORIZATION_LIMIT_UNPROVEN`). A prepared FloFi fee above its rate, or in another asset, is not what was agreed. |
| P02 reserve of the network's coin | Fees paid with a token were held (#393). Those paid with ETH or SOL were checked and not held, so two plans could count on the same coin. | The same record holds both. It is the estimate until a step is prepared, then the most it was prepared with, and nothing where a token or FloFi pays. |
| P03 funds after a bridge | The next step counted on what was sent less the slippage. A dollar of another issuer counted at 101%, and an asset of another kind skipped the check. | It counts on the least the agreed quote guarantees. Without a quote, only the same issuer counts, and any other asset is nothing. |
| P04 limits in the compact Review | #396 removed the max slippage, the fee included in the quote and the validity along with the technical section. | One short row for each, from the same projection. Minimum, highest network fee, FloFi's fee and permissions were already there. No "Technical details". |
| P05 old operation sent again | An operation refused for want of ETH was offered once a minute for as long as its nonce was free, days after its owner signed it. | The same bytes are offered only until the preparation's own time (24 hours) or the end of the run, whichever is first. After that it is only observed, and its owner can cancel it. |

**Already delivered, not changed:** after a bridge delivers, a step bound to it uses the amount proven at the destination (`received-amounts.ts`, `bridge-delivery.ts`). A payment of an exact amount
keeps that amount and is simulated on the balance it finds. Neither starts before the delivery is proven. A step waiting for a delivery starts no second payment. Tests of UFA-004 and UFA-005 cover both.

## 2. Rules

- **Limit.** Same contract on the same network, never a symbol or a price. What another asset pays stays in the figure the page showed: it needs a conversion, and nothing on the server proves
  one. It is the person's own bound, for their own wallet. A later figure above what was agreed still asks for a new agreement to that change alone, as before.
- **Coin.** Every wallet already keeps a reserve for fees (0.0005 ETH on L2, 0.01 ETH, 0.01 SOL). Open work takes its gas from that first, and only the part above it is
  shown as reserved. Nothing is kept twice. A new plan sees all of it.
- **Release.** Gas and tokens are let go when the step ends. An uncertain step keeps its own.
- **Old operation.** Never a new signature, never failed while its nonce is free. If somebody else submits the bytes, it reconciles. Operations signed in stages keep the deadline they have on chain. One
  that waited for a slow bridge is first sent when the delivery is proven, as before, and its 24 hours to be sent again count from there. One
  never sent before its run ended (7 days) is not sent at all.

## 3. Evidence

Each new test was run against the code of `d6b2e24a` and fails there.

| Suite | Covers |
|---|---|
| `domain/authorization-terms.test.ts`, `domain/funding-plan.test.ts`, `editor/editor-run.pg.test.ts` | P01: limit, prices around 1 USD, FloFi's fee, refusal by the server |
| `automations/commitments.pg.test.ts`, `workflow-runs/funding-reservation.pg.test.ts`, `workflow-runs/authorization-run.pg.test.ts` | P02: two plans on one balance, uncertain, release, prepared figure, a wallet with less than the reserve |
| `workflow-runs/funding-reservation.pg.test.ts` | P03: quoted minimum, cap, another issuer |
| `components/conversation-cards.test.tsx` | P04: each limit once, none invented, PT and EN |
| `workflow-runs/user-funded-pass.test.ts` | P05: last send, observation, cancellation, first send after a slow bridge and after the run, no time is no permission |

## 4. Limits

- Gas is an estimate until a step is prepared. A run started before this build has no estimate of its coin on record: it holds it from its first preparation on.
  Where the price of gas could not be read there is no figure to hold: the plan needs the whole reserve to start, and holds nothing until a step is prepared.
- The page sees only the part of other work's gas above the reserve. With very little coin it can offer a plan the server then refuses for its fee. Nothing is sent.
- What another plan holds is checked when a plan starts, not each time one of its steps is prepared. That is how token fees already work.
- The server proves the limit it is sent, in the limit's own asset. A page can still send none, and a run of one step has no terms: what such a page leaves out bounds only its own person,
  whose wallet signs each step.
- An operation that a pause, an outage or a slow bridge kept from being sent for more than 24 hours is still sent for the first time within the 7 days of its run.
- The validity is the time the Review itself gives. No real transaction, signature or production record was used.
