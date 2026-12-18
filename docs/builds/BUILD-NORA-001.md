# BUILD-NORA-001: BRS on-chain integration

Nora Finance's BRS (Brazilian Real Stablecoin) is registered as a FloFi asset on Solana, Base and Ethereum mainnet through the existing
registries. No Nora API, credentials, whitelisting, minting, redemption, Pix or bridge integration is part of this build. FloFi is not
a Nora partner, and nothing here states or implies a guaranteed BRS value, redemption or liquidity.

## Canonical identity

Source of truth: <https://docs.nora.finance/integrate/addresses> and
<https://docs.nora.finance/integrate/core-concepts/brs-token>, read 2026-12-18. Production identities only.

| Network | Identity | Decimals | Token standard |
| --- | --- | --- | --- |
| Solana mainnet-beta | `BRSxQRUaGswjLs7ewcH7uXj3r7SgmfKSSLLXyCKHZtUo` | 6 | SPL mint, classic SPL Token program |
| Base (eip155:8453) | `0x0000006238e3C7797Ae71827da303560bae1B125` | 6 | ERC-20 (upgradeable proxy) |
| Ethereum (eip155:1) | `0x0000006238e3C7797Ae71827da303560bae1B125` | 6 | ERC-20 (upgradeable proxy) |

Nora's sandbox identities (`BRS2CELW…pBk4`, `0x0000884179F8…B125`) are a different asset and are never registered. The same EVM address on
Polygon, Optimism or any other chain is outside this build and does not resolve as BRS.

Read-only mainnet evidence, 2026-12-18 (indexer reads, not direct RPC):

