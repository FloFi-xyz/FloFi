# BUILD-FLOFI-PRODUCT-RELIABILITY-003

Base `f8b9db1c` (main after [#414](https://github.com/FloFi-xyz/FloFi/pull/414), certified). It settles what was left open by #413 and #414, moves Relay's quotes to v3 and keeps Jupiter on v0 transactions. No new network, protocol, provider,
dependency, migration, variable or permission. Paths are relative to `apps/reference-dapp/src` unless they begin with a root folder.

**Before this is released:** `RELAY_API_KEY` must be set in Vercel web, `flofi-api` and `flofi-worker`. Relay answers no v3 quote without a key (seen on 2026-12-31: HTTP 401 `UNAUTHORIZED_QUOTE`). Without it FloFi offers no Relay route. Bridges already sent
are still followed: the status endpoint answered without a key.

The fix of P02 takes effect once `flofi-api` runs this revision, not only the web. Until then a first batch ends as it does today: signed and not sent.

## P01 · Guardian: what sending the fees costs, and sending them once

- **Cost.** The rule that refused a bridge costing more than half of the fees is gone, and no other share took its place. The card shows what each bridge takes and of how much (`$0.30 of $4.50 in SOL`), before the collection is signed and again before the bridges.
  Each bridge's own Review shows it once more. An unknown cost is not shown, and never as zero. This recipe has no limit set by its owner. Their slippage and Review rules are the same. What still stops it is a bridge that takes none of the amounts.
- **Which collection.** The workflow of step 2 carries the key of the collection it sends, in its own identity (`domain/collected-fees.ts`). The key comes from the run that paid the fees. So it follows the workflow to the Canvas, a saved plan, a copy or another
  device, and is in the durable record of every bridge made from it. A bridge of another position's fees, in the same coins, no longer counts as this one's. A bridge that names no collection still ends the offer, as before.
- **Step by step.** Such a workflow is signed bridge by bridge on the Canvas. It is not offered as one whole run nor as an automation, because those are made from the steps alone and would not say which collection they send.
- **Two tabs.** The bridge service holds each coin of a collection for one run (`claimCollected`, `server/universal-router/service.ts`), next to the claims it already had on the order and the transaction. A second tab is refused at Simulate, and again when the wallet would
  be asked. The coin is let go only when the first run provably left the money in the wallet, or all of it came back in the same coin on Solana. An unknown result never lets it go.
- **One of the two failed.** Each coin is read by itself. The one that was not sent can still be sent, and the one that was is not offered again. While a bridge was sent and is not confirmed on Solana, the other coin waits.

The owner still signs the collection and each bridge.

## P02 · A FloFi Wallet's first batch

`backend/flows.ts` refused every type-4 transaction, so the first batch of a FloFi Wallet could not be sent through the API. It is accepted only with the authorization its Review expects. The signed bytes are compared whole with the chain, owner, nonce, recipient,
value, fees, data and the EIP-7702 list. An upgrade must also go from the wallet to itself, with no value, to the one pinned contract. Type 2 is unchanged and refuses an authorization.

## P03 · Network residuals

- A hosted deployment no longer takes its authoring catalogs from a loopback harness. Tests still do.
- FloFi Wallet's cancellation on Base says that its maximum does not include the L1 data fee. The fee and the limit are the same.
- Solana in the Canvas's automations, Ethereum in the workflow steps and Robinhood Chain in the channels take their names from the network registry. The first was a real defect: Solana's full genesis hash was compared with its CAIP-2 id.

## P04 · Relay v3

| What asks Relay | Before | Now |
| --- | --- | --- |
| Quotes: Review, revalidation, discovery, bitcoin origin and destination, chat and MCP previews | `/quote/v2` | `/quote/v3` |
| Status | `/intents/status/v3` | the same |

The two operator scripts that list routes (`scripts/universal-route-matrix.mjs`, `scripts/bitcoin-route-matrix.mjs`) go through the same discovery. They now take the key from the environment and stop when it is missing.

- FloFi asks for the order itself (`includeProtocolData`). Every check is made against it.
- The answer is read in its v3 shape: flat steps, one fee currency, and a line each for the platform fee, the execution cost and the swap cost. An app fee is still refused, because FloFi asks for none. What the order commits to is checked as before: tokens, amounts,
  recipients, minimum, refunds, expiry and contracts. The swap cost is shown, and left out of the rule that no fee may grow before a bridge into Bitcoin: it changes with the market, and the output it is part of is already compared.
- Relay's published error codes are mapped. A refusal is not asked again. A limit, an outage or an answer FloFi cannot read is said as such, never as "no route".
- A run reviewed on a v2 quote keeps the route it was reviewed with. Nothing already signed is signed or sent again. Before a first signature the route is confirmed with a new quote, as before, now a v3 one. Its status was already v3.
- WETH delivery, the refund in ETH and the continuation to Aave (#410, #411) are covered by the same tests, now on v3 answers.

## P05 · How long a bridge takes to end (KAN-161)

The wait is the network's own finality. Read from public chain data for the two reported bridges:

| Bridge | Delivered on Arbitrum (UTC) | Final | Wait |
| --- | --- | --- | --- |
| A | 21:44:12 | about 21:55:35 | 11.4 min |
| B | 02:36:08 | about 02:49:59 | 13.8 min |

FloFi adds little. The worker looks every 12 to 18 seconds while a bridge settles, an open page reads again every 15 seconds, and a workflow run moves on within 20. One look is enough to end a run once both networks are final, and none before does. A test now proves it.
No avoidable delay was found, so nothing was changed and no confirmation was reduced. FloFi already says "Delivery reported · waiting for Arbitrum to finalize it" during that time.

## P06 · Jupiter v0

- The three places that build a `/swap/v2/build` request share one set of parameters: `transactionVersion=0` and `dynamicSwap=false`. What FloFi compiles into a transaction is refused when the answer is of another version or has a Dynamic Swap step.
- `dynamicSwap=false` is needed: with v0 alone Jupiter returned a "Dynamic Swap" step that FloFi's compiler does not verify. In 12 quotes for each setting the outputs were practically equal.
- Legacy and v0 work as before. v1 is not implemented.

## Evidence

- **P01:** `guardian-prepare-send.test.ts`, on scripted Orca and Meteora positions: costs before each step, two collections of the same coins, one coin failed, refunds, unanswered requests. `universal-router/service.test.ts`: two tabs at once, another collection, the other
  coin, a declined request, an unknown result, a proven refund.
- **P02:** `managed-wallet-evm.test.ts`: the first batch through the API's own validation, and each field changed by itself.
- **P04:** `relay-provider.test.ts` checks FloFi's requests and the tested answers against Relay's published OpenAPI (kept in `server/testdata/universal/relay-openapi-v3-20261231.json`).
- **P05:** the KAN-161 test in `universal-router/service.test.ts`.
- **P06:** recorded answers for each version in `packages/reference-compiler/test/fixtures`.

## Limits

- **No v3 quote was read live.** That needs FloFi's key, which was not used. The v3 answers in the tests are recorded v2 answers put in the v3 shape and checked against the published schema.
  With the first quote made with the key, check that it brings `protocol.v2` and that `fees.currency` is of the source or the destination network. Without either, FloFi refuses the route and nothing is signed.
- No worker log was read for KAN-161. The times above come from public chain data and from the code.
- A Jupiter route that needs an account for a third token is still refused (`JUPITER_SETUP_UNEXPECTED`), as before.
- The collection is known only to workflows opened in the app from the card or the chat. A bridge made by hand of the same coins is not held by it, but the Guardian counts it and does not offer the fees again.
- The workflow of a collection keeps its name after an edit. To bridge other funds of the same coin, the person starts a new workflow, and the message says so.
- When no bridge takes any coin of the last collection, the Guardian says so for up to 72 hours before it offers to collect again. It was so before. A token of it that was not sent is likewise offered before newer fees. Collecting by hand works in both cases.
- For the chat: no new capability. It opens the same prepared workflow, and now keeps its collection.
