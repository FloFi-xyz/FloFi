# BTC-NATIVE-001 — Native Bitcoin purchase (report)

Status: implemented on branch `build/bitcoin-native-001` (from `main` 1e3d7990). Evidence level: **unit/MOCKED tests + live read-only
mainnet quotes**. No real execution has been performed: end-to-end delivery on Bitcoin Mainnet is **not proven**.

## Provider and design

**Relay** (already integrated and verified byte for byte by the universal router) was selected; no new provider was added.

- Live read-only quotes (2026-11-30) to `bitcoin` (Relay chain 8253038) use the same protocol v2 Depository flow the router already
  executes: one `approve` + `deposit` (EVM token), one `deposit` (EVM native, Solana SPL). The order output is `chainId: "bitcoin"`, the
  currency sentinel `bc1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqmql8k8`, `extraData: 0x`, no calls, no order fees, refunds to the owner (source) or the
  recipient (Bitcoin).
- FloFi recomputes `orderId` with Relay's `bitcoin-vm` address encoding (settlement-sdk `encodeAddress`: witness version ‖ program; `0xff` ‖
  version ‖ hash160 for Base58Check). Reproduced for six live quotes (Base, Arbitrum One, Ethereum, Robinhood Chain, Solana; P2PKH, P2SH,
  P2WPKH, P2WSH, P2TR).
- Public Relay Bitcoin fills carry exactly one `OP_RETURN` with the ASCII text `0x<orderId>` (the id the source deposit carried). FloFi binds a
  delivery to the reviewed order through it.
- LI.FI reaches Bitcoin only through deposit-address bridges (NEAR Intents) whose transactions FloFi cannot verify with the same rigour; it is
  not used for Bitcoin. Chainflip/NEAR Intents were not integrated (no need: Relay covers the source networks).

Bitcoin Mainnet (`bip122:000000000019d6689c085ae165831e93`) is a **destination-only** universal network: native BTC (8 decimals), delivered to an
explicit, validated Bitcoin address. It is never a source and has no tokens (never WBTC/cbBTC/tBTC).

## Supported routes (live, read-only, through FloFi's own discovery and adapter)

`docs/builds/evidence/BTC-NATIVE-001-route-matrix.json` (`scripts/bitcoin-route-matrix.mjs`): EXECUTABLE by the universal router —
Ethereum ETH/USDC, Base ETH/USDC, Arbitrum One ETH/USDC/USDT, Robinhood Chain ETH/USDG, Solana USDC/USDT. **Native SOL → BTC: no route**
(Relay answers "route … is disabled"); the Buy Bitcoin journey says so and suggests USDC/USDT on Solana. Address types accepted by Relay and
FloFi: P2PKH, P2SH, P2WPKH, P2WSH, P2TR (Taproot output key must be a valid secp256k1 x-only point).

## What changed

- Contracts: `bitcoin-address.ts` (mainnet validation, testnet/EVM/Solana refusal, Relay bytes, output script), Bitcoin network entry,
  destination-only rules (explicit recipient required; `CONNECTED_DESTINATION_WALLET` refused).
- Settlement: `bitcoin-settlement.ts` (raw transaction parse and txid recomputation, OP_RETURN order binding, recipient-script sum in satoshis,
  header PoW with a plausibility floor, Merkle branch); `bitcoin-chain.ts` reads two independent Esplora indexers (mempool.space,
  blockstream.info; override `GRYLOO_BITCOIN_ESPLORA_URLS`). A delivery is recorded only when final (**6 confirmations**, both indexers name the
  same block); before that the run shows "awaiting Bitcoin network confirmations" with its depth (`record.bitcoinDelivery`). Disagreement or an
  indexer outage keeps the run waiting; nothing is resent and no second signature is requested. Bitcoin attention window: 3 h.
- Product: deterministic EN/PT Buy Bitcoin journey (web chat and channels) asking one missing field at a time; Canvas card with Bitcoin as a
  destination only, fixed native BTC and a required "Bitcoin address"; strategy contract (MCP, Developer API, channel handoff) accepts
  `destinationNetwork: "bitcoin"` with a required Bitcoin `recipient`; Review shows the Bitcoin delivery terms; history/receipts/dashboard link the
  Bitcoin txid (mempool.space) and show "awaiting network confirmations".
- FloFi fee: unchanged — the universal router's existing 0.80% obligation on the completed workflow input (recorded at reconciliation, not
  charged at this time), once per run.

## Not done / pending (strictly this build)

1. **Address Book for Bitcoin addresses**: needs a schema migration (0028 `CHECK (ecosystem IN ('EVM','SOLANA'))`) and the certified Release A/B
   process; not included. The journey accepts a typed/pasted address and is ready to offer saved Bitcoin addresses once storage supports them.
2. **Native SOL → BTC**: provider-side unavailable.
3. **Real execution evidence**: requires an owner-signed mainnet purchase (explicit owner action). Not performed.
4. Production activation uses the existing gates (`GRYLOO_UNIVERSAL_ROUTER=live`, `GRYLOO_UNIVERSAL_ROUTER_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`);
   the Bitcoin indexers need outbound HTTPS to mempool.space and blockstream.info (or the override). No environment change was made.
