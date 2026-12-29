# BUILD-FLOFI-EXECUTION-CONTINUITY-FIX-001

Branch `build/flofi-execution-continuity-fix-001` from `main` `a6bff7da`. Paths are relative to `apps/reference-dapp/src`. Source: the beta test of 2026-12-28 and KAN-18, KAN-126, KAN-154, KAN-156.
Certification is CircleCI's, on the commit of the pull request.

No dependency, migration, variable, protocol, fee, route or permission was added. No financial check, signature, Review or gate was removed or relaxed. Nothing is signed, sent or linked by itself.

## Causes and corrections

| Item | Confirmed cause | Now |
| --- | --- | --- |
| P01 | The reconciliation was right. The order was filled seconds after the source was final, then waited about 9.5 minutes for the destination network's own finality. That wait was worded as an unverified claim | It is named as the finality wait of that network (Execute, Canvas, history). Any other reason keeps the unverified wording. Finality, order, recipient, asset, minimum and canonicality checks are untouched |
| P02 | A sent step that was not yet final had no pointer that survived a reload; a bridge pointer was read once, before the wallet session was known; a lost answer to a Solana submission dropped the run | The pointer of a sent step is kept and proven by its durable record; an unread one is retried by the existing 15 s poll and when the wallet is verified. The same holds without a reload, when another workflow was opened meanwhile. A lost answer reads the record: followed when a signature is recorded, closed as not sent when the server proves it never arrived, else "unknown". Never signed or sent again. The next step simulates by itself, for a bridge too once its source wallet is verified, and that simulation opens no wallet prompt. A finished workflow stays on the Canvas and closes the chat's question about its last step |
| P03 | The continuing step and the status panel were both drawn, each with the count and the steps | One panel. The Canvas cards carry each step's state; "Check status" is secondary while a bridge settles by itself |
| P04 | A result covered the current step only and did not say so | In Simulate, a line per step: completed, simulated, price quoted only, not simulated yet, or simulated after an earlier step |
| P05 | A plan of an unverified wallet could not be saved from the chat: the card sent the person elsewhere. A wallet just added was not told apart from a verified one | The card asks for the proof of exactly that wallet, then does the same save once. Credentials offers the proof after "Add wallet". Ending the session of a previous account re-reads it first |
| P06 | A signed-in page whose account the server did not see was drawn as a page without an account, so each wallet got its own Connect | One connection. An unread account says so and offers a retry, in Automations, My account, the chat and the Canvas card. Without an account there is one Connect; another wallet's section appears only to end a link it already has. A sign-in wallet that is shown but not connected is offered to be connected |
| P07 | A draft card is not a workflow step yet, so the connection was refused with the message for choosing the same step twice | A ready draft is added and connected; an incomplete one says which field is missing. Cycles, duplicates and incompatible links are still refused |
| P08 | An ended sign-in read as "simulation failed"; a missing network fee and a silent network shared generic titles; the refused step was not named | Each has its own title and action, and the step is named. An unknown cause stays unknown. The chat's question stands out in its answer |
| P09 | The paying wallet and the recipient were not beside the authorization | "From wallet" and the whole recipient, from the simulated order. After a wallet switch, the other wallet's order is not shown. No new confirmation |
| P10 | A history status the server failed to read counted as "nobody is signed in": the list was emptied and the address lost its conversation. The list was read without naming the page's account, so a page open for one account could list the titles of another one signed in from another tab | What was known stays and is asked again. Every history read names the page's account, and another account's is not answered. Once nobody is signed in, kept conversations are not listed. The sidebar says when a sign-in, or a reload after another account signed in, is needed. Execution history opens on Workflows; transfers of the wallet are under All, Received and Sent |
| P11 | Claude, ChatGPT and MCP connections existed and were hard to find | A link on the start page and what any other agent needs beside the address. In the tester's own prints the chat already named what it could not do |

Owner's request of 2026-12-28 on the same screens: the chat's Review card has no Technical details (the Review panel, Execute and the history had lost them before), and the texts of the chat, Simulate, Review and Execute are one short line, without reassurance or internal words. Amounts, minimum, network and FloFi fees, permissions, recipient and warnings stay. Quote expiry, route limits and fees already inside the quote are no longer on the chat's card; its received amount already counts those fees.

Already corrected before this build, and left as it was: the bridge reconciliation (KAN-156, #394), one verified session across pages (#395), and #385, #390, #392. The tester's session ran before #395 was deployed.

## Chat capability

Saving the plan on the Canvas from the chat now continues through the wallet's proof (existing `PLAN_SAVE` row of the tool catalogue). The model asks for nothing and takes no consent: the person presses the card and signs in the wallet.

## Limits

- A later step is simulated on its own turn: its input exists only after the step before it delivers.
- The finality of the destination network sets how long a bridge waits. FloFi does not shorten it.
- Without a FloFi account, one Telegram chat follows one wallet at a time.
- A browser holds one verified wallet per ecosystem.
- Signing in with a wallet already saved in another account opens a separate account. Joining them is a sign-in policy, not decided here.

## Deployment

No migration, variable or configuration. After the owner's deployment, the tester's operation is checked read-only and the same three steps are prepared for a new test.
