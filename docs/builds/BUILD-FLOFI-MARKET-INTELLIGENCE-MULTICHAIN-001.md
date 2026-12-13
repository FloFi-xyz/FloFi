# BUILD-FLOFI-MARKET-INTELLIGENCE-MULTICHAIN-001: CoinGecko Market Intelligence on Base, Ethereum, Arbitrum One and Robinhood Chain

Scope: the existing CoinGecko Market Intelligence (CG-001 to CG-009, Solana) serves Base, Ethereum, Arbitrum One and Robinhood Chain through the
same provider, services, chat engine, MCP server, channels, execution planner and automation engine. No new network, market data provider, DEX or
execution protocol, automation type, interface, fee, financial limit, owner-only restriction or production configuration. Solana behavior is
preserved, and so are the PR #293 corrections (exact ETH/WETH automations, route wallets in manual creation).

Identity is always the pair (network, exact address): an ERC-20 contract (lowercase) or a Solana mint. Native ETH is the literal `native` asset,
never WETH. A CoinGecko name, symbol or label is display data and never selects an asset. The same address on two networks is two assets.

## Capability matrix

Evidence for every cell: unit and loopback PostgreSQL suites with recorded CoinGecko response shapes (see Verification). No cell is a live
provider read, a public execution or an owner signature from this build.

| Feature | Solana | Base | Ethereum | Arbitrum One | Robinhood Chain |
| --- | --- | --- | --- | --- | --- |
| Discovery: trending, new pools, search | Yes (unchanged) | Yes | Yes | Yes | Yes |
| Discovery: screen with filters/order | Yes (CoinGecko megafilter on Analyst+, else local sample) | Same | Same | Same | Same; plus stock-token screen (local sample of pools read, matched to the official Stock Token registry) |
| Token research and comparison by exact address | Yes (unchanged) | Yes | Yes | Yes | Yes (stock tokens are onchain tokens, not shares) |
| Native coin research | SOL via its mint (unchanged) | ETH: CoinGecko coin price, 24h change, volume, market cap; no pools or contract data | Same | Same | Same |
| Cross-network comparison | Yes | Yes | Yes | Yes | Yes |
| Web chat (deterministic, EN/PT) and follow-ups | Yes (unchanged) | Yes | Yes | Yes | Yes |
| Copilot agent tools | `*_solana_*` kept; `discover_tokens`, `research_token`, `compare_tokens` | New tools | New tools | New tools | New tools |
| Portfolio Intelligence (connected wallet) | Yes (unchanged contract) | Connected EVM wallet | Same EVM wallet | Same EVM wallet | Same EVM wallet; stock tokens valued per onchain token |
| Portfolio period moves | 1 to 30 days | ERC-20: 1 to 30 days; native ETH: 24h only (`NATIVE_HISTORY_UNAVAILABLE` beyond) | Same | Same | Same |
| Portfolio PnL | CoinGecko wallet PnL (plan permitting) | Per network, when CoinGecko states it | Same | Same | Same |
| MCP (read only) | Legacy Solana tools + `discover_tokens`, `research_token`, `compare_tokens`, `analyze_portfolio` | New tools | New tools | New tools | New tools |
| Telegram (public market reads) | Yes | Yes | Yes | Yes | Yes; no portfolio in chat channels |
| Execution from market context: same-network swap | Jupiter by exact `mint@decimals` (unchanged) | Existing `base-swap`, only for an asset the official catalog confirms | `ethereum-swap`, same rule | `arbitrum-swap`, same rule | `robinhood-swap`, same rule (Stock Token registry, USDG) |
| Execution: cross-network | Universal bridge (unchanged) | Universal bridge with exact `contract@decimals`, route checked at Simulate | Same | Same | Same |
| Automations: token price condition / watch | Yes (unchanged) | Yes, CoinGecko onchain price by exact contract | Yes | Yes | Yes |
| Automations: token swap action | Jupiter, USDC (unchanged) | Catalog asset only, USDC, owner-confirmed | Same | Same | Catalog asset only, USDG, owner-confirmed |

## Changes by workstream

- WS01 provider (`domain/onchain-market.ts`, `server/coingecko-onchain.ts`): registry entries `base`, `eth`, `arbitrum`, `robinhood` (CoinGecko
  onchain ids, distinct from asset-platform ids) with an EVM address rule; bytes32 pool ids (Uniswap v4) accepted for pools only, never as a token
  address; the provider cache is keyed by network.
