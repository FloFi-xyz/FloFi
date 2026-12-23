# BUILD-FLOFI-WALLET-PARITY-MASTER-003

Wallet execution, reconciliation safety, interface corrections and navigation, at base `80134d5` (PR 359 included). It continues
[MASTER-002](BUILD-FLOFI-WALLET-PARITY-MASTER-002.md): what that report says and this one does not change still holds.

Everything below is proven by automated tests on mocked chains, a local EVM and closed doubles of Privy, Circle, bundlers and wallets. **No live wallet, real
transaction, contract deployment or production change was used.** Every "yes" still needs live wallet acceptance (last section).

## Status

| Item | Status | Now |
|---|---|---|
| P01 Privy SDK | done | `@privy-io/react-auth` 3.51.0 → 3.53.1; `@privy-io/node` stays at 0.36.0 |
| P02 First EVM batch without a bundler | done | a plain FloFi Wallet address makes its first Batch Payment as one transaction of its own, paid in its ETH, on Base, Arbitrum One, Ethereum and Robinhood Chain |
| P03 Solana duplicate prevention | done, two limits kept (below) | a request is made again only after the chain proves that the earlier one expired and never ran |
| P04 Aave gas from external wallets | done | they pay the block's price plus a tip; the maximum shown did not change |
| P05 Base swap network fee | done | the Review shows it, bound to what the wallet is asked |
| P06 One Review for approval and swap | done | on Arbitrum One and Ethereum, while that Review is valid (60 seconds, unchanged) |
| P07 Signature counts | done | read from the prepared plan: one, two or three |
| P08 Circle operations open forever | done | they close with proof, and what happens after that is still recorded |
| P09 Login card | done | the repeated "Other wallets" row is gone |
| P10 Protocol marks in the chat | done | each brand's own mark; 0x keeps a monogram |
| P11 Pending request buttons | done | aligned with the message box |
| P12 Redundant text | done | the native ETH sentence and the repeated "View in plan" are gone |
| P13 Navigation | done | one stable shell, reads that run together, pages that show their last read; measured below |

## Capability matrix: what changed

Rows of MASTER-001 and MASTER-002 that are not here did not change. Paths are relative to `apps/reference-dapp/src/`.

| Capability | External wallets | FloFi Wallet before | FloFi Wallet now | Limit that stays | Source |
|---|---|---|---|---|---|
| First Batch Payment of a plain address | EIP-5792 wallets, as before | Circle in USDC, else one operation through a bundler | its own EIP-7702 transaction in ETH first; then Circle; then the bundler | Batch Payment only; an address with any other code is never touched | `user-funded/groups.ts`, `user-funded/own-batch.ts` |
| Batch Payment on Robinhood Chain from a plain address | EIP-5792 wallets | only with a bundler the owner configures | yes, paid in ETH, without a bundler | | `user-funded/groups.ts` |
| Approval and swap on Arbitrum One and Ethereum | one Review, two confirmations | two Reviews, two confirmations | one Review, two confirmations | the swap must start before the Review ends; on Ethereum that is often too short | `server/public-testnet-service.ts` |
| Aave network fee | was a legacy request: the whole maximum was paid | block fee plus tip | unchanged | | `wallet/flofi-lending-transaction.ts` |
| Network fee in a Base swap's Review | shown | "not available yet" | shown | an estimate and a maximum; Base's data fee is an estimate | `server/public-testnet-service.ts` |
| Several Solana steps from an external wallet | one request, repeated after expiry | | an expired request is repeated only with proof; steps that ran stay done | a person who declines waits for that proof, about a minute | `user-funded/groups.ts` |

## P02: the first batch

- Order: the address's own ETH; short of ETH, Circle in USDC; without Circle, the bundler. **This changes the default of MASTER-002**, where Circle came first. The two earlier paths stay.
- Before it is offered, the server simulates the batch with `eth_simulateV1` as if the address already had the delegate's code. Without that answer it is not offered.
- The owner's consent to the upgrade is recorded on the server before anything is signed. Then there are two signatures: the authorization and the transaction. Each is used once per
  preparation. The delegate is the one already in use, `Simple7702Account` v0.8.
- If the network ignored the authorization, the transaction would "succeed" and do nothing. So reconciliation reads the address's code at that block, and a success status alone never
  counts as paid.
- If the payments fail on chain nobody is paid, but the upgrade stays. The card says so before.
- FloFi's fee never travels in the transaction that upgrades an address.
- After "Not now", a cancel or an expired Review, the same payment is asked again on the same transaction number. If the ETH is gone by then, Circle or the
  bundler is offered only once the chain proves that the earlier batch can never run, about ten minutes later. Sooner, both could pay.
- `FLOFI_FIRST_BATCH=off` turns it off. Unset means on.

## P03: Solana

"It never ran" needs three things from one provider: a finalized block past the request's validity, the transaction absent in an answer that covers that block, and history kept since the
request was made (`packages/reference-reconciler/src/solana-absence.ts`). If any is missing nothing is decided, and the record stays recoverable. External wallets, FloFi Wallet, Kora and the
single-step flows share the rule. When a group ran in part, those steps are completed and only the others are asked again; if they then stop, the run is
partially completed, never failed as if nothing had happened. Cloak was not changed.

Two limits stay, both from before this build. Each is wrong only if a wallet broadcast by itself what it was only asked to sign:

1. Ending a run while a Solana request still waits in the wallet marks its steps as not run, without that proof.
2. A single-step Solana flow whose wallet answer was lost says "not submitted" and allows a new request at once.

## P06: one Review for approval and swap

