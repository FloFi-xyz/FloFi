# BUILD-NORA-002: BRS omnichain bridging through LayerZero V2 OFT

Nora Finance's BRS moves between Base, Ethereum and Solana through its own LayerZero V2 OFT deployments. This build adds LayerZero OFT as a
native provider (`layerzero`) of FloFi's existing Universal Router, restricted to the verified canonical BRS deployments. It reuses the BRS
identity of BUILD-NORA-001 (`nora-brs.ts`); it uses no Nora API, credential, agreement, privileged wallet or fiat infrastructure, and changes
none of the BUILD-NORA-001 behaviour (its pending hardening items are not implemented here).

Base: `main` at `c105e9d` (PR #331, BUILD-NORA-001, already merged by the owner). Branch: `build/nora-002-brs-omnichain`.

## P01 — verified deployments (read-only mainnet, 2026-12-18)

Every value below was read from the chains themselves through public RPC (`mainnet.base.org`, `ethereum-rpc.publicnode.com`,
`api.mainnet-beta.solana.com`), read-only, and is pinned in `packages/action-registry/src/nora-brs-oft.ts`. FloFi re-reads all of it before
every quote, every Review and every execution; any drift fails closed (`UNIVERSAL_UNEXPECTED_CONTRACT`).

**Cross-check with Nora's official documentation (2026-12-18, continuation).** Nora's
[Addresses](https://docs.nora.finance/integrate/addresses) and [Bridging](https://docs.nora.finance/integrate/flows/bridging) pages were read
(through a fetch service; the build environment cannot reach `docs.nora.finance` directly). They match every pin: the BRS address on Base and
Ethereum, the Solana mint, the OFT program `oftBRWDv3cK6DSei44HnwBABHYynNTTQSEkFqTjUh2e`, the OFT Store `LzSyZHz…jVr`, the escrow `FJSzLf…9GtF`,
the program admin (Squads vault `AnPh3ST2…Mfh`), and the endpoint ids 30101 / 30184 / 30168 (Polygon 30109 and Optimism 30111 also listed, not
registered here). The documented call shape is what FloFi builds: `quoteSend(sendParam, false)`, then `send(sendParam, fee, refundAddress)` with
`msg.value` exactly equal to the `nativeFee` passed (FloFi passes the quoted fee plus its 10 % headroom as both, and the refund address, the
owner, receives the difference when the fee recomputed at send is lower), `minAmountLD = amountLD`, empty `extraOptions`/`composeMsg`/`oftCmd`, and
for Solana the recipient wallet's raw 32 bytes with the token-account rent inside `nativeFee`. Two documented behaviours refined the code's own
notes: a token pause does not make `quoteSend` revert (FloFi reads `paused()` on both sides itself), and a freeze on an EVM destination does not
stop the credit, which then stays on the frozen address (FloFi keeps refusing a frozen recipient: the BRS would be out of reach). Nora documents
Solana-source sends only through LayerZero's `@layerzerolabs/oft-v2-solana-sdk` plus LayerZero's address lookup table (see P05).

A live read-only recheck at 2026-12-18T21:02Z (`docs/builds/BUILD-NORA-002/readonly-preflight-recheck-2026-12-18T2102Z.json`) admitted every pin
again and quoted and simulated the four EVM-source directions (Base → Ethereum messaging fee then 1,787,047,471,614,456 wei; the other three
unchanged from 15:15Z; simulated gas identical). The continuation also pins the Solana mint authority at admission: the BRS mint's authority must
be the 1-of-2 SPL multisig `mintBGnu…MjTs` with the OFT Store among its signers (read live: signers `3XtoMqqb…Detz` and the Store; freeze
authority the Squads vault).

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

## Continuation — owner decisions (2026-12-18)

| Decision | Outcome |
| --- | --- |
| 1. Complete the critical reviews | flofi-mcp, flofi-protocol-integrations, flofi-wallet-execution (re-run on the fixes), flofi-chat and flofi-channels reviewed the working tree; findings fixed or recorded below. |
| 2. Solana-source sends only if independently verifiable, no BUSL-1.1 | Not built; the explicit refusal stays (P05 note in "Not proven / blockers"). |
| 3. No arbitrary absolute fee ceiling | None added. Disclosure (quoted fee, maximum sent, separate from the amount: Review, MCP display lines), wallet approval of the value, and `FEES_OUT_OF_BOUNDS` for a fee above the reviewed value at execution are kept. |
| 4. BEST by total economic cost, fail closed | `route-economics.ts` + `service.ts rankByEconomicCost`: when a candidate pays a fee outside its quote (LayerZero), every candidate is costed as its guaranteed minimum and everything paid outside the quote in the source native coin, source gas included (Relay's own estimate; LayerZero a bound of 470,000 gas at the Review's maximum fee per gas plus the OP Stack L1 bound). A route that dominates (at least the minimum, at most the cost) is chosen without any price; otherwise verified USD prices (the deployment's fresh Chainlink feeds: ETH, SOL, canonical USDC/USDT) decide by net value; otherwise nothing is selected (`UNIVERSAL_ROUTES_NOT_COMPARABLE`, EN/PT on every surface; the person names the provider: "via LayerZero", or MCP routing `layerzero`, now accepted). BRS has no verified price, so in practice a non-dominated BRS comparison fails closed. The backend (cloud API) builds no price reader (the automations price configuration does not load under its plain Node) and ranks by dominance only. Discovery recommends beside LayerZero only a dominating other route, and never LayerZero while another provider was still answering. Bridges without a LayerZero candidate keep the guaranteed-minimum ranking unchanged. |
| 5. Wallet-execution findings | Transaction identification: a lost or nonce-shifted send is found from the source OFT's `OFTSent` (indexed owner), only when its transaction is exactly the reviewed send; a known pending hash is never replaced; a byte-identical sibling run's send is never taken (another run's nonce intent or message claim); a different nonce stays divergent (`UNIVERSAL_NONCE_MISMATCH`); a delegated EIP-7702 send surfaces through the nonce conflict with its hash. Source-message claim: one GUID is the source of one run (`layerzero-source-<guid>.xuni-source`, `UNIVERSAL_SOURCE_CLAIMED_BY_ANOTHER_RUN`). Allowance: no allowance is observed or shown for LayerZero (never Relay's Depository). Fee evidence: the settlement records the quoted fee, the value sent and the fee paid derived from the owner's balance across the block (only when the send was the owner's one transaction in it; otherwise null, "at most the value sent"), bound to the Review by the log validator and shown in the evidence. |
| 6. RPC `eth_getLogs` for delivery | Verified on the public endpoints (below); production values are secrets and were not read: the owner runs `scripts/nora-brs-rpc-logs-check.mjs` where they are set. A log-range refusal now fails over to the next configured endpoint, and a destination scan that cannot be read still moves a late run to attention (`UNIVERSAL_DELIVERY_DELAYED`). Source confirmation is never delivery. |
| 7. Cross-check with Nora's Addresses and Bridging pages | Done; everything matches (P01). |
| 8. Preserve existing behaviour | No new provider, environment variable, dependency, migration, fee or cap. Other bridges keep their providers, ranking and workflow hash. |

### Production RPC configuration (decision 6)

`scripts/nora-brs-rpc-logs-check.mjs` makes the reconciliation's own calls (a 2,000-block `eth_getLogs` window at the safe head on the BRS OFT, by
`OFTReceived` + GUID and by `OFTSent` + sender) against the endpoints the universal router uses, in order (`GRYLOO_<CHAIN>_RPC_URL` or the public
default, then `GRYLOO_<CHAIN>_FALLBACK_RPC_URLS`, then Alchemy when `GRYLOO_ALCHEMY_API_KEY` is set), printing hosts only. Read-only run on
2026-12-18T21:02Z without production variables: `mainnet.base.org` (the Base default) refused (`-32011 request limit reached`);
`base-rpc.publicnode.com` and `ethereum-rpc.publicnode.com` (the Ethereum default) served all three calls. Required in production (API and worker):
Base needs `GRYLOO_BASE_RPC_URL` or `GRYLOO_BASE_FALLBACK_RPC_URLS` naming an endpoint that serves these calls; Ethereum works on its default, a second
endpoint is advisable; a keyed Alchemy tier must allow a 2,000-block range; a non-public `GRYLOO_SOLANA_RPC_URL` is advisable for the Solana delivery scan.

## Not proven / blockers

- **No real-fund execution** of any route; no observed production delivery through FloFi. The delivery verifiers are tested against
  in-memory receipts and transactions shaped after the OFT ABI and the observed Solana `send` layout, not against a recorded FloFi delivery.
- **Solana-source sends (P05) stay refused** (`LAYERZERO_SOLANA_SOURCE_NOT_IMPLEMENTED`), per the owner's condition. Nora documents the Solana
  send only through `@layerzerolabs/oft-v2-solana-sdk`; that package, `@layerzerolabs/lz-solana-sdk-v2` and `@layerzerolabs/lz-v2-utilities` are
  BUSL-1.1 (npm registry, read 2026-12-18). Nora's own sends from Solana (e.g. slot 482,750,344) use 43 accounts and an address lookup table for
  the endpoint's send library, executor, DVNs and price feeds; no non-BUSL specification of those accounts' derivation was available to verify
  independently, and the owner ruled out approximating account metadata or transaction layout.
- RPC capability for delivery reconciliation: see "Production RPC configuration" below.
- The 10 % fee headroom and the 3,600 s attention window are engineering defaults, not protocol requirements. There is no absolute ceiling on the
  messaging fee, by owner decision: it is disclosed at Review (quoted fee and the maximum sent), approved in the wallet, and a fee above the reviewed
  value at execution is a route change (`FEES_OUT_OF_BOUNDS`), never signed.
- A destination message that LayerZero's executor fails to execute is retryable by anyone on the destination; FloFi shows the LayerZero Scan link
  and keeps observing, but does not perform that retry.
- The unit tests replay recorded mainnet reads and in-memory receipts; the service tests mock admission and delivery discovery. The LayerZero path
  cannot run in the MOCKED/fork browser acceptance (the adapter exists only on public mainnet).

No new dependency, environment variable or database migration. The pinned Gitleaks and Node 24.21.0 were used only locally for the gates.

## Specialist review

First round (HEAD 597fb07): flofi-bridge, flofi-security, flofi-workflow, flofi-wallet-execution (findings fixed or recorded in that version of this
record; the open wallet-execution items are decision 5 above). Continuation round (working tree on top of 597fb07):

| Domain | Result | Disposition |
| --- | --- | --- |
| flofi-wallet-execution | 7 findings, highest medium, none can produce a false delivery or a second claim | Fixed: sibling-send binding in the source scan, known pending hash kept, cursor not passed on an unreadable transaction, cursor recorded per full budget, fee "paid" only with a one-transaction block and labelled as derived from the balance, messaging-fee record bound to the Review. Recorded: no re-quote at handoff (a fee rise above the value reverts on chain; fails closed), a 4337 send is not surfaced, BEST biased toward the other route by the LayerZero gas bound. |
| flofi-mcp | 6 findings, highest medium | Fixed: MCP display lines show the messaging fee; routing `layerzero` accepted; LayerZero refusal families; wording. Recorded: BRS BEST workflow hash changed by NORA-002 (stale handoffs fail closed). |
| flofi-protocol-integrations | 8 findings, highest medium | Fixed: attention on scan failure, log-range failover, Solana mint authority pinned at admission, documentation. Recorded: the 470,000 gas bound is empirical; Solana delivery scan has no durable cursor (100 signatures per poll); Solana receive configuration and OFT owner/delegate not read; competing BRS routes mostly fail closed (no verified BRS price). |
| flofi-chat | 6 findings, highest medium | Fixed: no "guaranteed by the provider order" notice on a LayerZero Review, LayerZero refusals named on web Simulate, total-cost and Solana-source notes at composition, surface-neutral wording, PT "o FloFi". Recorded: the Canvas BEST label still says "highest guaranteed minimum". |
| flofi-channels | 4 findings, highest medium | Fixed: LayerZero never opens the compare window nor is recommended beside a pending provider; `get_quote` answers `UNIVERSAL_ROUTES_NOT_COMPARABLE` beside LayerZero; `UNIVERSAL_DELIVERY_DELAYED` wording. Recorded: channel status lines for a delayed message carry no LayerZero Scan link (existing pattern). |
| flofi-security, flofi-bridge, flofi-workflow, flofi-frontend-ux, flofi-infrastructure-ci and the 8 dependency-only domains | Not re-run in the continuation | The owner asked for MCP, protocol integrations, wallet execution, chat and channels. |