- WS02 discovery and WS03 token intelligence (`domain/market-intelligence-chat.ts`, `domain/market-discovery.ts`, `server/market-intelligence-reads.ts`
  (new, shared by the web action and Telegram), `app/market-intelligence-action.ts`, `state/copilot-market-reads.ts`): network chosen from the
  registry's own vocabulary; one read per network for a cross-network ask; ordinals continue across networks; native ETH research through the
  existing market-asset read; a read whose rows or identity belong to another network is rejected (`MARKET_DATA_INVALID_RESPONSE`).
- WS04 Copilot (`server/copilot-market-tools.ts`, `server/copilot-agent.ts`, `domain/copilot-conversation.ts`): three network-explicit agent tools
  over the MCP builders; agent output still omits strategy identities; transcripts keep what FloFi did, never names or figures.
- WS05 portfolio (`domain/portfolio-intelligence.ts`, `server/portfolio-intelligence.ts`, `domain/portfolio-intelligence-chat.ts`,
  `app/portfolio-intelligence-action.ts`, `domain/onchain-portfolio.ts`): an optional `scope` (chains, separate Solana owner) validated against the
  connected wallet; the wallet read must return exactly the asked accounts and networks; prices, history and PnL keyed by (chain, address);
  multi-network PnL aggregates are never attributed to one network; omitting `scope` keeps the original Solana contract.
