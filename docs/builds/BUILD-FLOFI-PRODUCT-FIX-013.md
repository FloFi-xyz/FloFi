# BUILD-FLOFI-PRODUCT-FIX-013

Jira KAN-143, KAN-144, KAN-145, KAN-146 and the report of 2026-12-27 in KAN-126, and nothing else. Branch `claude/festive-wright-l6upuv` from `origin/main` `b53fc805` (merge of
[PR 384](https://github.com/FloFi-xyz/FloFi/pull/384), certified). Paths are relative to `apps/reference-dapp/src`. Certification is CircleCI's, on the commit of the pull request.

No dependency, migration, variable, protocol, network, fee, scheduler, delegation or Privy policy was changed. No signing confirmation was removed.

## 1. By ticket

| Ticket | Cause | Now |
| --- | --- | --- |
| KAN-143 | Just before the wallet FloFi asks Relay for the same quote again. Any failure of that one read stopped the bridge, the Review then dropped the accepted quote (the dash), and the log kept no cause | A failure that passes (too many requests, a server error, a dropped connection, an unreadable answer) is asked once more. If it still fails nothing is sent, and the accepted quote stays with its estimated BTC, minimum, fees and validity, can be tried again, and the log has the provider's code. When Relay refuses the bridge (no route, below or above its limit, no liquidity) that is what the person reads |
| KAN-144 | The fields of an edit are rebuilt from the official token list, which a server that has just started has not loaded. The page of automations never loaded it, so cbBTC lost Edit and ETH kept it. A buy saved from a workflow or as an operation names no token of its own and never had Edit | The page loads the list its rules need (3 seconds at most) and Edit is there. A buy without a token of its own is edited, or used again, as the operation it is, and keeps its slippage limit. When the list cannot be read, the card says so in the place of Edit |
| KAN-145 | Every workflow composed for a link or an automation has the same local id and revision. A purchase stopped after its approval was taken for the new one: its execution was shown as restored and in progress, and Simulate renewed the old quote, so the Review said that the workflow had changed, every time | The whole workflow is compared. A purchase that got no further than its approval belongs to its own workflow only: another one neither shows nor renews it. It comes back with its own |
| KAN-126 | A transfer from Telegram waits for "Choose how to authorize". Before the choice the page already sent the previewed cards as the applied proposal, and the server refused them: HANDOFF_WORKFLOW_MISMATCH beside "Loading your exact proposal" | Only a workflow the claim or the run loaded is sent. Before the choice nothing is sent and nothing says it is loading. The server's check is the same |
| KAN-146 | The Canvas did not know where its workflow came from | One line: the automation, network, operation, date on the automation's clock and state. In the Chat, beside the Canvas, and on the Canvas where the Chat is not on screen |

## 2. What did not change

- An earlier swap that may still settle (prepared, sent, pending, unknown, or a relayed 0x trade) still blocks a new one with `ATTEMPT_ALREADY_ACTIVE`, whichever workflow is open.
- An expired quote, another workflow, another wallet or a Review that was not accepted still needs a new Review. The quote kept after a failed re-check goes through the same checks, and the server
  checks the route again before any wallet request.
- The second question to Relay is a read of the same intent. A timeout is not repeated.
- A Review binds the exact bytes of its workflow. The same purchase reopened with its fields in another order gets its own run, after its earlier record is read again: once its swap was requested, no second run is made.
- Rules that ask every time have no standing authority, so a larger amount needs none: each date is confirmed, simulated and signed as before. Rules that run by themselves are not edited here.
- An edit keeps the rule, its history and its dates. An open proposal stays when only the name changed, and a date already proposed is not proposed again.
- The automation's name and date are read for the wallet that claimed the proposal. Whoever only has the link does not get them.

## 3. Evidence

| Ticket | Suite |
| --- | --- |
| KAN-143 | `server/universal-router/bitcoin.service.test.ts`: 1 USDC on Solana to BTC with simulated Relay failures |
| KAN-144 | `automations/market-monitoring.pg.test.ts`: list not loaded, list unreadable, buy saved as an operation, edits with an open proposal |
| KAN-145 | `state/public-testnet-store.test.tsx`: two purchases with the same local id, and one that may still settle |
| KAN-126 | `components/approval-sign-in.test.tsx`: before the choice, after it, and a real mismatch |
| KAN-146 | `appv2/automation-reference.test.tsx`, `automations/approval.pg.test.ts`, `e2e/automations.spec.ts` (desktop, phone, reload, back to the Chat) |

## 4. Review

One round: flofi-workflow, flofi-security, flofi-bridge, flofi-automations and flofi-frontend-ux, three at most at a time.

Fixed after checking them in the code: the quote also disappeared after a confirmed approval; the chat gave no reason when the same failure came twice; where the web server asks the API, a
recurring operation lost the name of its automation; a change of schedule alone still failed without the token list; the list was read once for each amount instead of once for each network; a swap
saved as an operation asked for workflow runs it does not use; the network switch followed the hidden purchase; another purchase opened in the same visit still showed the earlier one; Use again dropped
the slippage limit of a swap saved as an operation; the page waited for a list no rule on it needed, and called a token that left the list a passing failure; the line said that a review was waiting when there was
none; its date in English could be read with day and month swapped.

Not taken: comparing the workflow by content instead of by its bytes when a purchase is renewed. The Review is bound to the bytes, so the renewed quote would again be refused as changed.

## 5. Gaps

- **What Relay answered at 11:07 on 2026-12-27 is not known.** The code that failed did not record it. The simulated failures end in the same code and the same screen; the real provider was not called. If Relay
  keeps refusing, the bridge still stops, now with the cause in the log.
- From an EVM network to Bitcoin the route is checked a second time as the wallet opens. If Relay fails there, twice, nothing is sent but a new Review is needed. The report was from Solana, which has no such step.
- An automation of several steps restored only by its public reference, on a web server that asks the API, does not show the line. Opened from Automations or reloaded, it does.
- The reason given on a second identical failure in the chat has no test of its own.
- KAN-144: which of the two causes the reported rule had was not checked in production. Both are covered.
- The tickets' screenshots could not be opened here (their host is blocked); the written reports were used.
- No real wallet, Telegram message or transaction was used.
