# BUILD-BITCOIN-WALLET-003 — Native Bitcoin execution

Branch `build/bitcoin-wallet-003` from `origin/main` `924c910f` (not from `staging` or any Cloak branch). No Cloak code, dependency or migration is
imported; `staging`, its database and `.github/workflows/staging-sync.yml` are untouched.

## What a user can do (where the deployment enables it)

From a proven UniSat Native SegWit (`bc1q…`) address on Bitcoin Mainnet, in the Bitcoin wallet panel (Portfolio/Credentials) or directly in the
web chat: see the spendable plain-BTC balance, the amount reserved by transfers in progress, the live fee rate and the maximum sendable amount;
send an exact BTC or satoshi amount, 25%, half or the maximum to any validated Bitcoin Mainnet address (Legacy, Nested SegWit, Native SegWit,
Taproot) or saved Bitcoin recipient; review the exact network, source, recipient, amount, network fee, FloFi fee (none), total debit and
remaining balance; sign the reviewed PSBT in UniSat; follow mempool acceptance and confirmations to six; close FloFi while the worker reconciles;
return to the transfer history with the txid and its mempool.space link. The same exact send can be authored on the Canvas (Send card →
Bitcoin), proposed from Telegram, or requested through MCP and the Developer API: each produces one canonical `asset.transfer` ·
`bitcoin.p2wpkh-transfer` node, and the owner executes it in FloFi through the same `bitcoin-transfer` coordinator (the Review, signature and
broadcast never leave it). Any signed-in user can do this once the operator enables the deployment; nobody needs to be the FloFi operator.

## Status by phase

| Phase | Status |
| --- | --- |
| P01 UTXO infrastructure | Done. Esplora outpoint reads at a corroborated tip; UniSat Open API classifier bound to the same block (`PLAIN_BTC` only when listed, confirmed, uninscribed and never manually unlocked; `ASSET_BEARING`; `UNKNOWN`). Unconfirmed outputs are discovered but never spendable. Integer satoshi accounting throughout. |
| P02 Durable reservations | Done, **no migration**. Exclusive per-outpoint claim logs in the existing execution log store (`execution_logs`, kind `INTENT`, unique row) under fenced run leases (`execution_leases`). Released only when the holder provably produced no signed bytes. Survives restarts, tabs, devices and replicas. |
| P03 Planning | Done. Fixed BTC/sats, percentage, half, MAX (net of fee, protected and reserved outputs excluded); live Esplora fee rate (highest of the indexers, ≤ 3-block target); coin selection, change, dust, vsize upper bound. No product amount caps. Source scripts: P2WPKH only (the verified signing path). |
| P04 Signing | Done for UniSat (`signPsbt` with `toSignInputs`, account and network re-checked before and after; rejection/expiry/switch handled and the reservation released). **FloFi (Privy) embedded wallet: blocked by Privy** (see "Privy native PSBT signing" below); refused as `BITCOIN_WALLET_SIGNING_UNAVAILABLE`, never simulated and never signed blind. |
| P05 Broadcast and reconciliation | Done. Signed artifact re-verified against the Review (inputs, outputs, values, sighash, owner key, fee rate, txid); bytes durable before one broadcast to every indexer; unknown outcomes resolved only by observation; same-bytes rebroadcast only; mempool, block + Merkle proof, depth, reorganization and conflicting spend; final at 6 confirmations with an evidence bundle; worker reconciliation through `work_items` at the Bitcoin cadence; observer transports refuse the broadcast method. |
| P06 Canonical integration | Done for the flow registry, server actions, execution guard/pause, run projection, reconciliation pacing and the capability registry (`asset.transfer` · `bitcoin.p2wpkh-transfer` · `bip122:000000000019d6689c085ae165831e93` · MAINNET, evidence `null`). Workflow IR: a closed `asset.transfer` node on Bitcoin Mainnet (`workflow-contracts/src/bitcoin-transfer.ts`, exact satoshis and a canonical address; any extra port, constraint, lock, dependency or chain is refused) and an isolated-only linter rule. Bitcoin stays `source: false` for every route (pinned by a registry test). |
| P07 Product | Done: Bitcoin wallet panel Send + history/receipt; web chat (EN/PT, deterministic reader, live card). **Canvas**: the Send card offers Bitcoin (mainnet only, BTC, an explicit Bitcoin address); Simulate/Execute hand the exact node to the coordinator card (locked amount and recipient). **Telegram**: an exact "send 0.001 BTC / 100.000 satoshis to <address>" proposes the canonical strategy; the approval link opens the same locked card, which binds its run to the approval. **MCP / Developer API**: `transfer` on `bitcoin` (BTC, explicit address) composes to a `SINGLE_FLOW` `bitcoin-transfer` plan, gated by the execution switch, the classifier and the Bitcoin policy entry; the owner executes it in FloFi; shared status and evidence come from the run bound to the approval. Never a step of a multi-step run, a batch or a delegated authorization. Copilot model authoring is deliberately not used (deterministic grammar, like Buy Bitcoin). **USD valuation**: CoinGecko's canonical `bitcoin` asset through the existing market read (display only; never WBTC). BTC-origin routes, swaps, Lightning, testnet and invalid addresses are refused everywhere. |
| P08 Monetization | No change to the fee policy, percentages, treasuries or flags. The Review states the platform fee as `NOT_COLLECTED` (`PLATFORM_FEE_NETWORK_NOT_COLLECTABLE`): there is no on-chain collection path on Bitcoin and no fee obligation is recorded. The network fee is accounted separately. |