- WS06 MCP and channels (`mcp/market.ts`, `mcp/tools.ts`, `mcp/automations.ts`, `channels/*`): four read-only tools (`flofi.strategy` scope for
  reads, `flofi.runs` for the account's own consented wallets); legacy Solana tools delegate to the same code. Telegram answers public market
  questions deterministically, charged per conversation and against the shared deployment market budget; it never reads a portfolio. WhatsApp is
  unchanged.
- WS07 execution (`domain/market-execution.ts`, `domain/asset-catalogs.ts`, `engine/strategy-spec.ts`, `engine/strategy-engine.ts`): a market token
  enters a same-network EVM swap only when the official catalog resolves its exact contract and decimals, and that catalog's symbol resolves back to
  the same asset (`exactCatalogSymbol`); the public swap schema accepts `contract@decimals`, canonicalized to the catalog symbol (one meaning, one
  hash). A bridge leg may carry an exact `contract@decimals` with stated decimals; Simulate checks the route. Conflicting networks, unlisted
  contracts, unverifiable decimals and USD amounts that would need a price conversion are refused with a closed reason.
- WS08 automations (`automations/*`, `domain/market-monitoring-chat.ts`, `domain/copilot-automation.ts`, components): `TokenRef` accepts the five
  market networks; observations are batched per network and keyed by (network, address); a token swap action uses the catalog asset and the
  network's existing route quote; the binding loads the official catalog before binding or reproducing an exact token swap.
- WS09 Robinhood Chain: network entry, stock-token screen against the official registry, USDG-quoted catalog swaps, stock tokens valued in onchain
  token units (`tokenUnits` alongside the multiplier-adjusted display amount), and copy that a stock token is not the underlying share.

## Provider limitations (CoinGecko onchain)

- Demo plan: list pages 1 to 10. CoinGecko's filter across all pools (megafilter), a token's own chart and trades and top holders need a paid
  Analyst plan or above; below it they are reported `PLAN_REQUIRED`, never estimated, and screens are a local sample of the pages read.
- Top holders (beta) and wallet PnL coverage are whatever CoinGecko states per network; a missing section says why.
- Native ETH has no onchain token address: only CoinGecko's coin price, 24h change, volume and market cap; no pools, holders or contract history,
  and no portfolio history beyond 24 hours.
- Robinhood stock tokens: onchain token prices, not share prices; the stock screen covers the pools read only.
- Evidence ceiling: no CoinGecko read with a key was made from this build (no key in the build environment). An earlier session's log records
  read-only public GeckoTerminal answers for `arbitrum` (trending and new pools), `eth` (new pools) and `robinhood` (new pools, a search, a
  token, its info and pools, a pool chart); Base was not recorded. `token_price`, megafilter, token charts and trades, top holders and wallet
  PnL were never observed on an EVM network (their casing and per-network fields are taken from CoinGecko's documented shapes); a wallet PnL
  answer without per-token networks is refused, never attributed. Robinhood Chain support for top holders, honeypot flags, megafilter and
  wallet PnL is unknown and reported as CoinGecko answers.

## Execution limitations

- No new DEX or protocol: a discovered EVM token outside the network's official swap catalog cannot be swapped directly (`UNLISTED`, or `CATALOG`
  while the catalog cannot be loaded); it can be bridged only if a route exists at Simulate.
- A USD amount is never converted into a token quantity for EVM purchases or for any sale; FloFi asks for the amount in token units.
- Token swap automations are owner-confirmed only ("Automatic within limits" is not offered for them).
- Every execution keeps the existing deployment gates, simulation, Review and the owner's wallet signature; nothing here signs or submits.

## Configuration and migration

No migration and no new variable. Existing variables apply unchanged: `COINGECKO_API_KEY` and `COINGECKO_API_PLAN` (web, Railway API and
worker), the per-network swap gates and owner-execution approvals, and `FLOFI_AUTOMATION_HANDOFF_MAINNET_NETWORKS` (a token swap rule on a
network is handed off only where that network is listed). Telegram market reads follow the existing `FLOFI_COPILOT_TOOLS` switch (`off`
disables them) and draw on the same deployment market budget as the web chat.

## Verification

Evidence levels, never mixed: everything below is local (fixtures, mocked HTTP, loopback PostgreSQL). Live CoinGecko answers with a key, EVM
routes and quotes, Simulate against public RPC, owner signatures and real Telegram, ChatGPT or Claude clients were not exercised from this build.

- `pnpm --filter @defi-workflow-engine/reference-dapp typecheck` and ESLint on every changed file: pass.
- reference-dapp unit suites (`vitest run apps/reference-dapp/src`, excluding fork, PostgreSQL, live and remote): 836 files, 11,133 tests passed, 2 skipped (pre-existing skips).
- Loopback PostgreSQL 18 (disposable, `TEST_DATABASE_URL` on 127.0.0.1): `automations/{market-monitoring,multichain,worker,telegram}.pg`,
  `channels/core/{store,dispatch}.pg`, `channels/telegram/{channel,public-access}.pg`, `mcp/{market-approval,gateway}.pg`, and for the
  approval path `automations/approval.pg`, `mcp/handoff/{handoff,journey}.pg`, `server/native-signing/native-signing.pg`,
  `platform/approvals.pg`, `channels/telegram/workflow.pg`, and the workflow runs `workflow-runs/{confirm-run,universal-runs,delegated-run,
  cancel-run,batch-payment-run,bridge-batch-run}.pg`: 19 suites, 157 passed (with the earlier touched suites).
- Suites added or extended: provider, discovery and token intelligence (`server/*`), chat (`domain/market-intelligence-chat`,
  `market-language-variations`, `market-execution`, `market-monitoring-chat`, `portfolio-intelligence-chat`), Copilot tools, MCP
  (`mcp/market-intelligence`, `gateway`), Telegram (`channels/route-discovery`, `boundaries`), automations (`market-monitoring`, `.pg`,
  `boundaries`, `explain`), portfolio action and service.
- `python3 scripts/agent_guard.py check` and `python3 scripts/governance_lite.py`: see the pull request for the final run.
- CircleCI certification of the exact final head: see the pull request.

### Independent engineering reviews (advisory, read-only)

Selected by `agent_guard.py impact --base origin/main`; at most three at once; each bound to the reviewed commit.

| Specialist | Reviewed commit | Findings (highest) | Outcome |
| --- | --- | --- | --- |
| flofi-workflow | 89ddffbb, delta at 845118ca | 5 (low), 6 (medium) | fixed in 61dd517c and f2dfef25; pre-existing items recorded |
| flofi-security | 89ddffbb, delta at f2dfef25 | 3 (medium), 2 (low) | fixed in 61dd517c and 55c710ec; delta lows deferred |
| flofi-swap | 89ddffbb | 6 (medium) | fixed in 61dd517c; two pre-existing items recorded |
| flofi-mcp | 61dd517c | 8 (medium) | fixed in 55c710ec; lows recorded |
| flofi-channels | 61dd517c | 7 (medium) | fixed in 55c710ec |
| flofi-automations | 61dd517c | 6 (medium) | fixed in 55c710ec and f2dfef25; lows recorded |
| flofi-protocol-integrations | 55c710ec | 10 (medium) | fixed in 845118ca; lows recorded |
| flofi-chat | 55c710ec | 14 (medium) | fixed in 845118ca; lows recorded |
| flofi-bridge | 55c710ec | 4 (medium) | fixed in 845118ca; one pre-existing item recorded |
| flofi-data-privacy | 845118ca | 6 (medium, owner decision) | lows fixed in f2dfef25; disclosure is an owner decision |
| flofi-wallet-execution | 845118ca | 5 (medium) | fixed in f2dfef25; lows recorded |
| flofi-developers | f2dfef25 | 4 (medium) | deferred: the medium is a gap that predates this build (below) |
| flofi-infrastructure-ci | f2dfef25 | 7 (medium) | both mediums fixed in the final commit; lows deferred |

Not reviewed (dependency-only, no owned path or contract changed): flofi-admin-analytics, flofi-frontend-ux (presentational copy only),
flofi-lending, flofi-liquidity, flofi-transfer-payments; flofi-payments-billing is unaffected.

Deferred (non-blocking, recorded for the owner):

- Developer API: strategies are composed without loading official catalogs, so a non-pinned catalog token (symbol or the new
  `contract@decimals` form) composes only where the catalog is registered or pinned, and a temporary catalog miss surfaces as
  `INVALID_STRATEGY` / `STRATEGY_STALE`. The gap existed for catalog symbols before this build; it fails closed. Developer docs do not yet list
  the `contract@decimals` form or the `ASSET_*` reasons, and a `0x`-prefixed asset without `@` now refuses `ASSET_UNKNOWN` instead of
  `ASSET_ADDRESS_INVALID`.
- Security delta: the Solana-only portfolio request shape is not metered (as before this build); one Telegram conversation can use
  Telegram's whole market share (12 a minute on the Demo plan: about two token researches); an MCP DEX id is not passed through the text
  bound.
- Coverage: the CG-001 to CG-003 gap sentences still predate the MCP tools; the channel boundary suite is not a required suite; the Railway
  worker's on-demand catalog reads are not yet described in docs/deploy/WORKFLOW-RUNS.md (the worker needs the same `GRYLOO_<NETWORK>_MAINNET`
  gates as the web tier for a catalog token step to recompose there; otherwise the step waits and expires).

