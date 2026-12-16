# BUILD-BITCOIN-WALLET-003 — Native Bitcoin execution

Branch `build/bitcoin-wallet-003` from `origin/main` `924c910f` (not from `staging` or any Cloak branch). No Cloak code, dependency or migration is
imported; `staging`, its database and `.github/workflows/staging-sync.yml` are untouched.

## What a user can do (where the deployment enables it)

From a proven UniSat Native SegWit (`bc1q…`) address on Bitcoin Mainnet, in the Bitcoin wallet panel (Portfolio/Credentials) or directly in the
web chat: see the spendable plain-BTC balance, the amount reserved by transfers in progress, the live fee rate and the maximum sendable amount;
send an exact BTC or satoshi amount, 25%, half or the maximum to any validated Bitcoin Mainnet address (Legacy, Nested SegWit, Native SegWit,
Taproot) or saved Bitcoin recipient; review the exact network, source, recipient, amount, network fee, FloFi fee (none), total debit and
remaining balance; sign the reviewed PSBT in UniSat; follow mempool acceptance and confirmations to six; close FloFi while the worker reconciles;
return to the transfer history with the txid and its mempool.space link.

## Status by phase

| Phase | Status |
| --- | --- |
| P01 UTXO infrastructure | Done. Esplora outpoint reads at a corroborated tip; UniSat Open API classifier bound to the same block (`PLAIN_BTC` only when listed, confirmed, uninscribed and never manually unlocked; `ASSET_BEARING`; `UNKNOWN`). Unconfirmed outputs are discovered but never spendable. Integer satoshi accounting throughout. |
| P02 Durable reservations | Done, **no migration**. Exclusive per-outpoint claim logs in the existing execution log store (`execution_logs`, kind `INTENT`, unique row) under fenced run leases (`execution_leases`). Released only when the holder provably produced no signed bytes. Survives restarts, tabs, devices and replicas. |
| P03 Planning | Done. Fixed BTC/sats, percentage, half, MAX (net of fee, protected and reserved outputs excluded); live Esplora fee rate (highest of the indexers, ≤ 3-block target); coin selection, change, dust, vsize upper bound. No product amount caps. Source scripts: P2WPKH only (the verified signing path). |
| P04 Signing | Done for UniSat (`signPsbt` with `toSignInputs`, account and network re-checked before and after; rejection/expiry/switch handled and the reservation released). **FloFi (Privy) embedded wallet: unavailable** — the pinned SDK exposes only blind raw-hash signing, so it is refused (`BITCOIN_WALLET_SIGNING_UNAVAILABLE`), not simulated. |
| P05 Broadcast and reconciliation | Done. Signed artifact re-verified against the Review (inputs, outputs, values, sighash, owner key, fee rate, txid); bytes durable before one broadcast to every indexer; unknown outcomes resolved only by observation; same-bytes rebroadcast only; mempool, block + Merkle proof, depth, reorganization and conflicting spend; final at 6 confirmations with an evidence bundle; worker reconciliation through `work_items` at the Bitcoin cadence; observer transports refuse the broadcast method. |
| P06 Canonical integration | Done for the flow registry, server actions, execution guard/pause, run projection, reconciliation pacing and the capability registry (`asset.transfer` · `bitcoin.p2wpkh-transfer` · `bip122:000000000019d6689c085ae165831e93` · MAINNET, evidence `null`). Bitcoin stays `source: false` for every route (pinned by a registry test). Not done: a Bitcoin node in the workflow IR / Canvas. |
| P07 Product | Done: Bitcoin wallet panel Send + history/receipt; web chat (EN/PT, deterministic reader, live card; BTC-origin routes, swaps, Lightning, testnet and invalid addresses refused). **Not done:** Canvas Send, MCP, Developer API and Telegram (they keep treating Bitcoin as destination-only and fail closed); USD valuation (no native-BTC market price source exists in the product; WBTC prices are not substituted). |
| P08 Monetization | No change to the fee policy, percentages, treasuries or flags. The Review states the platform fee as `NOT_COLLECTED` (`PLATFORM_FEE_NETWORK_NOT_COLLECTABLE`): there is no on-chain collection path on Bitcoin and no fee obligation is recorded. The network fee is accounted separately. |

## Migration coordination

`main` ends at optional migration `0044_account_notification_links.sql`; `staging` adds Cloak's `0045_privacy_journal.sql`. Certificates are
contiguous, so main could not ship a `0046` before `0045`. This build therefore adds **no migration**: runs, outpoint claims and the per-account
index use the existing execution log/lease/work-queue tables, whose existing CHECKs admit every Bitcoin state (projection `transaction_hash` and
`owner_account` are left `NULL`). Nothing blocks staging synchronization.

## Provider and credentials

- Classifier: UniSat Open API (`GRYLOO_BITCOIN_UNISAT_API_KEY`, Bearer). Endpoints: `blockchain/info`, `address/{a}/available-utxo-data`,
  `check/utxo/unlock`. The schema follows the published documentation; it has **not** been probed with a key. UniSat lists free, specialist,
  enterprise and pay-as-you-go plans; prices and quotas did not render for review, so the owner must choose a plan.
- Indexers and broadcast: the existing `GRYLOO_BITCOIN_ESPLORA_URLS` (default mempool.space + blockstream.info).
- Switches: `GRYLOO_BITCOIN_TRANSFER=live`, `GRYLOO_BITCOIN_TRANSFER_OWNER_EXECUTION=MAINNET_OWNER_APPROVED` (see `docs/deploy/ENVIRONMENT.md`).

## Evidence

Offline only (MOCKED): synthetic keys and PSBTs, in-memory Esplora and UniSat stand-ins, the file execution store; a PostgreSQL suite
(`backend/bitcoin-transfer-cloud.pg.test.ts`) runs in CI only (no local PostgreSQL). No Mainnet transaction was built from real funds, signed or
broadcast; live UniSat extension signing and the classifier with a real key are unverified.

## Owner actions before public use

1. Choose a UniSat Open API plan and set `GRYLOO_BITCOIN_UNISAT_API_KEY` on the Railway API/worker (and web where flows run in-process).
2. Set `GRYLOO_BITCOIN_TRANSFER=live`; verify the spendable read and an Estimate with a real address.
3. When accepted, set `GRYLOO_BITCOIN_TRANSFER_OWNER_EXECUTION=MAINNET_OWNER_APPROVED` and perform a small owner-signed acceptance transfer.
4. Decide whether the site's approved "Receive native BTC only" label changes once sending is enabled.

## Known limitations

Canvas, MCP, Developer API and Telegram Bitcoin transfers; embedded (Privy) Bitcoin spending; USD valuation; owner-scoped privacy
export/deletion of Bitcoin runs (projection `owner_account` is `NULL`); the chat card is not restored from conversation history; RBF/CPFP,
Lightning and BTC-origin routes are out of scope.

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