- Solana (Jupiter token API): owner program `TokenkegQ…`, 6 decimals, Jupiter `verified`, freeze authority set (Nora's Squads vault).
- Base and Ethereum (Blockscout token API): `symbol=BRS`, `decimals=6`, type ERC-20. The on-chain name is "Nora Brazilian Real Stablecoin";
  FloFi uses Nora's documented name "Brazilian Real Stablecoin".
- Nora states that ordinary transfers between holders are not restricted; only Nora mints and burns need a whitelister grant.

Before any route, the Jupiter swap compiler reads the BRS mint from the chain (classic SPL Token owner, initialized, 6 decimals), as it does
for unlisted mints; SOL, USDC and USDT keep their earlier slot read. Every execution path reads balances and token accounts on chain.

## What changed

- `packages/action-registry/src/nora-brs.ts`: the single BRS identity (addresses, decimals, BRL denomination, source).
  `registeredStablecoinCurrency` records BRL for the exact identity only, never by symbol.
- Base and Ethereum pinned catalogs (`asset-registry.ts`): BRS pinned with Nora's provenance and Nora's published logo
  (`asset-logo-rules.ts`, Nora's own prefix only). A token list that lists another `BRS` ticker, or Nora's address under another identity,
  fails closed (`*_PINNED_ASSET_MISMATCH`), as for every pin.
- Solana: `SOLANA_MAINNET_TOKENS` gains exactly the BRS mint (SOL, USDC, USDT unchanged; unlisted-mint policy unchanged). The verified
  Solana transfer registry gains BRS (`spl-token`), so Send and Solana Batch Payment take it.
- BRL semantics: `fiatCandidates` offers BRS for R$ / reais / BRL and never for USD. BRS is not in `CANONICAL_STABLECOINS`, so no USD feed or
  nominal peg values it. Its USD value comes only from CoinGecko on-chain data for its exact address, when available.
- Copilot capability text (shared by Web Chat, MCP planning and Telegram): Solana transfer assets are generated from the registry, and one
  BRS line states its denomination, identities, "never 1 BRS = 1 USD", and which swap routes FloFi can execute.
- MCP/Developer schema text and the Solana batch asset enum (`docs/developer/openapi.json` regenerated).
- The deterministic Solana chat grammars (swap, send, pay list) accept BRS, so Web Chat, Telegram and the Copilot sentences reach it.
- Capability discovery (MCP `get_supported_assets`, Copilot) lists BRS on Base and Ethereum for transfer and batch payment only, never for
  swap or liquidity: listing does not prove a Uniswap v3 pool. Copilot swap examples leave BRS out there.
- A written Brazilian real ("R$ 100", "100 reais", "BRL") is never turned into a BRS amount by the interpreter: when the proposal names BRS
  and the user did not write BRS or its name, FloFi asks which BRL stablecoin is meant (EN and PT).

## Capability matrix

| Capability | Solana | Base | Ethereum |
| --- | --- | --- | --- |
| Registry identity, search, Canvas selectors | Implemented | Implemented | Implemented |
| Portfolio discovery | Implemented (needs BRS in Jupiter's verified list, which it is today) | Implemented (pinned) | Implemented (pinned) |
| USD valuation | Only from CoinGecko on-chain price for the exact mint; otherwise "unavailable" | Same, exact contract | Same, exact contract |
| Research / compare / pools | Existing address-keyed CoinGecko tools | Same | Same; GeckoTerminal lists no pools |
| Swap | Implemented via Jupiter; a real route must be quoted at Simulate | Authorable, not advertised; **no executable route today** | Authorable, not advertised; **no executable route today** |
| Transfer | Implemented (SPL `TransferChecked`, batch payment) | Implemented (catalog ERC-20 transfer) | Implemented (catalog ERC-20 transfer) |
| Lending, liquidity | Not offered | Not offered | Not offered |
| Bridging | Not advertised (see below) | Not advertised | Not advertised |

Route evidence (GeckoTerminal and DexScreener, 2026-12-18, read-only):

- Solana: Meteora DLMM BRS/USDC (about $63k reserve). Read-only Jupiter quotes (`lite-api.jup.ag/swap/v1/quote`, the Metis router FloFi's
  `swap/v2/build` uses; context slot 482897515, 50 bps): 100 BRS → 17.541438 USDC (minimum 17.453731, price impact about 0.09%) and
  100 USDC → 569.508730 BRS (price impact about 0.008%), both one hop through Meteora DLMM. A quote is not an execution; FloFi re-quotes and
  simulates before any signature.
- Base: BRS pools exist on Uniswap v4, Aerodrome Slipstream and Curve. There is **no Uniswap v3 pool**. FloFi's EVM catalog swap executes only
  through Uniswap v3 (factory `getPool` per fee tier, then QuoterV2), so a Base BRS swap stops at the quote with no route. Adding a v4,
  Aerodrome or aggregator provider would be a new protocol integration, which this build does not authorize.
- Ethereum: no BRS pool on any indexed venue. Total supply about 356 BRS.

Bridging: this build adds no bridge integration (no Nora LayerZero OFT path). The existing Universal Router already took any registered or
exactly referenced token, so BRS can be authored there by symbol now; it runs only if Relay, LI.FI, Mayan or Across returns a real quote,
and FloFi does not present BRS bridging as a supported capability.

Operational notes from review:

- Uniswap token list collisions: a future list entry with the ticker `BRS` at another address, or Nora's address under another identity,
  fails the whole Base or Ethereum list projection closed (pinned assets still resolve), exactly as for USDC and WETH today. The published
  list (`@uniswap/default-token-list` 23.1.0, 2026-12-17) has no such entry. Excluding such a twin instead of failing is an owner decision.
- Solana portfolio display of BRS depends on Jupiter's verified list, which includes BRS today; swaps and transfers use FloFi's registry.
- Nora's logo is loaded by the user's browser from `static.nora.finance` (presentation only, no server fetch), like the existing
  CoinGecko and explorer logo hosts.

## Not proven here

- No swap or transfer was executed and no wallet flow ran. The build environment cannot reach Solana/Base/Ethereum RPC, Jupiter or CoinGecko
  directly; the evidence above was read through public indexer and quote APIs, not through FloFi's own runtime.
- Tests use closed, in-process fakes. They prove identity, precision, resolution, BRL/USD separation, allowlist scope, portfolio discovery
  and Chat/Canvas composition, not provider uptime or execution.