Findings fixed in this build (each with a regression test):

- Units guard (swap, workflow): an exact contract or mint after "into/to/for" and a written slippage tolerance are no longer read as an output
  amount, so supported Solana phrasing ("Swap 1000 <mint> into <mint>", "Sell 1000 of the second token for USDC with 1% slippage") keeps working;
  output amounts ("for 10 USDC") and a percentage of a balance are still refused, and a percentage or basis points is never read as a quantity.
- cbBTC and DAI are known assets: a request naming them keeps its own routing even when such a token is in the market context (swap).
- An uncatalogued EVM token's CoinGecko label written beside an amount is asked about (`LABEL`), never read as an asset of another network
  (workflow).
- A sale or pair amount is never kept for a different spent token on "instead" (workflow).
- A swap between two market tokens never takes the bridge's exact-contract rule, so an uncatalogued contract never enters a same-network swap
  (workflow).
- `contract@decimals` refusals keep the catalog's own reason (`ASSET_CATALOG_UNAVAILABLE`, `ASSET_DECIMALS_MISMATCH`, `ASSET_UNKNOWN`) and an
  ambiguous catalog symbol is `ASSET_REFERENCE_AMBIGUOUS`; the chat says `SYMBOL` instead of a decimals message (swap, workflow).
- A multichain portfolio analysis in the web chat is charged to the public market budgets before any CoinGecko read (history separately; a
  refused history leaves each move unavailable, never estimated); an MCP analysis of an EVM wallet also draws on the account's hourly market
  budget (security).
- Telegram market answers neutralize domains, URLs, @handles and /commands in CoinGecko names, show no web-only Markdown escapes and never send an
  empty message (security).
- The automation explanation names a catalog that could not be loaded instead of showing a raw outcome code (swap).
- The cross-network sale prompt no longer calls an EVM token a Solana token.
- A stored proposal or run recomposes with the official catalogs it names, loaded only when it does not recompose as it stands
  (`platform/recompose.ts`, the engine runtime's `prepareCatalogs`: web approval surface, Railway automation API, workflow-run worker; kept by
  the MCP budgeted runtime). A catalog that cannot be read now is temporary: `/approve` refuses with `ASSET_CATALOG_UNAVAILABLE` and leaves the
  proposal as it is (never a terminal `HANDOFF_STALE`), a run step stays PENDING and is retried (never blocked or halted), and the run
  service answers the same temporary code; a pinned-asset proposal reads no catalog at all (automations, wallet-execution, workflow).