## Migration coordination

`main` ends at optional migration `0044_account_notification_links.sql`; `staging` adds Cloak's `0045_privacy_journal.sql`. Certificates are
contiguous, so main could not ship a `0046` before `0045`. This build therefore adds **no migration**: runs, outpoint claims and the per-account
index use the existing execution log/lease/work-queue tables, whose existing CHECKs admit every Bitcoin state (projection `transaction_hash` and
`owner_account` are left `NULL`). Nothing blocks staging synchronization.

## Privy native PSBT signing (investigated; blocked by Privy)

- The installed SDK is `@privy-io/react-auth` 3.51.0 (transitive `@privy-io/js-sdk-core` 0.79.1); server `@privy-io/node` 0.36.0.
- `EmbeddedBitcoinWalletProvider.signTransaction({ psbt })` exists only in `js-sdk-core`, obtained through `embeddedWallet.getBitcoinProvider(...)` on
  the core client. `react-auth` 3.51.0 does not expose that accessor or the provider: its `extended-chains` entry point offers only
  `useCreateWallet`, `useExportWallet` and `useSignRawHash` (blind raw-hash signing).
- FloFi creates its Bitcoin wallets with `extended-chains` `useCreateWallet({ chainType: 'bitcoin-segwit' })`, which Privy documents as the
  unified (TEE) stack. The provider's `request()` refuses every account with an `id` and `recovery_method === 'privy-v2'` (a TEE wallet) with
  `unsupported_wallet_type`: "Bitcoin wallet providers are only supported for on-device execution and this app uses TEE execution. Use the
  useSignRawHash hook…". So even a direct `js-sdk-core` integration could not sign a PSBT for FloFi's wallets.
- Server side, `@privy-io/node` 0.36.0 `WalletRpcParams` has no Bitcoin transaction method (only `raw_sign`), and server signing would also put
  FloFi in the signing path.
- Result: no non-blind PSBT signing path exists for FloFi's Privy Bitcoin wallets. The embedded spend stays refused. It can be built when
  Privy offers PSBT (or structured transaction) signing for TEE Bitcoin wallets in the React SDK.

## Provider and credentials

- Classifier: UniSat Open API (`GRYLOO_BITCOIN_UNISAT_API_KEY`, Bearer). Endpoints: `blockchain/info`, `address/{a}/available-utxo-data`,
  `check/utxo/unlock`. The schema follows the published documentation; it has **not** been probed with a key. UniSat lists free, specialist,
  enterprise and pay-as-you-go plans; prices and quotas did not render for review, so the owner must choose a plan.
- Indexers and broadcast: the existing `GRYLOO_BITCOIN_ESPLORA_URLS` (default mempool.space + blockstream.info).
- Switches: `GRYLOO_BITCOIN_TRANSFER=live`, `GRYLOO_BITCOIN_TRANSFER_OWNER_EXECUTION=MAINNET_OWNER_APPROVED` (see `docs/deploy/ENVIRONMENT.md`).

