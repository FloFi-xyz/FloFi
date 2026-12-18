# BUILD-NORA-002: BRS omnichain bridging through LayerZero V2 OFT

Nora Finance's BRS moves between Base, Ethereum and Solana through its own LayerZero V2 OFT deployments. This build adds LayerZero OFT as a
native provider (`layerzero`) of FloFi's existing Universal Router, restricted to the verified canonical BRS deployments. It reuses the BRS
identity of BUILD-NORA-001 (`nora-brs.ts`); it uses no Nora API, credential, agreement, privileged wallet or fiat infrastructure, and changes
none of the BUILD-NORA-001 behaviour (its pending hardening items are not implemented here).

Base: `main` at `c105e9d` (PR #331, BUILD-NORA-001, already merged by the owner). Branch: `build/nora-002-brs-omnichain`.

## P01 — verified deployments (read-only mainnet, 2026-12-18)

Nora's documentation site (`docs.nora.finance`) and LayerZero Scan / metadata APIs were **not reachable** from the build environment (network
policy). Every value below was therefore read from the chains themselves through public RPC (`mainnet.base.org`, `ethereum-rpc.publicnode.com`,
`api.mainnet-beta.solana.com`), read-only, and is pinned in `packages/action-registry/src/nora-brs-oft.ts`. FloFi re-reads all of it before
every quote, every Review and every execution; any drift fails closed (`UNIVERSAL_UNEXPECTED_CONTRACT`). The owner should still cross-check these
values against Nora's Addresses page.

| | Base (`eip155:8453`) | Ethereum (`eip155:1`) | Solana mainnet-beta |
| --- | --- | --- | --- |
| LayerZero endpoint id (`EndpointV2.eid()`) | 30184 | 30101 | 30168 |
| Mechanism | Native OFT: burn on send, mint on receive | Native OFT: burn / mint | Native OFT store: burn / mint |
| Token / OFT | `0x0000006238e3…b125` is both the ERC-20 and the OFT (`token()` = self, `approvalRequired()` = false) | same address | mint `BRSxQRUa…tUo` (classic SPL Token) |
| Proxy / program | EIP-1967 proxy, implementation `0x55540408…25d1` (code hash pinned) | same implementation address, its own code hash | program `oftBRWDv3cK6DSei44HnwBABHYynNTTQSEkFqTjUh2e`, upgradeable, authority Nora's Squads vault `AnPh3ST2…Mfh`, deployed slot 463,592,580 |
| Endpoint | `0x1a440760…728c` (EndpointV2) | same | `76y77prsiCMvXMjuoZ5VRrhG5qYBrUMYTE5WgHqgjEn6` |
| OFT store / escrow | — | — | store `LzSyZHztuuHBcgLwQNX5ViYTdeeb6p7iMRYJjjesjVr` (type Native, `ld2sd_rate` 1, default fee 0 bps, not paused); escrow `FJSzLf…9GtF` (empty) |
| Mint authority | — | — | 1-of-2 SPL multisig `mintBGnu…MjTs`, signers include the store |
| Decimals (local / shared) | 6 / 6 (`decimalConversionRate` 1) | 6 / 6 | 6 / 6 |
| Send library, ULN | SendUln302 `0xb5320b0b…dda2`, 16 confirmations, 3 required DVNs, no optional DVNs | SendUln302 `0xbb2ea70c…dce1`, same shape | (Solana-source send not built; see P05) |
| Executor | `0x2cca08ae…bae4` | `0x17327273…3059` | — |
| Peers | Ethereum → BRS address; Solana → the store | Base → BRS address; Solana → the store | PeerConfig (seeds `Peer`, store, big-endian eid) for 30184 and 30101 → BRS address |
| Enforced options (SEND) | → EVM: lzReceive gas 80,000; → Solana: 200,000 CU and 2,039,280 lamports | same | → EVM: lzReceive gas 100,000 |

Polygon (30109) and Optimism (30111) are also peered on chain and are deliberately not registered (out of scope). No other OFT is accepted:
`layerZeroOftRefusal` requires canonical BRS on both sides of a registered pair.

## Six-direction capability matrix

| Route | Status | Evidence level |
| --- | --- | --- |
| Base → Ethereum | Implemented, executable through the Universal Router | On-chain config verified; real read-only quote; `eth_simulateV1` of the exact send with state overrides |
| Ethereum → Base | Implemented, executable | Same |
| Base → Solana | Implemented, executable | Same |
| Ethereum → Solana | Implemented, executable | Same |
| Solana → Base | **Not executable** (`LAYERZERO_SOLANA_SOURCE_NOT_IMPLEMENTED`) | On-chain config verified (store, peer config, enforced options) only |
| Solana → Ethereum | **Not executable** (same code) | Same |

