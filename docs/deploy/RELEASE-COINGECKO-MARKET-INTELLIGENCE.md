# CoinGecko Market Intelligence release (CG-001 to CG-009)

One release: the CoinGecko onchain provider (CG-001), Market Discovery (CG-002), Token Intelligence (CG-003), Market Intelligence in the chat
(CG-004), Intelligence to Execution with native Jupiter swaps of a token named by its exact mint (CG-005), Portfolio Intelligence (CG-006), the
four MCP market tools (CG-007), Market Monitoring through the existing Automations (CG-008), and its certification fixes (CG-009).

**No migration ships with this release.** Nothing here signs, submits or moves funds: every swap still needs its own simulation, Review and the
owner's wallet signature, and a market condition authorizes nothing. CoinGecko prices are reference data, never quotes.

## Release gate

Do not merge, change a production variable, activate a production automation handoff or deploy to production until the owner authorizes the
release after reading the certification result on the pull request. The steps below are for that moment, in this order.

## Production configuration

Values are entered by the owner in each platform's settings. Never copy a Staging value into production, and change no other variable.

| Variable | Vercel (web) | Railway API | Railway worker | Notes |
| --- | --- | --- | --- | --- |
| `COINGECKO_API_KEY` | already set for the V2 market cards: confirm | **set** | **set** | Server-only secret. The same production key in the three places. Without it on the API, token rules are refused at creation (`PRICE_ASSET_NOT_OBSERVABLE`); without it on the worker, stored token rules observe nothing (`PRICE_SOURCE_OFF`). Discovery, research and portfolio in the chat and the MCP market tools read it on Vercel. |
| `COINGECKO_API_PLAN` | `pro` for a paid key, else unset (`demo`): confirm | same value as Vercel | same value as Vercel | Must match the key (a paid key on the Demo host is refused). CoinGecko's filter across all pools, a token's own chart and trades, top holders and wallet PnL need a paid Analyst plan or above; below it they are reported as unavailable (plan required), never estimated. |
| `FLOFI_AUTOMATION_HANDOFF_MAINNET_NETWORKS` | not used in standard production | owner decision | not used | Only for a token rule that prepares a Jupiter swap: the list must include `solana` (keep every network already listed). Left as it is, such a rule is refused at creation by policy and notify-only token rules still work. Adding `solana` lets the API hand a prepared Solana mainnet swap proposal to its owner; it never signs or sends. |
| `FLOFI_COINGECKO_HARNESS` | **never** | **never** | **never** | Browser tests only (loopback fixture server). Refused on every hosted deployment. |

Unchanged and still required for the swap and portfolio paths: `JUPITER_API_KEY`, `GRYLOO_SOLANA_RPC_URL`, the Jupiter flow gate and its
owner-execution approval, and the Automations variables of [ENVIRONMENT.md](ENVIRONMENT.md) §5.

Order: set the CoinGecko variables on the Railway API and worker, redeploy both, confirm `automation.api_enabled` and the worker's start in their
logs, then merge and let Vercel deploy. Decide `FLOFI_AUTOMATION_HANDOFF_MAINNET_NETWORKS` separately; it can follow later.

## Quota protection (market data only)

- One provider per process with an in-memory cache, shared in-flight requests, a pause after a rate limit or a key refusal (one upstream call,
  then nothing until the pause ends) and Next's shared Data Cache on Vercel. On the Railway worker the same provider runs on plain Node (no Data
  Cache): its own cache shares one request among the rules watching one mint within CoinGecko's 60-second window, and a watch reads its tokens
  in one batched request.
- Web chat: each public market read is admitted by the existing public request limiter before CoinGecko is asked, counted in the upstream
  requests it can make (token research 8 on a paid plan, 5 on Demo; a list 1 to 6). Two budgets a minute: 96 per client address, and one for the
  whole web deployment (300 on a paid plan, 24 on Demo) so many addresses together leave room for the worker and MCP on the same key. A read over
  either answers "too many market data requests" and asks nothing upstream. Portfolio analysis keeps the Dashboard's access gate and admission
  window. A minute budget does not cap the plan's monthly credits: watch them in CoinGecko's dashboard.
- MCP: market tools need an authenticated account and keep its hourly budget (120 reads); portfolio keeps its own.
- Not limited here: financial amounts, trades or anything else a person does with their funds.

## What was certified, and how

See the pull request for the exact certified revision and the CircleCI result. Evidence levels, never mixed:

- **Local and CI suites (fixtures, MOCKED loopback):** unit, PostgreSQL, fork, schema, build, governance and the guarded browser profiles,
  including two new ones: `market-intelligence` (discovery, filters, search, duplicate symbols, research, comparison, EN/PT; a discovered token
  through the Jupiter simulate boundary; the wallet's portfolio and wallet isolation; a rate-limited provider) and `market-monitoring` (a
  discovered token monitored by its exact mint through the proposal card, armed, one occurrence on the crossing, pause and resume). The browser
  certification drives the chat engine under the suite's presentation; the V2 presentation itself has no browser profile and is accepted on
  Staging.