- A token rule's saved-workflow action must trade the token against the network's quote asset, like a route action (automations).
- Copy for `AUTOMATION_TOKEN_ROUTE_UNAVAILABLE`, `AUTOMATION_ROUTE_NETWORK_UNSUPPORTED` and the catalog outcome label, EN/PT (automations).
- MCP: provider text that the output guard refuses (credential-shaped words, hex runs longer than a hash, long base64 runs) is broken up,
  so a token label cannot fail a market tool for every account; `compare_tokens` reads network names like the other tools; the
  per-wallet deadline of `analyze_portfolio` is measured against the tool's own cap; automation status gives EVM tokens as `address` only
  with a bounded label; instructions explain `strategyAsset` for Solana bridge legs, `strategyNote` codes and which tool carries PnL (mcp).
- Provider names, symbols, pool and DEX names and holder labels are shown inert on every chat surface (no domain, URL, @handle or
  /command entity, IPv4 and full-width dots included; control characters removed), including Telegram notes, clarifications and the
  approval message; a split Telegram market answer keeps its choices and link on the last part; Telegram as a whole uses at most half of
  the deployment market budget a minute; the channel boundary check covers accounts, workflow runs, executor, reconciler and the
  market-reads state module (channels).
- Chat: a pasted contract or mint after "token" is the token, never a list position; "com base no/na …" and "em base diária" never name Base;
  "o segundo token da Base" names the token's network (Portuguese "de/da/do <network>" funds an order only after an asset or amount, or a funds
  verb); a Solana mint stays on Solana in a clause without its own network, and contracts bind to their own clause ("to", "against", commas);
  an uncatalogued EVM label asks (`LABEL`); a kept network equal to the new token's own is dropped; after the model showed market data with its
  own tools, the stored list no longer answers "the second token"; Telegram and WhatsApp both link the Dashboard for a portfolio (chat).
- Native ETH: CoinGecko's own update time travels with the coin price; research and comparison say "Source: CoinGecko coin price (Ether),
  updated …" (or that no time was stated) with the informational line; a portfolio counts it in `prices.retrievedAt`, marks prices stale past
  15 minutes or without a time, reports a failed native read, and reads the coin price once for every EVM network (charged as its two requests)
  (protocol-integrations, chat).
- The stock-token screen reads the official Stock Token registry before any CoinGecko read is charged and answers
  `MARKET_STOCK_REGISTRY_UNAVAILABLE` without it; the zero address is never an EVM token; an EVM pool row is about the token paired against the
  network's catalog quote assets (WETH, USDC, USDT, USDG, DAI); Solana is again the onchain registry's first entry; the verified-feed fallback
  never prices a stock token's share count (protocol-integrations).
- Bridge: a sale to another network must name the asset that arrives (never defaulted by a symbol on the destination), the bridge's default
  output never looks up the placeholder of an unknown explicit reference, market bridge decimals stop at 36 (the IR and chain bound), and a
  proposal notes when a contract is outside FloFi's official swap catalog (any symbol shown at Review is unverified) (bridge).
- After the model showed market data with its own tools (also on a turn that returns an intent), neither the stored list nor the token
  researched earlier answers "the second token" or "the token we just analyzed"; a clone labelled with a well-known symbol ("USDT") asks
  like any uncatalogued label; "instead" keeps an amount and asset only on the network where they were (workflow).
- A wallet's PnL and a person's search text never enter the platform's shared Data Cache; quoted search text is used only when it looks like
  a token name; a channel's stored market context never carries a portfolio (data-privacy).

### Owner decisions

- Disclosure: on a paid CoinGecko plan, Portfolio Intelligence sends the analyzed wallet address to CoinGecko's wallet PnL endpoint, now
  for EVM wallets on Base, Ethereum, Arbitrum One and Robinhood Chain as it already did for Solana (MCP: under the same consent instant,
  `FLOFI_MCP_PORTFOLIO_LINKS_FROM`). The privacy policy names "blockchain and routing data providers", not CoinGecko. Whether to name
  CoinGecko, renew the /connections consent, or hold EVM wallet PnL until then is the owner's (and counsel's) decision; no legal text was
  changed in this build.
- The portfolio server action analyzes the public balances of any address it is given (documented design; the chat engine only passes the
  connected wallet). Binding the PnL call to the session's proven wallets would be a new restriction, left to the owner.