No route was executed with real funds. Nothing here proves a production delivery.

## Read-only quote and simulation evidence

`scripts/nora-brs-oft-preflight.mjs` runs FloFi's own adapter against public mainnet RPC and records its output in
`docs/builds/BUILD-NORA-002/readonly-preflight-2026-12-18.json` (and the deduplicated RPC answers used as a closed replay by the unit tests,
`apps/reference-dapp/src/server/testdata/universal/layerzero-brs-replay-2026-12-18.json`). For 100 BRS (`100000000`) from FloFi's public
quote subject:

| Route | Quote block | `quoteOFT` received | `quoteSend` native fee (wei) | Value sent (fee + 10 % headroom) | Simulated send gas |
| --- | --- | --- | --- | --- | --- |
| Base → Ethereum | 72,082,796 | 100000000 | 2,321,003,086,776,624 (≈ 0.00232 ETH) | 2,553,103,395,454,287 | 309,514 |
| Ethereum → Base | 26,658,064 | 100000000 | 1,048,356,449,790,912 (≈ 0.00105 ETH) | 1,153,192,094,770,004 | 312,068 |
| Base → Solana | 72,082,819 | 100000000 | 1,239,766,948,867,402 (≈ 0.00124 ETH) | 1,363,743,643,754,143 | 315,041 |
| Ethereum → Solana | 26,658,065 | 100000000 | 1,414,031,881,432,554 (≈ 0.00141 ETH) | 1,555,435,069,575,810 | 334,695 |

(Recorded at 2026-12-18T15:15Z. An earlier run at 14:41Z quoted Base → Ethereum at 1,849,186,136,040,638 wei: the fee moves with gas prices, which is
why execution re-quotes it.)

1.234567 BRS was quoted on every route with the same exact received amount (no dust). The simulation runs the exact reviewed `send` calldata
on the real deployed contracts with `eth_simulateV1` and **state overrides** (the quote subject is given 100 BRS and 1 ETH; nobody holds its
key): the call succeeds, burns exactly the amount from the sender and emits one `OFTSent` whose GUID FloFi reads (FloFi's own source-effect
verifier passes on those logs). This is controlled simulation evidence, not an execution, and it simulates neither the DVNs nor the destination.

Admission at every quote, Review and execution also checks, on chain: the destination's receive ULN configuration for the source (same 16
confirmations and three required DVNs, no optional DVN), the Solana OFT program's deployment (ProgramData slot 463,592,580 and upgrade authority),
and that neither the owner nor the recipient is frozen (the BRS EVM implementation exposes `isFrozen(address)`; on Solana an existing recipient
token account must not be frozen) — a frozen recipient would make the destination mint revert after the source burn.

## P02–P06 — what changed

- `packages/reference-compiler/src/layerzero-oft.ts`: strict, dependency-free IOFT codec (SendParam, `quoteOFT`, `quoteSend`, `send`, decoders
  that re-encode and compare), type-3 options parser (only executor lzReceive / native drop), EVM and Solana recipient encoding (a Solana wallet,
  never a token account: the OFT program derives and creates the associated token account), `_removeDust`, EndpointV2 GUID, `OFTSent`,
  `OFTReceived`, ERC-20 `Transfer` and Solana `lz_receive` decoders.
