# BUILD-FLOFI-PRODUCT-FIX-006

Scope locked to P01–P05. Base: `main` at `0ffb6f8` (PR #351 merged). No migration, dependency, schema, CSP, fee or hosted-setting change. No real transaction was
made: every execution path was exercised on doubles, loopback replay and disposable PostgreSQL.

## P01 and P02 — Batch transfers and the single transfer that depended on them

Reported error: "This batch cannot switch to separate confirmations. Check your wallet activity before trying again."

Cause, reproduced against the published `@metamask/eip-5792-middleware@5.0.3`:

1. A native transfer inside `wallet_sendCalls` was encoded with `data: "0x"`. The wallet's own request validation refuses that shape with `-32602`, so the whole
   batch was refused before anything was signed.
2. FloFi could not prove that refusal harmless when the batch moved native value (`DECLINE_PROOF_NATIVE_VALUE`), so it neither retried nor offered separate
   confirmations. The run stayed open with the reported message.
3. A single 0.001 ETH transfer was itself wrapped as a batch (deadline guard + transfer), so it failed the same way.

Correction:

- `packages/reference-compiler/src/eip5792.ts` leaves `data` out of a call that has none.
- One transfer is an ordinary transaction on the owner's wallet (`user-funded/single-transfer.ts`). It uses a batch only where the batch does something the
  transfer needs: FloFi's fee leg on the owner's smart account, network fee in USDC, or required sponsorship.
- One transfer opened and abandoned ends at its expiry like any other step nobody prepared. One its own flow prepared stays observed.
- A refusal of the request itself is proven from the chain (the owner's native balance and nonce at one block) and ends in separate confirmations or a clean stop,
  never in a second send of something that may have been sent.
- Capabilities a wallet reports for every chain (`0x0`) are read together with the chain's own entry.

## P03 — Numbers apply as they are typed

Cause: an amount applied on Enter, on leaving the card or after a click, and each settings form had its own rule; Simulate read the applied step only.

- One mechanism (`state/live-field.tsx`): a field that holds something the workflow does not have yet registers it. A complete, valid value applies after 300 ms
  without a keystroke; pressing Simulate applies it first; an incomplete or invalid one keeps Simulate closed, with the reason. The text, caret and focus stay as
  typed, and a typing run is one undo.
- Covered: Swap, Stocks, Bridge, Send, Batch Payment, Supply, Borrow, Repay, Withdraw, Kamino/Jupiter Lend, Uniswap/Orca/catalog pools (both maxima, range, fee
  tier, slippage), price difference limits, the cards of a plan drafted by the chat, and every settings form.
- One press of Simulate is never lost. Right after the page opens, two answers of the deployment choose which engine serves Base's reference swap (USDC and WETH).
  A press before they arrived simulated on the stand-in engine and was dropped, with nothing said, when the choice changed. It now shows "Simulating workflow…" and
  runs once the engine is known. Found by the certification run of this branch.
- Exchanging a swap's direction, a connection's proposal or a destination alone never applies on a timer. Simulate applies it.
- Each typed amount stays with the token it was typed for when a pool's pair or an Aave asset is changed.
- A decimal comma is accepted in every amount field of the cards. `1,234` pasted whole stays refused as ambiguous; typed key by key, the comma
  becomes a point as it is typed and the field shows the amount in use.

## P04 — Any token in automations

Cause: the Automations page and the Canvas card listed three assets, although the engine already observed tokens by address for the chat.

- One token field for the Automations page and the Canvas card: search by name, symbol, contract or mint through the existing CoinGecko discovery and research
  actions, on Solana, Base, Ethereum, Arbitrum One and Robinhood Chain. A token is its network and exact address; a symbol never chooses one.
- Alerts and price reports need market data only, no wallet of that network and no route.
- A recurring purchase needs a swap FloFi can prepare: the network's official catalog lists exactly that contract and decimals, or a classic SPL mint on Jupiter,
  and a live quote answers for that pair and amount. The authorization model is unchanged: each occurrence is a proposal the owner simulates, reviews and signs.
- A price-triggered sale whose spent token a proposal cannot record (every Solana token) is refused at creation. Before, such a rule failed unseen at each crossing.
- In the chat, a message is completed with the token FloFi asked about only when it names nothing else. "Tell me about", "repeat the last swap" and "explain DCA" ask for
  no automation; a rhythm FloFi does not run (business days, the 5th of each month, twice a day) is asked, never widened to every day; `1.000 USDC` is asked, never read.
- A read that failed (rate limit, timeout, catalog, Solana) is said as such and can be asked again; it is never shown as "no such token", "no price" or "cannot be sold".

## P05 — FloFi Wallet parity

Cause: FloFi Wallet signs only a request that its server matches to the exact reviewed run. Bridges, Aave, Uniswap and Orca positions, and Kamino/Jupiter Lend had no
matcher, their stores named no run, and Batch Payment had no atomic path for it, so the interface sent the person to another wallet.

- A server matcher per flow (`server/managed-signing.ts`): owner, network, destination, calldata, value, gas, nonce, fees, expiry and one signature per attempt, on the
  bytes themselves. The facts shown before signing are decoded from the transaction or taken from the stored Review it must equal.
- Batch Payment on EVM is one atomic operation of the person's smart account, with the network fee in USDC.
- Every answer and signature is bound to the preparation on screen; a network whose execution is off is refused before anything is signed.
- Continuing an Aave run whose approval was declined and then confirmed no longer blocks the supply or repayment that follows.
- Still refused, with the exact reason: test networks, messages and typed data from other sites, raw `wallet_sendCalls`, legacy Solana transactions, several Solana
  transactions in one prompt, Jupiter Perps, and Aave on Robinhood Chain (no such market).

## Residuals

- No production Privy signature was exercised. FloFi Wallet's Batch Payment on EVM depends on the operator's `FLOFI_CIRCLE_USDC_GAS` and bundler configuration and on the
  person holding USDC there; its broadcasts depend on each network's owner-execution setting. None of these hosted values was read or changed.
- A transaction confirmed in FloFi Wallet after its Review expired is never sent, but its attempt stays unknown until that nonce is used. A mint ends by itself at its
  on-chain deadline; a token approval does not. Existing rule, now reachable from more flows.
- The price of a token with very little liquidity can cross a threshold on one small trade. A proposal still needs a live quote, simulation, Review and signature.
- The worker reads CoinGecko once per distinct token and minute, without a request budget. On a small plan many distinct tokens can exhaust it; rate-limited reads change
  nothing, and a crossing can be missed.
- A token that takes a fee on transfer passes the batch simulation (pre-existing).
- The live quote a recurring purchase needs is checked by the interface when the rule is created, not again by the server. Every occurrence is quoted and simulated
  before the owner signs, so a token that lost its route is refused there.
- In Telegram, an alert or a purchase is understood but created in the app: the message links to Automations and does not repeat the token and its address.