## Evidence

Offline only (MOCKED): synthetic keys and PSBTs, in-memory Esplora and UniSat stand-ins, the file execution store; the PostgreSQL suites
(`backend/bitcoin-transfer-cloud.pg.test.ts`, the Bitcoin retirement check in `accounts/bitcoin-wallet-links.pg.test.ts`) run in CI only (no
local PostgreSQL). No Mainnet transaction was built from real funds, signed or
broadcast; live UniSat extension signing and the classifier with a real key are unverified.

## Owner actions before public use

1. Choose a UniSat Open API plan and set `GRYLOO_BITCOIN_UNISAT_API_KEY` on the Railway API/worker (and web where flows run in-process).
2. Set `GRYLOO_BITCOIN_TRANSFER=live`; verify the spendable read and an Estimate with a real address.
3. When accepted, set `GRYLOO_BITCOIN_TRANSFER_OWNER_EXECUTION=MAINNET_OWNER_APPROVED` and perform a small owner-signed acceptance transfer.
4. Public wording follows the switches: with both set on the web, the site says "sends and receives native BTC" and Bitcoin's Transfer cell says
   native BTC; BTC-to-other-network stays receive-only. The acceptance transfer (step 3) is the operator's own test; it is not required of users.

## Privacy, retention and long-lived observation

- Privacy ACCESS and ERASURE requests accept a Bitcoin Mainnet address. Its transfer runs are found from their own durable logs (the projection
  has no `owner_account`) and listed by id, state and dates. The run records are financial records and stay under retention; only Support
  texts about them are erased.
- Account deletion keeps the execution records (financial retention), as for every other flow. An account holding a Bitcoin transfer index is
  never retired as an "empty" duplicate (`HISTORY` retirement blocker).
- An unresolved transfer is observed by the worker beyond the earlier ~3-day work-item budget: before an item would be dead-lettered (including
  on a disabled flow or transient failure), it ends DONE and the sweeper creates a fresh item from the run's durable `needs_observation`. After
  the first day it is observed hourly. Nothing is ever rebroadcast automatically; only the owner can resend the same bytes. The wallet
  re-observes open transfers when opened and offers Check now.

## Known limitations

Embedded (Privy) Bitcoin spending (blocked by Privy, above); the chat card is not restored from conversation history; RBF/CPFP, Lightning and
BTC-origin routes are out of scope.

## Specialist review (read-only, on the committed head)

Selected by `agent_guard.py impact` (must-review: chat, frontend-ux, infrastructure-ci, protocol-integrations, security, wallet-execution,
workflow). One batch of three ran on the financial core; the other four were not run (their surfaces are covered by the focused suites and the
normal gates; the owner may request them).

- flofi-security: no high/medium finding. Fixed: the account index is written before PREPARED and is segmented (no permanent history cap);
  developer-live no longer attaches a browser Solana session to a Bitcoin begin. Confirmed no other BFF caller passes `list` to the recovery set.
- flofi-wallet-execution: fixed M1 — a conflicting spend becomes final only when every indexer names the same spender and its own bytes spend the
  input with a verified inclusion (one indexer can no longer end a run as not executed); fixed M2 — a failed submit re-reads the server record
  instead of showing a stale handoff; fixed L1/L2/L4 (status tracking of the in-flight run, expired handoffs shown as ended, honest cancellation
  copy). L3 was the same index-ordering issue. Added a test for an ambiguous submission ending NOT_FOUND only on a verified final conflict.
- flofi-workflow: fixed M1 — the evidence bundle now carries the `evidence_objects` class (`MAINNET_EXECUTED` / `MOCKED`), not the provenance;
  fixed the cadence (240 s only once a block confirmation is seen, the ordinary backoff while in the mempool); the chat card is stripped from
  saved history; the chat reader no longer takes withdraw/protocol/other-asset requests or interrupts an open Copilot draft. Noted, unchanged:
  `pix-payment` (pre-existing) writes its provenance as an evidence environment; a transaction left in the mempool longer than the observation
  budget (~3 days of backoff) needs the owner to reopen it.