- `packages/workflow-contracts`: `layerzero` joins `UNIVERSAL_ROUTING_PROVIDERS`; networks carry their LayerZero eid (Base, Ethereum, Solana
  only); new order kind `LAYERZERO_OFT_V2` (no refund target; solver and depository are the source OFT; a FloFi order identity, since the GUID
  only exists once the source executes); new fee kind `MESSAGING_FEE` (outside the quote, in the source chain's native coin). A LayerZero
  route must be an EVM `send` to the input token itself, with no allowance and a value that pays the quoted fee. A re-quote is judged on the
  fresh fee against the reviewed value (`FEES_OUT_OF_BOUNDS`), never on the value itself (which moves with gas prices).
- `apps/reference-dapp/src/server/universal-router/layerzero-oft.ts`: the provider adapter. No provider API: admission (both sides' pins at
  one block) → `quoteOFT` (no OFT fee, exact received amount, dust refused) → `quoteSend` (native only) → FloFi's own `send` calldata with
  `minAmountLD` = the exact received amount, no extra options, refund address = the owner, value = fee + 10 % (the EndpointV2 refunds the unused
  part to the owner in the same transaction). Source proof: one `OFTSent` from the owner for the destination eid and amount plus the burn.
- `service.ts` (the existing engine, no parallel one): selection asks LayerZero only for a request it executes, otherwise records its reason;
  the Review admits the route on its own pins (never Relay's Depository), reads no allowance, requires native ≥ gas + fee, simulates the exact
  send and proves its effects; `begin` re-admits the pins and re-quotes before the wallet prompt; the source receipt records the GUID
  (`source.messageGuid`); the append-only log validator accepts a LayerZero destination only with its own proof and never a refund.
- Quotes include source gas (Review network-fee ceiling), the LayerZero messaging fee (which pays DVNs, the executor and the destination
  execution, including Solana ATA rent), the total, the validity window (≤ 120 s) and the provider. Nothing is presented as free or as a
  guaranteed 1:1 receipt before delivery. No FloFi limit was added.

## P07 — lifecycle and recovery

| FloFi phase | LayerZero meaning |
| --- | --- |
| `PREPARED` / `AUTHORIZED` | Awaiting the owner's signature |
| `SOURCE_SUBMITTED` | Source `send` submitted |
| `SOURCE_CONFIRMED` | Source receipt proven (`OFTSent` + burn); GUID persisted |
| `IN_FLIGHT` (`UNIVERSAL_DESTINATION_PENDING`) | Message pending DVN verification / destination execution |
| `DESTINATION_OBSERVED` | Destination receipt of the GUID proven, waiting for destination finality |
| `RECOVERY_REQUIRED` (`UNIVERSAL_DELIVERY_DELAYED`) | No proven delivery after 3,600 s: unresolved or retryable destination execution; LayerZero Scan link; observation continues |
| `RECONCILED` | Destination receipt final; evidence and FloFi fee obligation recorded |
| `RECONCILIATION_REQUIRED` | Divergence (wrong recipient/amount/path, or a delivery already claimed by another run) |

Delivery is discovered on chain by FloFi, keyed by the GUID: on an EVM destination, `OFTReceived(guid)` logs of the destination OFT (bounded
windows of 2,000 blocks × 5 up to the head; the durable cursor `layerZeroScanFrom` never passes the safe head and is recorded only when it moved by
a full observation budget, so waiting polls do not grow the append-only run log), then the receipt must be canonical and successful, from the
source eid, to the reviewed recipient, for exactly the reviewed amount, with the matching mint; on Solana, the recipient's BRS associated token
account's finalized signatures since the Review slot (paged, at most 100 per observation), a successful transaction whose OFT program `lz_receive`
(top-level or inner, v0 lookup tables included) carries the GUID — recomputed from its nonce, both eids, the pinned peer and the store — the
recipient and amount, and token balances crediting exactly the sum of that transaction's credits to the recipient. Every message (GUID) settles
exactly one run, even when one destination transaction executes several messages. The worker's existing observation loop drives it (same persistence, bounded
polling, idempotent saves, recovery after refresh or restart). FloFi never resubmits a source transaction; a destination retry is LayerZero's
permissionless `lzReceive` retry and is not automated by FloFi. No database migration: new fields are optional members of the existing
append-only JSON run record (`messageGuid`, `layerZeroScanFrom`, delivery `discoveredBy: CHAIN_SCAN`).

## P08–P10 — surfaces, composition and UX

- Authoring (Canvas, Web Chat, MCP, Telegram share `universal-bridge-authoring.ts`): a BRS → BRS bridge on a registered pair adds `layerzero`
  to the automatic route's providers; every other bridge keeps exactly its earlier providers (and workflow hash). `LayerZero` can be pinned
  ("via LayerZero"), and is refused for any other asset. Selection stays best guaranteed minimum: LayerZero is never forced.
- Discovery (MCP/Copilot `discover`, Bridge card estimates): LayerZero appears only for a registered BRS pair (Solana source with its reason).
  Capability discovery lists BRS on Base and Ethereum for `bridge`; the Copilot capability text (shared by Web Chat, MCP planning and Telegram)
  states the four executable directions, the two that are not, and the fee, generated from the registry.
- Workflow composition: a LayerZero delivery funds a later step only with its own proof (`LAYERZERO_OFT_V2_V1`), reconciled and final, at the
  delivered amount (never the quote or the source amount), on Solana as on EVM (unit-tested in `received-amounts.test.ts`). Workflows B and C
  (bridge to Solana, then the existing Jupiter swap) use the existing multi-step runner and bindings unchanged; no end-to-end BRS sequence was run
  in this build (the runner's suites are Postgres suites run by CI). Workflow A (swap on Solana, then bridge from Solana) needs the Solana-source
  send, which is not executable.
- Review (EN/PT): provider "LayerZero", the messaging fee as paid separately, the maximum sent and its refund, a notice that the source
  confirmation is not the delivery, and the correct statement of who pays a missing Solana token account's rent.

## Not proven / blockers

- **No real-fund execution** of any route; no observed production delivery through FloFi. The delivery verifiers are tested against
  in-memory receipts and transactions shaped after the OFT ABI and the observed Solana `send` layout, not against a recorded FloFi delivery.
- **Solana-source sends (P05)** are not built. Nora's own sends from Solana (e.g. slot 482,750,344) use 43 accounts and an address lookup
  table for the endpoint's send library, executor, DVNs and price feeds. LayerZero's official Solana SDKs are BUSL-1.1 with large dependency
  trees; adopting them, or implementing that account derivation from public program behaviour, is an owner decision.
- Public RPC limits: `mainnet.base.org` refused `eth_getLogs` during this build. Production delivery discovery needs RPCs that serve logs
  (the existing `GRYLOO_BASE_RPC_URL` / `GRYLOO_ETHEREUM_RPC_URL` overrides and fallbacks).
- The 10 % fee headroom and the 3,600 s attention window are engineering defaults, not protocol requirements. There is no absolute ceiling on the
  messaging fee (it is shown at Review and approved in the wallet); adding one is an owner decision.
- Route selection (`BEST_MINIMUM_OUTPUT`) compares guaranteed minimums; LayerZero's minimum equals the amount while its messaging fee is paid
  outside the quote, so for small amounts it can rank first while costing more in ETH. Whether to rank by net cost is an owner decision.
- A destination message that LayerZero's executor fails to execute is retryable by anyone on the destination; FloFi shows the LayerZero Scan link
  and keeps observing, but does not perform that retry.
- The unit tests replay recorded mainnet reads and in-memory receipts; the service tests mock admission and delivery discovery. The LayerZero path
  cannot run in the MOCKED/fork browser acceptance (the adapter exists only on public mainnet).
- Nora's documentation could not be read; the on-chain facts above should be cross-checked by the owner.

No new dependency, environment variable or database migration. The pinned Gitleaks and Node 24.21.0 were used only locally for the gates.

## Specialist review (read-only reviewers; `agent_guard.py impact` selected 10 must-review and 8 dependency-only domains)

| Domain | Result | Disposition |
| --- | --- | --- |
| flofi-bridge | 5 findings, highest medium, nothing blocking | Fixed: cursor never passes the safe head; Solana paging; GUID-keyed delivery claim; Solana ProgramData pin; destination receive-ULN check. Coverage gaps addressed (inner instruction / v0, two messages in one tx, conditional assertion). |
| flofi-security | 7 findings, highest medium, nothing blocking on financial authority | Fixed: GUID claim, safe-head cursor, Solana program pin, receive config, freeze checks (`isFrozen`, frozen Solana token account). Open (owner decision): absolute messaging-fee ceiling; OFT `owner()`/delegate not read. |
| flofi-workflow | 6 findings, highest high (run-log growth) | Fixed: cursor recorded only per full scan budget (bounded log), safe-head cursor, Solana paging, LayerZero pin refused for non-executable pairs and not offered, lossless routing round-trip. Open (owner decision): ranking by guaranteed minimum ignores the separate messaging fee. |
| flofi-wallet-execution | 5 findings, highest medium, nothing blocking | Open: a lost hash is recovered only through the owner's nonce (an EIP-7702 delegated or nonce-shifted send would stay unresolved; no double send), no source-side GUID claim, `observe` still reads a BRS allowance to Relay's Depository, evidence does not record the actual messaging fee paid/refunded, no durable Solana signature cursor. |
| flofi-mcp, flofi-protocol-integrations | Not completed (the reviewers stopped on a usage limit) | To be re-run. |
| flofi-chat, flofi-channels, flofi-frontend-ux, flofi-infrastructure-ci | Not run | The owner asked for the PR to be opened as it stands. |
| 8 dependency-only domains | Not run | Same. |