### Pre-existing behavior recorded for the owner (unchanged here)

- A slippage written in a chat market order is not carried into the proposal: the default applies with its note at Review (as on Solana before).
- "Buy $20 of the token" on Solana keeps 20 as the amount and asks which asset is spent; EVM targets ask for token units instead.
- The portfolio server action analyzes the public balances of the address it is given (documented design: the chat engine only ever passes the
  connected wallet); the Solana-only analysis keeps its admission window and is not charged to the market budget.
- A worker without a network's official catalog cannot reproduce a non-pinned catalog binding that is not a token rule (it reports
  `STRATEGY_STALE` until rebound); token rules load the catalog themselves.
- `get_portfolio` measures its per-wallet deadline reserve against the request budget rather than the tool cap (fixed here for
  `analyze_portfolio` only).
- A Solana-only portfolio analysis (web and MCP) is not charged to the market budget; an MCP EVM analysis is charged one hourly market unit
  per call, not per upstream request.
- An `analyze_portfolio` over `all` counts networks this deployment does not read as incomplete (`complete:false`), unlike `get_portfolio`.
- Rebinding a token rule reuses its stored catalog symbol: if the official list renames that symbol, the owner recreates the rule.
- An EVM token's display label in a rule is the one written at creation (the chat writes the catalog symbol; the composed asset at Review is
  always the catalog's own).
- The automation proposal card infers an EVM token route's availability from the network's ETH route; the server decides on creation.
- Telegram market answers, like every Telegram model turn, run only for conversations admitted to private access with the interpreter
  configured.
- A multi-token purchase delivered to Solana may take another listed mint as its recipient in the proposal; Review refuses it
  (`UNIVERSAL_RECIPIENT_IS_TOKEN_ACCOUNT`).
- Ordinal words stop at "tenth": "the 12th" of a multi-network list falls to the model instead of being resolved.
- A wallet change drops a market draft without the usual "question is stale" sentence.
- The agent's `research_token` / `compare_tokens` take contracts and mints only (native ETH research is the deterministic chat's), and
  `discover_tokens` has no stock-token filter.
- A stock token's last trade time (thin markets) is not shown beside its reference price; harness-mode stock catalogs are not marked as such
  in the stock screen.
- A user-funded run's delivery check (`preparedGroupDeliveryRefusal`) still recomposes without loading catalogs; a scheduled DCA bound to a
  saved Ethereum workflow with a non-pinned catalog asset is checked on the worker without loading the catalog (`STRATEGY_STALE` until
  rebound).
- When a network's deployment gate is off, a catalog token's proposal is refused as temporarily unavailable rather than with the gate's
  reason.


## Intentional test changes

- Unsupported-network fixtures (`coingecko-onchain`, `market-discovery`, `token-intelligence` tests) used Ethereum or Base mainnet, now
  supported; they now use Sepolia and Base Sepolia.
- `market-intelligence-chat.test.ts` "other networks are refused plainly (Solana only)" and the portfolio "covers Solana for now" assertion
  are replaced by multichain cases plus refusals of networks outside the registry and of testnets.
- `mcp/gateway.test.ts` and `copilot-market-tools.test.ts`: tool lists include the four (MCP) and three (Copilot) new read-only tools.
- `market-execution.test.ts` "Sell the second token with 50 bps slippage": now an order with no amount (FloFi asks how much) instead of a
  refusal, because a slippage tolerance is no longer taken for an output amount; output amounts and balance percentages are still refused.
- `app/portfolio-intelligence-action.test.ts`: a scoped (multichain) analysis is called with the market-budget admission.
- `mcp/market-intelligence.test.ts`: refused `contract@decimals` compositions assert their precise codes.
- `automations/boundaries.test.ts`: the scheduler's server imports now include `server/catalog-networks.ts`. The test additionally pins that
  only `automations/binding.ts` imports it, that the binding reads only `chain`, `mode` and `catalogFor` (never the RPC or swap runtime), and
  that the catalog fetch is GET with `redirect: 'error'`. The no-key/no-signing/no-submission checks are unchanged.
- `channels/boundaries.test.ts`: the channel server imports include `server/market-intelligence-reads.ts` and `server/public-request-limit.ts`,
  imported only by `channels/route-discovery.ts`, with a closure check that excludes accounts, wallets, portfolio, workflows and execution.