- **Live, read-only (no key needed):** Jupiter `/build` and Solana mainnet RPC through FloFi's own simulate path for tokens named by exact mint:
  USDC to token, token to USDC and token to token reach a Review with Jupiter's quote and a passing on-chain simulation; a Token-2022 mint, a
  decimals mismatch and an absent mint are refused before any route is used. Nothing was signed or sent.
- **Not verified from this build (needs the owner):** live CoinGecko answers (CoinGecko refuses onchain endpoints without a key), a native SOL
  input simulated with a wallet that has no wrapped SOL account, an owner-signed mainnet swap and its reconciliation, the staged product, and the
  journey in the real ChatGPT and Claude MCP clients.

## Owner validation on Staging

1. Set `COINGECKO_API_KEY` and `COINGECKO_API_PLAN` on the Railway Staging API and worker (Vercel Staging already has them). Optionally add
   `solana` to `FLOFI_AUTOMATION_HANDOFF_MAINNET_NETWORKS` on the Staging API to try a conditional swap rule.
2. Move the `staging` branch to the certified revision (a fast-forward; Staging is behind `main`). Confirm the Vercel build and that the
   Railway API and worker restarted healthy.
3. In the staged chat, with a real Solana wallet: "What is trending on Solana right now?", "Only those with liquidity above $1M", "Research the
   second token", "Compare 1 and 3", then "Swap 1 USDC into this token": Simulate, read the Review, sign in the wallet, and check the result
   reconciles. Repeat with "Swap 0.01 SOL into this token" and "Swap <amount> of this token to USDC".
4. "Analyze my Solana portfolio", "How did my portfolio perform over the last 7 days?", "Research the first holding"; then disconnect or switch
   the wallet and confirm the list is gone.
5. "Notify me when the second token rises above <a price just above the current one>": create it, wait for a check (every 15 minutes), and
   confirm one notification and no transaction. Pause, resume and archive it in Automations.
6. Compare three answers against CoinGecko's own pages for the same mint: a token's price and FDV, a pool's liquidity and volume, and a
   wallet's PnL. Report any figure that differs.
7. Connect the Staging MCP server in ChatGPT and in Claude: `discover_solana_tokens`, `research_solana_token`, `compare_solana_tokens`,
   `analyze_solana_portfolio`, then `compose_strategy` with a returned `strategyAsset`, `simulate_strategy`, the approval request, and the wallet
   signature on the approval page.

## Multichain extension (BUILD-FLOFI-MARKET-INTELLIGENCE-MULTICHAIN-001)

Base, Ethereum, Arbitrum One and Robinhood Chain join Solana in discovery, research, comparison, portfolio analysis, the MCP market tools
(`discover_tokens`, `research_token`, `compare_tokens`, `analyze_portfolio`; the four Solana tools remain), Telegram's public market answers and
token monitoring. Capability matrix and limits: [build report](../builds/BUILD-FLOFI-MARKET-INTELLIGENCE-MULTICHAIN-001.md). **No migration and no
new variable.**

- `COINGECKO_API_KEY` / `COINGECKO_API_PLAN`: unchanged; the same key serves the five networks. Telegram market answers and the web chat's
  multichain portfolio analysis draw on the same web deployment market budget; `FLOFI_COPILOT_TOOLS=off` turns Telegram market answers off.
- `FLOFI_AUTOMATION_HANDOFF_MAINNET_NETWORKS`: a token swap rule on Base, Ethereum, Arbitrum One or Robinhood Chain is handed to its owner only
  where that network is listed, as for the existing ETH routes. Notify-only token rules need nothing.
- Swaps from market data use each network's existing swap flow and gates, and only for assets its official catalog confirms; anything else is
  refused or, across networks, offered through the universal bridge, whose route is checked at Simulate.

Owner validation on Staging, in addition to the steps above, with a connected EVM wallet: "What is trending on Base?", "Compare the first token
with ETH on Base", "Research <exact contract> on Arbitrum One", "Show tokenized stocks on Robinhood Chain", "Analyze my portfolio on all networks",
"Swap 5 USDC into the second token" for a catalog token (Simulate and Review; sign only if you choose to), and a price alert on an Ethereum
contract. In Telegram: "trending tokens on Ethereum", then "research the second token". In ChatGPT and Claude: the four new tools, then
`compose_strategy` with a returned `strategyAsset` on its own network. Compare three figures with CoinGecko's pages for the same network and
contract.

## Rollback

1. Promote the previous production deployment in Vercel. No database step.
2. The Railway API and worker need no rollback for a chat or market-data problem. If token rules misbehave, remove `COINGECKO_API_KEY` from the
   worker and redeploy it: stored token rules then observe nothing and trigger nothing; every other automation is unaffected.
3. Revert the merge commit on `main` through a pull request and let certification run.
