# BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001

A new visit or conversation carries nothing of an earlier one, a simulation is said once, and the round button opens the wallet. Branch
`build/flofi-workflow-state-isolation-001` from `main` after PR #406. No new dependency, migration, variable, network or execution path. Fees, limits, custody and every
wallet confirmation are as they were: nothing on the server changed.

## Causes and fixes

| # | Problem | Cause | Now |
|---|---|---|---|
| 1 | Home opened an earlier transaction | BUILD-FLOFI-PRODUCT-FIX-009 kept the account's last workflow in the browser and put it back on every new visit | A new visit is empty. Only a tab the browser itself brings back continues its own conversation. The old records are deleted. |
| 1 | An earlier run stood on a new conversation | A run of another workflow was attached before the conversation's own record was read, and a recovered run took the page away from Home | From its first render a conversation shows only the run of its own workflow. Any other stays in Execution history. |
| 1 | A request typed after the logo joined the old plan | The logo showed Home over the plan still open | The logo starts a new conversation when there is one to leave; it stays in Recents. A plan drawn only on the Canvas is kept. |
| 2 | "Repeat a saved plan" on Home | A loose label | Removed. The saved plans' own buttons stay, and open only when pressed. |
| 3, 4 | Two "Swap" cards, and limits repeated | The simulation's panel listed the plan again under the plan | The estimate is on the step's own row and one line says the estimated network fee. The Canvas has a small card: what leaves, what comes back, the fee. |
| 5 | "Check your operation" before the wallet | The Review was a step to open before the button that signs | The round button opens the wallet. The Review is one press away beside it (ⓘ), and a first signature is not offered when it cannot be read. |
| 6 | Execute's panel repeated amounts and permissions | The same Review panel | A compact card at the top right: one state when there is one, and the links that apply. |
| 7 | Expiry said in the chat, the Canvas, the card and the footer | Each surface wrote its own | One message, and the round button becomes a refresh. |
| 7 | The first simulation sometimes did nothing | On opening, the page reads the wallet this browser remembers, for at most 2.5 seconds. A press before that failed for want of a wallet; the wallet's arrival then cleared the error, and nothing had simulated | The press waits for that read and runs once. Nothing is retried. |
| 8 | "Half" asked again and again | FloFi understood the share, could not leave the fee reserve from it, and repeated the question without the reason | It says why, keeps the share and every other detail, and uses it once the balance allows. The bridge still spends what the swap delivers. |

The cause of the first simulation was reproduced in a browser with a wallet that answers late: the test failed on the earlier code and passes now. The hosting logs of the last day
(Vercel and Railway, read only) held no error of a simulation, which fits a fault of the page. Other causes of a first failure cannot be excluded from logs alone.

## Where the rest is read

Minimum, slippage, who may use a token and up to how much, the maximum fee and who pays it, recipients in full, expected confirmations and a position's or leveraged position's terms
are in the details of each value, on the plan's rows or beside the button. Beside the amounts stays only what a person cannot go without: a health factor, the leverage and
liquidation price, and warnings that need attention.

## Before and after

Closed loopback harness, Portuguese; no real funds. The harness has no price for the swap card itself, hence its "quote" note.

| | Before | After |
|---|---|---|
| Chat, simulated | ![](evidence/workflow-state-isolation-001/before-chat-simulated.png) | ![](evidence/workflow-state-isolation-001/after-chat-simulated.png) |
| Canvas, Simulate | ![](evidence/workflow-state-isolation-001/before-canvas-simulate.png) | ![](evidence/workflow-state-isolation-001/after-canvas-simulate.png) |
| Canvas, Execute | ![](evidence/workflow-state-isolation-001/before-canvas-execute.png) | ![](evidence/workflow-state-isolation-001/after-canvas-execute.png) |

After only: [expired](evidence/workflow-state-isolation-001/after-expired.png), [details, dark theme](evidence/workflow-state-isolation-001/after-details-dark.png),
[phone](evidence/workflow-state-isolation-001/after-phone.png).

## Review

One round: flofi-workflow, flofi-security and flofi-frontend-ux. They read the source, not the diff or the pictures, which were outside what they may open.

- Fixed, each checked in the code first: in the chat the details were missing beside the button once a run existed or a Review was refreshed during an execution; warnings before the
  first signature were missing from the Canvas's details; "Continue to swap" had no details (already so on `main`); a send, a supply or a pool deposit would have been said as "You receive";
  one error said twice in the chat; a paragraph about authorizing beside a button that signs; positions and leveraged positions outside the layout; a Batch Payment listed payment by
  payment; a swap quoted when due losing its token's name; a refresh drawn as a flask; the fee of one step read as the whole workflow's; a run's status dropped when the
  wallet came back during a reload (already so on `main`); "New conversation" on `/approve` keeping the earlier identity.
- Found by this build's own browser tests and fixed: an empty card where a simulation has nothing to show, and the Execute card's links too dark to read in the dark theme.
- Not changed: steps the chat drafted without an amount are not kept with the conversation when it is left. "New conversation" already did this, and keeping the old plan on Home is what
  this build removes.

## Limits

- The logo used to go back to the open workflow, by design and with a test of its own. It now leaves a conversation in Recents and starts an empty Home; the test proves both halves.
  Back and the other pages still keep the open workflow.
- A plan drawn only on the Canvas, in a tab that was closed, is not put back in a new tab.
- An execution still unresolved is found in Execution history from a new visit, not on Home.
- An address with `?c=` opens the conversation it names: the browser's address completion can suggest one.
- Paying the network fee in USDC through a FloFi Wallet keeps its consent card: that wallet shows no confirmation of its own.
- A runtime that only knows the most a fee can be says "at most" instead of an estimate.
- Real wallets, live quotes and a live model were not used. The owner's acceptance on mainnet comes after the deploy.