- The Review of the approval also simulates and binds the swap after it: next transaction number, same deadline, recipient, minimum, fee and fees per gas. Its validity does not grow.
- After the approval is confirmed and read back, the person continues with one click and one wallet confirmation. Nothing is sent by itself.
- A new Review is required when the price leaves the reviewed bounds, or the route, amount, slippage, recipient, fee, allowance, transaction number, fee ceiling or call data differ, or it expired.
- FloFi Wallet signs the second request only when every field equals the reviewed one. For an external wallet the page makes the same comparison before asking.
- **Timing.** The server needs 15 seconds left, FloFi Wallet 30. Arbitrum waits for 2 confirmations; Ethereum for 3, roughly 36 to 48 seconds. So on Ethereum a second Review will often
  still appear. These figures come from the configured values, not from measurement.

## P08: Circle operations

- An operation closes as "the network did not include this request" only when a finalized block is at least 60 seconds past its on-chain deadline, its number is unused there and at that
  node's head, and a complete event search finds nothing. The bundler's answer does not matter. A refused or partial search decides nothing.
- After that deadline its calls can only revert, so nobody can be paid. A late inclusion can still charge the network fee in USDC and apply an address upgrade that travels with it. Every
  surface says exactly that, and never says that nothing was charged.
- After it closes, FloFi keeps reading it every 10 minutes for 24 hours, and whenever its owner opens the run. A late inclusion or an on-chain cancellation is recorded as an append-only
  event, with its transaction and fee. On a fast chain (Arbitrum One, after about seven hours) FloFi may see only that the operation's number was used: it then
  says that it was either cancelled or charged, and stops offering the cancellation.
- Bytes the bundler refused are never sent again. An operation the bundler lost, and never refused, may be relayed again inside its window: they are the same signed bytes and their number
  admits them once.
- Chat, the Editor, `/approve`, the run note, MCP, Telegram and History say the same, in English and Portuguese. The nodes of the Canvas say "Failed".

## P13: navigation

Causes found, each with its correction:

| Cause | Correction |
|---|---|
| The whole shell was mounted again on each move between conversation, Canvas and pages | every page sits inside the same providers |
| Next.js runs a page's Server Actions one at a time: `/app` made 23 and the next page waited for them | opening reads run together over `GET /api/app/reads`: a closed list, read-only, same-origin, never cached |
| Seven of those actions asked about local rehearsals that the hosted server does not run | not asked there |
| Every internal link waited for a round trip that carries nothing | the shell's own links are fetched ahead |
| Portfolio, Agents and Automations went blank on each visit | their last read is drawn while a new one runs |

What a page remembers belongs to the person and wallets that read it. It stays in memory for at most five minutes and is dropped when the account changes, on a wallet proof and when
the tab regains focus. It authorizes nothing: actions wait for this visit's own read, and "none" is said only by it.

### Measured

Base `80134d5` and this build were measured on the same machine, alternated, with production builds, local PostgreSQL and closed doubles. The tables, with the number of samples
and their ranges, are in the description of this build's pull request. They are not production times: a cold start on Vercel and the production database are not in them.

## Provider limitations that stay

| Provider | Limitation | Effect |
|---|---|---|
| Privy | no `sendCalls` in the browser SDK, and no screen for an EIP-7702 authorization | FloFi builds the batch, and its own recorded consent is the confirmation |
| Privy | one Solana transaction per confirmation | several steps are signed one by one |
| Privy Bitcoin | signs only an opaque hash | not enabled |
| Privy smart wallets | another address and dashboard configuration | not used |
| Circle | its permit has no expiry | a late inclusion can still charge the network fee, up to the permit's maximum |
| RPC providers | must serve `eth_simulateV1` (P02, P06), the `finalized` tag and complete event searches (P08), and Solana history (P03) | without them the earlier path is used or the run stays open; never a guess. Not checked against the production providers |

## Requirements to ship

| Item | |
|---|---|
| Database migrations | none (schema 48 stays) |
| New required environment variables, contracts, paid services | none |
| Dependencies | the Privy React SDK, with two more unused payment packages removed from it; `THIRD_PARTY_NOTICES.md` is updated |
| Optional, owner's choice | `FLOFI_FIRST_BATCH=off` |
| Secret scanner | exception for two exact public Solana addresses (Jupiter Perps signers), approved by the owner on 2026-12-23, with a test that nothing else passes |

While the new web and an older API run side by side during a deployment, the older one cannot read a first batch written by the new one: that batch is not sent and closes at its deadline.

## Live acceptance, for the owner

Small amounts, each with the owner's own authorization:

1. First Batch Payment from a FloFi Wallet address that was never upgraded, on Base: two signatures, one transaction.
2. A swap that needs an approval, on Arbitrum One: one Review, two confirmations.
3. Aave supply from MetaMask on Base: the fee paid is below the maximum shown.
4. Two Solana steps from an external wallet, declining the first request and asking again after a minute.
5. A Batch Payment with its fee in USDC through Circle.
6. Login with Google, email and a browser wallet, on desktop and phone.

## Found, not changed

- On a phone, the workflow's title in the conversation header is cut to its first letter.
- Declining the swap after its approval leaves the Canvas without a button to ask for it again; a new Review is needed.
- If the allowance is removed after the approval confirmed, the person has to start a new workflow.
- On Base, a swap refused after its approval shows a general message instead of the reason.
- The first use paid in ETH through a bundler (MASTER-002) does not have the late-inclusion record that Circle's now has, and only `/approve` explains its outcome.
- An operation whose number was used by something else before its group closed stays in "needs attention".
- Admin and fee reports do not see a fee charged after a group closed.
- A Telegram message already sent is not sent again when a late inclusion is recorded; its status command says it.
- Scroll position carries over between pages.
- If another tab signs in to another account, this tab can list the new account's conversations until its next read.
- The items of MASTER-002's report that are not P01 to P13 stay as they are there.
