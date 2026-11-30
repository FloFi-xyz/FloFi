# BTC-NATIVE-001 — Native Bitcoin purchase (report)

Branch `build/bitcoin-native-001` (from `main` 1e3d7990). Evidence level: **unit, MOCKED and (in CI) PostgreSQL tests + live read-only mainnet
quotes**. No real purchase has been executed: end-to-end delivery on Bitcoin Mainnet is **not proven**. Nothing was applied to any database.

## Provider and design

**Relay** (already integrated and verified byte for byte by the universal router). No new provider or dependency.

- Live read-only quotes (2026-11-30) to `bitcoin` (Relay chain 8253038) use the same protocol v2 Depository flow the router already executes
  (EVM `approve` + `deposit` or native `deposit`; Solana `deposit_token`/`deposit_native`). FloFi recomputes the `orderId` with Relay's
  `bitcoin-vm` address encoding (reproduced for six live quotes: Base, Arbitrum One, Ethereum, Robinhood Chain, Solana; P2PKH, P2SH, P2WPKH,
  P2WSH, P2TR) and rebuilds the source transaction itself.
- Public Relay Bitcoin fills carry exactly one `OP_RETURN` with `0x<orderId>`; FloFi binds the delivery to the reviewed order through it.
- LI.FI reaches Bitcoin only through deposit-address bridges FloFi cannot verify with the same rigour: discovery says so (`LIFI_BITCOIN_NOT_VERIFIED`).

Bitcoin Mainnet (`bip122:000000000019d6689c085ae165831e93`) is a **destination-only** universal network: native BTC (8 decimals, satoshis,
integer arithmetic only) to an explicit, validated Bitcoin Mainnet address (testnet, EVM, Solana, all-zero "burn" programs and FloFi's public
quote subject refused). Never a source, never a token (no WBTC/cbBTC/tBTC).

## Routes (live, read-only, through FloFi's own discovery and adapter)

`docs/builds/evidence/BTC-NATIVE-001-route-matrix.json` (`scripts/bitcoin-route-matrix.mjs`): executable by the universal router — Ethereum
ETH/USDC, Base ETH/USDC, Arbitrum One ETH/USDC/USDT, Robinhood Chain ETH/USDG, Solana USDC/USDT. **Native SOL → BTC:** Relay currently answers
"route … is disabled" (`RELAY_NO_ROUTE`). Nothing in FloFi hard-codes this: the journey authors SOL like any source, the live quote decides at
Review, and a MOCKED test proves the `deposit_native` → Bitcoin order is built and simulated when the provider offers it.

## Delivery, reconciliation and the worker

- A delivery is proven from raw Bitcoin bytes (txid recomputed, recipient script, single order-bound `OP_RETURN`, amount ≥ the reviewed minimum),
  the block header (hash, plausible proof of work), the Merkle branch, and two independent Esplora indexers agreeing on the block
  (mempool.space, blockstream.info; `GRYLOO_BITCOIN_ESPLORA_URLS`, ≥ 2 HTTPS hosts). It is recorded only at **6 confirmations**; before that the
  run shows "awaiting Bitcoin network confirmations" (n/6). A short or non-paying payment is a divergence only at final depth; indexer
  disagreement or outage keeps the run waiting; nothing is resent and no second signature is requested.
- The reconcile worker follows the confirmations with no page open (the run's work item is created with the deposit); the Bitcoin confirmation
  wait is re-observed every ~4 minutes, so the 500-delivery observation budget covers more than a day of confirmations. Proven by a new
  PostgreSQL test (`crosschain-universal-cloud.pg.test.ts`, CI).

## FloFi fee (unchanged policy)

The universal router's existing 0.80% obligation on the completed workflow input (source asset), recorded once at RECONCILED (after the six
confirmations), waived on FAILED/REFUNDED/DIVERGENT. No fee is collected on chain for bridges under the current policy (Relay app fee refused;
`PLATFORM_FEE_BRIDGE_NOT_INTEGRATED`); the platform-fee ledger treats a Bitcoin run like any universal bridge (`PLATFORM_FEE_NOT_COLLECTED`).
No percentage, exception, treasury or flag changed.

## Surfaces

Chat (web) and channels (Telegram/WhatsApp): deterministic EN/PT Buy Bitcoin journey (one question at a time, saved Bitcoin addresses offered,
never "my wallet"). Editor/Canvas: Bitcoin as a destination only, native BTC, required Bitcoin address (saved ones suggested). MCP, Developer
API, channel handoffs: strategy contract accepts `destinationNetwork: "bitcoin"` with a required recipient; `FLOFI_HANDOFF_BITCOIN=disabled`
switches agent/channel handoffs to Bitcoin off. History/receipts: Bitcoin txid and mempool.space link; workflow runs record the delivery.

## Address Book (certified migration 0040, Release A/B)

`packages/cloud-runtime/optional-migrations/0040_bitcoin_recipients.sql` (widens 0028's two CHECKs), certificate entry, operator command
`bitcoin-recipients-migrate`, least-privilege ledger re-pin, docs `docs/deploy/RELEASE-BITCOIN-RECIPIENTS-0040.md` and SCHEMA-COMPATIBILITY §32.
This PR is **Release A** (deploying applies nothing; Bitcoin saves are refused with `RECIPIENT_ECOSYSTEM_UNAVAILABLE` until the exact 0040 is in
the ledger). **Release B** is the owner-only activation on exact schema 39 after every consumer runs this release. No document records production at
schema 39 (0039 is documented as unapplied): 0040 first needs the owner's separate 0039 decision.

## Prerequisites (owner)

1. Merge (owner only) after CircleCI certification is green.
2. Deploy: `main` auto-deploys Railway API/worker and Vercel. The worker/API need outbound HTTPS to the two Esplora hosts (or the override).
3. Migration 0040 (Release B): needs schema 39 first (0039 is a separate owner decision); rehearse on a disposable Neon branch, then apply
   on exact schema 39 per the release doc; re-apply the policy.
4. Activation: the universal router's existing gates (`GRYLOO_UNIVERSAL_ROUTER=live`, `…_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`). No
   environment change was made by this build.
5. Real execution evidence requires an owner-signed purchase (explicit owner action); not performed.
