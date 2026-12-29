# BUILD-FLOFI-UX-COPILOT-RELIABILITY-001

Corrections to the chat, the running Canvas and the wallet session. Base `018db9e6`. No new network, protocol, dependency, contract, signing power, fee, migration,
variable or production change.

## 1. Result

| Scope | Cause | Change |
|---|---|---|
| P01 chat | In a request of several steps, "half of my ETH" was dropped and a figure was asked for. The answer was read against an older question, so the same question came back. | The share stays a share, of the wallet or of the step before, until it is worked out in the browser. An open amount is asked once. A draft keeps the share. The model says whether a share is of the wallet or of an earlier step: one of the wallet, in a step a delivery would pay for, is asked and never swapped for the other. Changing a step quotes the next ones again. |
| P02 same plan everywhere | Nothing signs a plan other than the reviewed one: every store, the Review and the server stop at another revision. But the plan card and its Simulate button stayed under a request the chat had not finished, with no word that they were not that request. | The footer says that the open request is not in this plan. On Create, a question about the network keeps its own line, which already closes Simulate. |
| P03 network did not answer | Three RPC answers and the bridge quote were refused at the first failure. | A read is made again, a bounded number of times. A real refusal is not. Nothing that sends is ever repeated. |
| P04 action on the card | The action was a wide button away from the step it signs. | One round button under the running card, with the same handlers, locks and gates. |
| P05 panel | It repeated the amounts, fees, status and counters of the cards. | The transactions, "Back to Canvas" and "View in dashboard", plus what must be read before a signature and any observed amount no card states (what a position gave back, its fees). "Create new workflow" is in the footer. A finished run of several steps no longer has "Close" there, as one of a single step never had. |
| P06 session | A session that could not be read counted as no session, and the wallet was asked to sign again. | It is read once more, then the page says so. Only "none", another wallet's or an ended session asks for a signature. |
| P07 amounts | The proven amount was dropped before it reached the card, which kept its estimate. | A completed card shows the amount its record proved, in that asset's decimals. None when the record proved none. |

## 2. Rules

- **Where the action is.** Under the card only while V2's Canvas is open. With it closed, in the previous shell and on `/approve` nothing changed. There is always one place to sign.
- **What the button may be.** An action that can be pressed now, an open request (a spinner), or a check of an uncertain one. A closed action keeps its reason in the footer. No later step has a button.
- **What stays in the panel.** The Review, what an open wallet request asks, new minimums to agree to, the recorded reason of a refusal, a stopped run and its recovery. On a phone, any of these comes before the graph, and "Show step" in the footer leads to the button.
- **Which run the cards state.** Only one authorized for this very revision. Any other keeps its named action and its progress in the panel.
- **Chat.** No new capability and no phrase list. The model reads the request, and deterministic code works out the amount. No balance goes to the model provider.

## 3. Limits

- Telegram and WhatsApp still ask for the figure of a share in a request of several steps: they have no quote reader.
- Which RPC answer, and which failed session read, happened in the reported cases is inferred from the code. There was no production record to confirm it.
- The plan of the screenshots could not be reproduced as a silent substitution. Whether it was edited by hand is not known.
- The transactions of the earlier steps of a step-by-step workflow are in the dashboard: the browser keeps no hash of a completed step.
- A step that spends a delivery in another token is capped by the quote. What arrives above it stays where it arrived, and half of a delivery is half of the quote. The proposal says so.
- In a proposal already made, changing a swap does not move the limit of the step after it, except where that step spends the very token a bridge delivers. This is as before.
- When the model asks in its own words, with no question of FloFi's open, the footer has no request to speak of.
- No live model and no real transaction were used.

## 4. Evidence

Local, on closed replay and loopback only. CircleCI certifies the revision.

- **Unit.** The chat, agent, session, read recovery, run and Canvas suites that the change touches, with new cases for each correction.
- **Browser.** Two swaps where the second spends what the first delivered (approval, swap, reload), declined requests, reload and new visits, a batch payment, a single card, the
  recovery components, the bridge, Solana lending and Orca positions. Seen rendered at 1440 px and 390 px.
- **Review.** Workflow, security and wallet execution, once. No finding let anything be signed without its Review or sent twice. The confirmed ones were fixed, apart from those listed as limits.
