# BUILD-FLOFI-CHAT-EXECUTION-UX-001

One execution experience in the chat and on the Canvas. Base `4246aed9`. Presentation only: no new engine, network, provider, dependency, contract, signing power,
fee, migration, variable or CI job.

## 1. Result

| Scope | Change |
|---|---|
| P01 chat | The plan card is the execution card. Each step shows its state, its transactions with their explorer links, and the amount its record proved. The round wallet button is beside the transaction it signs. Wallet and settlement notices the card already shows are not repeated as messages. A run authorized on a card or a row is followed by the conversation, as one answered there is. |
| P02 simulation | One round flask under the last card simulates the whole workflow. After a valid result an arrow there leads to the authorization. A whole-workflow Review keeps the flask beside it as the secondary control; any other workflow offers it again when the result expires or stops applying. The Canvas footer has neither. The results card is unchanged. |
| P03 execution panel | Removed in every state of Execute. What stays is the transaction links, "Back to Canvas" and "View in dashboard". |

## 2. Rules

- **Review before a signature.** The first press of the wallet button opens the Review in a dialog. Its confirmation calls the same handler, with the same locks and checks. With no Review to show, no signing button is offered.
- **Continuing.** The next request of a run already reviewed needs no new dialog, as before. A new quote, minimum, recipient or fee cap is read and accepted first.
- **What is still written.** A refusal, an expired Review, new minimums with the run's figures, a stopped or uncertain run and its recovery.
- **One place to act.** In the chat, the footer gives up its action only while a row shows one.
- **Which run a row states.** This plan's current run, or the record of a step this sequence completed. Never the run of an earlier edit.
- **Previous shell and `/approve`.** Unchanged.

## 3. Limits

- The links of the earlier steps of a step-by-step workflow last while the page is open. After a reload they are in the dashboard, as before.
- An action that is closed (for example a simulation that may not be authorized) keeps its disabled button and its reason in the footer.
- The round buttons grow as the Canvas is zoomed out, up to 1.8 times, so they stay near 40 px. Below about 55% zoom they are smaller.
- No live model and no real transaction were used.
