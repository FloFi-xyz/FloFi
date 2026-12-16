# BUILD-PRIVACY-003–007 — Cloak operations, product integration, batches and certification

Staging only. Base: foundation merge `a40d070bd9ab5608db6572e980edc57f1e32a223` (PR #310).
The dependency admission, licensing scope and patches of [BUILD-PRIVACY-002](BUILD-PRIVACY-002.md)
are unchanged; no dependency, override, lockfile entry or license decision changed.

Every Cloak surface is compiled only into the staging Vercel Preview build
(`FLOFI_CLOAK_REVISION`). The production-equivalent build is certified to contain no
Cloak code. No real financial transaction was signed or broadcast by this build:
all financial acceptance on Mainnet is the owner's.

## Completion matrix

| Build | Scope | Status |
| --- | --- | --- |
| 002 remainder (A01) | Encrypted journal, retention, deletion, invalidation, reconciliation | Done, per browser profile |
| 002 remainder (A02) | Wallet compatibility | Done for Wallet Standard wallets with message and transaction signing; FloFi Wallet refused (below) |
| 003 | Deposit, private send, withdraw, SOL swap, balance | Implemented; owner Mainnet acceptance pending |
| 004 | Chat, cards, Portfolio, Telegram, MCP | Implemented. Canvas nodes and server-side history are not implemented |
| 005 | Private batch payments and confidential payroll | Implemented in Portfolio and Chat; non-atomic by design |
| 006 | Private automations | Not implemented (below) |
| 007 | Consolidated certification including the staging bundle | CI stage added; certification pending on the final HEAD |

## A01 · Note lifecycle

- `privacy/account.ts`: one explicit unlock — the wallet signs Cloak's account message twice,
  both verified locally with Ed25519 and required to derive the same spend key. The UTXO keypair
  and `nk` live only in memory and are dropped after 10 minutes idle, on wallet or account change,
  sign-out, another FloFi profile, page hide or the person's "Lock".
- `privacy/journal.ts`: an encrypted (AES-GCM, HMAC-named) mutable journal per account and wallet.
  A reviewed digest is claimed exclusively across tabs; input notes are reserved until the
  operation settles, released only when nothing could have moved (`FAILED`, `CANCELLED`).
  States: `PREPARED → AUTHORIZED → SUBMITTED → FINALIZED`, with `UNCERTAIN`, `FAILED`,
  `REFUNDED`. Finished records are pruned after 90 days; open ones never.
- Disposable vs recovery material: every stored record is disposable. Funds are recovered from
  the wallet signature that derives the account plus a fresh note-index scan. "Delete Cloak records
  on this device" removes the journal, reservations and note cache; it is refused while an
  operation's outcome is unconfirmed unless the person confirms the duplicate-detection risk.
- Reconciliation after reload or crash uses only public state: the finalized signature status,
  otherwise the index scan (an input no longer unspent was consumed; a deposit's expected
  commitment appears). Without either, an operation stays `UNCERTAIN` past the relay's 300 s
  approval window (10 min; deposits 60 min for index lag) before it is declared not settled.
  Nothing is resubmitted automatically.
- No `navigator.storage.persist()` request: that grant is origin-wide. If a browser evicts
  storage, only disposable records are lost.
- Cross-device: not claimed. Duplicate prevention and reservations hold per browser profile;
  across devices, spends are protected by on-chain nullifiers only, and a deposit started on two
  devices would be two deposits.

## A02 · Wallet compatibility

| Wallet | Status |
| --- | --- |
| Phantom, Solflare, Backpack and other Wallet Standard wallets with `solana:signMessage` and `solana:signTransaction` (legacy and v0) | Supported |
| Mobile app switching (Mobile Wallet Adapter) | No longer aborts on tab visibility; locks only on page unload, wallet change or idle timeout. Device acceptance pending |
| Hardware wallets without message signing | Not supported: the Cloak account is derived from a message signature |
| FloFi Wallet (Privy) | Refused. Its message signing goes through FloFi's relay, so the Cloak spend key would be derivable server-side (custody). Resolving it requires an in-enclave Cloak derivation that this build does not add |

Cloak signs through its own Wallet Standard bridge (`signerFromTransactionBytes`); FloFi's
ordinary signing helpers are unchanged.

## B · Financial capabilities (Solana Mainnet)

| Operation | Assets | Wallet signs | Fees shown at Review | Privacy |
| --- | --- | --- | --- | --- |
| Deposit | SOL, USDC, USDT | Deposit transaction + viewing-key registration message | No Cloak fee; Solana fee as an upper estimate (SPL may add a reclaimable lookup-table rent) | Public: wallet, asset, amount |
| Private send | Same pool | One relay authentication message | None; relay pays the network | Amount and recipient not on chain; needs a `cloak_` v2 address |
| Withdraw (amount or Max) | Same pool | One relay authentication message | Live `PoolConfig` fee (`withdrawalGrossFor`/`withdrawalNetFor`) | Destination and amount public |
| Swap | Private SOL → public USDC/USDT | One authentication per proof attempt | Live SOL pool fee; Jupiter quote and proof-bound minimum | SOL change private; output public; refund to private balance on timeout |
| Balance | All three | — | CoinGecko value from the prices Portfolio already read | Spendable and in-flight shown separately; unknown prices are "Unpriced", never zero |

Protocol rules, not FloFi limits: minimum deposit 0.01 SOL / 1 USDC / 1 USDT; one operation
spends at most two notes (Cloak's 2-in/2-out circuit), so a larger amount asks for a
consolidating private send first; "Max" withdraws the two largest notes entirely. Every Review
is a SHA-256 digest over the operation, amounts, fees, inputs, recipient, quote, wallet and a
120 s deadline; execution recomputes it and refuses any change. Quotes come from FloFi's
existing Jupiter client (`app/cloak-quote-action.ts`, staging-gated, receives no private data).

Engine: Cloak operations run in the browser because the proof needs the wallet-derived
UTXO key, which never leaves the device. They follow FloFi's lifecycle (intent, preparation,
Review, authorization, signature and proof, submission, finalized reconciliation) but are not
canonical workflow nodes: Apache-licensed workflow packages stay independent of the GPLv3 graph.

## C · Product integration

- Portfolio: unlock, valuation, receive address, operations, batches, local history, deletion.
  Public and private totals are combined only when both are fully priced; in-flight amounts are
  counted once.
- Chat: supported EN/PT private requests open a Cloak card pre-filled by a local parser
  (`domain/cloak-intent.ts`); the request is never sent to a model, and the card's fields are
  dropped from stored and synced history. Unsupported private requests keep the refusal; none
  becomes a public action. The card reviews and executes in the chat without Canvas.
- Telegram: on staging, a supported request answers with an "Open in FloFi" link. The request
  rides in the URL fragment (never sent to a server). Telegram gains no authority.
- MCP: on staging only, `prepare_private_operation` returns the same handoff link; it never
  returns balances, notes or keys. The production tool list is unchanged.
- History: device-local and encrypted. Server-side workflow history is not written, to keep
  private amounts and counterparties out of FloFi's databases.
- Canvas: not implemented.

## D · Batch payments and payroll

One line per payee: a `cloak_` address (paid privately) or a public address (paid from the
private balance); individual amounts or one amount for everyone; at most 50 payees. Every
payment gets disjoint input notes, its own Review digest, wallet approval and outcome. The batch
stops at the first payment that is not finalized; the rest stay "not started". No atomicity is
claimed. Saved recipients are not reused: they hold public addresses only.

## E · Automations

Not implemented. Unattended execution is impossible without custody: the spend key is derived
in the browser from a wallet signature, and Cloak offers no delegated spending authority. The
supported alternative — a scheduled preparation that asks for approval — needs a new automation
kind in the existing engine and a privacy-safe server record of the pending intent. Neither is
in this build; public automations are unchanged.

## F · Certification

- New required stage **Cloak staging bundle** (CircleCI static job; Cloud Build; legacy
  Actions): `scripts/ci-cloak-bundle.sh` builds the exact staging Preview variant with the CI
  sentinels, `scripts/cloak_bundle_check.py staging` requires the panel, SDK and source revision,
  then runs `function_traces.py` and `client_artifact_scan.py` on it. The production-equivalent
  build is moved aside and restored, so browser jobs never receive the staging variant.
- Every production build also runs `cloak_bundle_check.py absent`.
- Local results on this branch: production build PASS and no Cloak code; staging variant PASS
  (largest function under the 64 MB budget, client scan clean); original build restored.
- Staging CSP for `/app` and `/app/dashboard` adds `https://api.cloak.ag` and the SDK's pinned
  circuit bucket path; other pages and production are unchanged.

## Configuration

No database migration. No new environment variable. Swap quotes need the existing
`JUPITER_API_KEY` on the staging deployment; without it, swaps report "no quote" and nothing
is offered. Telegram and MCP links use the deployment's existing `FLOFI_PUBLIC_ORIGIN`.

## Owner acceptance checklist (Mainnet, staging)

1. Unlock with Phantom (two message prompts); confirm receive address and balances.
2. Deposit 1 USDC (minimum); confirm the deposit transaction and the viewing-key message, the
   finalized state and the refreshed private balance.
3. Withdraw a small amount to the same wallet; compare the received amount with the Review.
4. Private send to a second Cloak account's `cloak_` address; confirm receipt there.
5. Swap a small SOL amount to USDC; confirm the public USDC and the private SOL change.
6. Run a two-payee batch; confirm independent outcomes.
7. Reload during an operation; confirm reconciliation and no second submission.
8. Ask the chat "Deposit 1 USDC into my private balance"; ask Telegram the same and open the link.
9. Delete Cloak records; unlock again and confirm the balance is recovered.
