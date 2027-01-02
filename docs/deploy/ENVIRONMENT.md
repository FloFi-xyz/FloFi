# Flofi runtime environment reference (BUILD-CLOUD-PARITY-001)

Bridge recovery read failover (`FIX-BRIDGE-RECOVERY-CAIO-001`): directed and Universal EVM bridges accept optional server-only comma-separated HTTPS `GRYLOO_BASE_FALLBACK_RPC_URLS`, `GRYLOO_ARBITRUM_FALLBACK_RPC_URLS`, `GRYLOO_ETHEREUM_FALLBACK_RPC_URLS` and `GRYLOO_ROBINHOOD_FALLBACK_RPC_URLS`. Their normal primary override remains authoritative. The existing `GRYLOO_ALCHEMY_API_KEY`, when configured, supplies an independent Base/Arbitrum/Ethereum path, including historical reads. At most four distinct paths are accepted, each chain-bound and limited to a 3-second read transport timeout. Credentials never reach the browser or logs. Outages and pruned historical state can use a configured fallback; reverts and wrong-chain answers are refused. No financial execution gate or production variable is changed by this build.

Every variable the reference app, the backend and the build read, per environment. Values are supplied by the hosting platform or
your own shell; none is committed. **No variable is `NEXT_PUBLIC_*`, and none may be**, with these reviewed exceptions, both non-secret on/off switches
inlined into the browser build: `NEXT_PUBLIC_FLOFI_JOURNEY_TELEMETRY` (§5k, issue #149) and `NEXT_PUBLIC_FLOFI_AVALANCHE` (§4a). Everything else below is
read on the server, and the browser only talks to its own origin plus, for Credentials → Add card, Mercado Pago's three Secure Fields origins (CSP
`connect-src 'self' https://api.mercadopago.com https://api-static.mercadopago.com https://secure-fields.mercadopago.com`).

Columns: **Dev** = local `next dev`/`next start` on WSL; **CI** = the GitHub Actions suites; **Preview** = a Vercel Preview
deployment; **Prod** = Vercel Production + the Railway API/worker. `—` means leave unset. "Hosted" means Vercel, Railway or
`FLOFI_DEPLOYMENT=hosted`.

## 1. Runtime selection and durable state

| Variable | Purpose | Secret | Where | Dev | CI | Preview | Prod | Default / when missing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `API_BASE_URL` | Forward every cloud flow to the remote Flofi API (`remote` runtime). HTTPS only (loopback HTTP allowed for tests). | no | Vercel | — | tests set a loopback URL | — (see note 1) | **required** (Railway API URL) | unset: embedded or local runtime |
| `API_AUTH_TOKEN` | Bearer token between the BFF and the API (≥ 32 chars); also keys wallet sessions when `FLOFI_SESSION_SECRET` is unset. | **yes** | Vercel + API | — | test value | — | **required** (same value on both) | API refuses to start in production without it |
| `DATABASE_URL` | PostgreSQL. API/worker: flow state. Vercel: durable platform state; also selects **embedded** flows on a hosted deployment **only when `API_BASE_URL` is absent**. Use the provider's **pooled** endpoint, `sslmode=verify-full` (applied to every remote server even when the string says `require` or nothing). | **yes** | API, worker, Vercel | optional for platform state or embedded flows | disposable loopback DBs only | **required** for embedded flows or MCP OAuth/Developer state — a database separate from Production | API/worker: **required**; Vercel: **required** for MCP OAuth/Developer state | no platform state without it; hosted without it and without `API_BASE_URL`: every flow `CLOUD_RUNTIME_NOT_CONFIGURED` |
| `DATABASE_MIGRATION_URL` | Direct (unpooled) owner URL for migration commands. | **yes** | Operator shell | optional for local-only DB | tests use loopback | optional for isolated bootstrap | **required** for operator migrations | local or dedicated Preview bootstrap may use `DATABASE_URL` |
| `DATABASE_ADMIN_URL` | Pooled admin web login on the same database and tenant as the product. | **yes** | Vercel server | optional | disposable loopback | required for hosted admin | required for hosted admin | `ADMIN_STORE_NOT_CONFIGURED` on hosted admin |
| `DATABASE_ADMIN_OPERATIONS_URL` | Dedicated admin operations login for Admin, Developer and Flight CLIs. | **yes** | Operator shell | required for CLIs | disposable loopback | required for CLIs | required for CLIs | CLI refuses without it |
| `DATABASE_FINOPS_WORKER_URL` | Dedicated FinOps billing loop login. | **yes** | Railway worker | optional | disposable loopback | required if hosted and enabled | required if enabled | optional loop reports a configuration failure |
| `DATABASE_POOL_MAX` | Connections per process. Vercel platform state and embedded runtime: 1–20, default 3; API/worker: 1–100, default 10. | no | all servers | — | — | optional | optional | 3 (Vercel) / 10 (API) |
| `FLOFI_RUNTIME` | `embedded` runs the embedded runtime outside a hosted platform (local verification). | no | Vercel/dev | optional | `cloud-runtime.spec.ts` | — | — | not embedded unless hosted |
| `FLOFI_DEPLOYMENT` | `hosted` declares a hosted deployment on a platform Flofi does not detect. | no | any | — | — | — | — | detected from `VERCEL` / `RAILWAY_*` |
| `FLOFI_DEPLOYMENT_ENVIRONMENT` | `staging` declares a **Railway Staging** API/worker (V2-QA-017). It relaxes one rule only: `FLOFI_PUBLIC_ORIGIN` may be the Staging's own exact `https://` origin instead of `https://flofi.xyz` (never `flofi.xyz` or a subdomain of it). It requires Railway metadata, no Vercel metadata and a dedicated `TENANT_ID` (not `default`); any other value or combination fails closed: the API and worker refuse to start (`backend.failed`, stage `config`, `DEPLOYMENT_ENVIRONMENT_INVALID` or `STAGING_TENANT_REQUIRED`), and any other server reading it has no public origin and no tenant (automations, MCP OAuth, Developer, Channels: `reason TENANT`). Managed-wallet and card origins stay unavailable on a declared Staging. Every other production rule still applies. | no | Railway Staging API + worker | — | — | — | **never** (Railway production leaves it unset) | unset: a Railway environment is production |
| `FLOFI_APP_SURFACE` | **Rollback switch of the V2 official release** ([RELEASE-V2-OFFICIAL.md](RELEASE-V2-OFFICIAL.md)). Unset (or any other value): every `/app` page is FloFi V2. Exactly `legacy`: `/app` is drawn by the previous presentation of the same workspace, with the framing rule it always had (same layout and pages; nothing is rewritten; `/app/v2` addresses still redirect to `/app`). Read by the web server on every request: no rebuild, but a hosted deployment reads a changed value only after a redeploy. | no | Vercel | optional | V2 by default, `legacy` only for explicit rollback profiles | — | **unset** | unset: V2 |
| `FLOFI_MIGRATE_ON_BUILD` | `preview`: the Vercel build applies the shipped migrations to the Preview `DATABASE_URL` (refused for any other `VERCEL_ENV`, and — changing nothing — for a database that a non-Preview deployment writes to: `PREVIEW_DATABASE_NOT_DEDICATED`). The check recognises Preview state by its `pv-` tenant, so it **cannot see a declared Railway Staging** (which writes under its branch's `pv-` tenant): never set this on a Preview whose `DATABASE_URL` is the Staging database; the Staging schema is migrated by its owner-run activation only. | no | Vercel build | — | — | recommended with a dedicated Preview database | — (run owner migrations separately) | no migration at build |
| `TENANT_ID` | Tenant of a Production/local deployment. **Ignored on Previews**, which always use `pv-<branch>-<hash>`. **Required on a declared Railway Staging** (not `default`): the Vercel Preview tenant of the branch it serves, e.g. `pv-staging-e919a753` for `staging`. | no | API, worker, Vercel | — | tests | ignored | optional | `default` |
| `PORT`, `HOST` | API listener. | no | API | — | — | — | Railway injects `PORT` | `0.0.0.0:8080` |
| `WORKER_ID`, `WORKER_CONCURRENCY` | Worker identity / parallel items. | no | worker | — | — | — | optional | host-pid-random / 4 |
| `OBJECT_STORE_ENDPOINT`, `OBJECT_STORE_BUCKET`, `OBJECT_STORE_REGION`, `OBJECT_STORE_FORCE_PATH_STYLE`, `OBJECT_STORE_PREFIX` | S3-compatible Evidence export store. | no | worker, API, (Vercel optional) | — | — | optional | worker: **required** | evidence stays in the durable run log only |
| `OBJECT_STORE_ACCESS_KEY_ID`, `OBJECT_STORE_SECRET_ACCESS_KEY` | Bucket-scoped credentials. | **yes** | same | — | — | optional | worker: **required** | — |
| `EVIDENCE_DIRECTORY` | Filesystem evidence store. **Refused on a hosted Vercel deployment** (`EVIDENCE_STORE_FILESYSTEM_FORBIDDEN`). | no | dev only | optional | tests | — | — | none |

Note 1 — a Preview that sets `API_BASE_URL` forwards to that API, which runs **its own** code (Railway deploys `main`) and its
own tenant. Use it only to test frontend-only changes against Production; otherwise give the Preview its own `DATABASE_URL`.

### Production: remote flows and direct durable platform state (BUILD-PLATFORM-STATE-001)

Production Vercel may have `API_BASE_URL`, `API_AUTH_TOKEN` and `DATABASE_URL` simultaneously. `API_BASE_URL` always takes
precedence: `flowRuntimeKind(env) === 'remote'`. Simulate, Review, execution lifecycle, runs, status, reconciliation and evidence
continue through the Railway API/worker. `DATABASE_URL` does not move financial flows into Vercel.

Vercel uses the pooled Neon `DATABASE_URL` directly for MCP OAuth, MCP accounts/wallet links/handoffs and Developer API
projects/keys/approvals/webhooks. Both surfaces and the shared approval store use one server-side `platformStateHost`, scoped
to exactly `deploymentTenant(env)`. Embedded deployments reuse their existing runtime pool. Remote deployments open a state
pool without constructing a flow backend. Every new pool verifies the shipped migration identities and ensures its tenant;
startup never applies migrations. Missing/invalid/unreachable PostgreSQL or a stale schema fails closed with the existing
surface store-unavailable errors. The process cache holds only pools and startup promises; durable state is PostgreSQL.

Reuse `DATABASE_URL`: the existing API-first selection already guarantees remote flows, and the existing PostgreSQL schema
contains these stores. No additional database secret or migration is introduced. Production Vercel and Railway must target the
same database and production tenant (`TENANT_ID`, default `default`); Preview tenant derivation remains branch-scoped.

**Owner action after merge and acceptance:** add the pooled Neon `DATABASE_URL` to Vercel **Production** and redeploy. Keep
`API_BASE_URL` (Railway HTTPS URL) and `API_AUTH_TOKEN` (the existing shared server token) configured. `DATABASE_POOL_MAX` is
optional (default 3); if supplied, use 1–20. MCP consumer access still requires `FLOFI_MCP=enabled`, `FLOFI_MCP_OAUTH=enabled`,
`FLOFI_PUBLIC_ORIGIN` and a dedicated `FLOFI_MCP_OAUTH_SECRET`; Developer access still requires `FLOFI_DEVELOPER=enabled`,
`FLOFI_PUBLIC_ORIGIN` and a separate `FLOFI_DEVELOPER_SECRET`. Existing invite/access and sandbox policies remain in force.
This build configures no production variables, issues no live developer credentials and adds no signing or financial authority.

## 2. Wallet session

| Variable | Purpose | Secret | Where | Dev | CI | Preview | Prod | Default / when missing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `FLOFI_SESSION_SECRET` | MAC key for the HttpOnly EIP-4361 session cookies (≥ 32 chars, `openssl rand -hex 32`). Rotating it signs every wallet out; no funds or runs are affected. It also keys (HKDF, own purpose) the web Chat's 15-minute initiation references (RELEASE-REVENUE-ORIGINS-0037.md §2b): rotation only makes Chat executions in flight record as Web Editor. | **yes** | Vercel | optional | tests | **required** (unless `API_AUTH_TOKEN` is set) | optional (`API_AUTH_TOKEN` is used) | local: a per-process key; hosted: `WALLET_SESSION_NOT_CONFIGURED` |

Sessions are bound to the host that issued them, so Production and every Preview reject each other's cookies even with a shared key.

## 3. Flow enablement (explicit per flow; nothing is on by default)

Set on the API **and** worker in Production; on Vercel for a Preview running the embedded runtime. A flow without its gate
answers `*_NOT_ENABLED`.

| Variable | Flow / networks | Preview | Prod |
| --- | --- | --- | --- |
| `GRYLOO_PUBLIC_TESTNET=record` | Uniswap v3 USDC/WETH swap — Base Sepolia, Ethereum Sepolia | recommended | as chosen |
| `GRYLOO_UNISWAP_LIQUIDITY_TESTNET=live` | Uniswap v3 concentrated liquidity — Base Sepolia, Ethereum Sepolia | recommended | as chosen |
| `GRYLOO_UNISWAP_LIQUIDITY_EXECUTION=DISABLED` | keeps liquidity Simulate/Review-only | optional | optional |
| `GRYLOO_SUPPLY_TESTNET=live` | Aave V3 Supply/Borrow/Repay/Withdraw — Base Sepolia USDC, Ethereum Sepolia WBTC; and the Supply → Borrow → Swap composition (which also needs `GRYLOO_ALCHEMY_API_KEY`) | recommended | as chosen |
| `GRYLOO_ROBINHOOD_TESTNET=live` | native test-ETH self-transfer — Robinhood Chain Testnet | recommended | as chosen |
| `GRYLOO_ETHEREUM_SEPOLIA_TRANSFER=live` | native test-ETH self-transfer — Ethereum Sepolia | recommended | as chosen |
| `GRYLOO_ROUTER_TESTNET=live` | Cross-chain Router — Base Sepolia → Arbitrum Sepolia test USDC (LI.FI or Across) | recommended | as chosen |
| `GRYLOO_ROUTER_TESTNET_EXECUTION=DISABLED` | keeps the testnet Router Simulate/Review-only | optional | optional |
| `GRYLOO_SOLANA_DEVNET=live` | Orca Whirlpools swap and liquidity — Solana Devnet | recommended | as chosen |
| `GRYLOO_SOLANA_DEVNET_EXECUTION=DISABLED` | keeps both Devnet flows Simulate/Review-only | optional | optional |
| `GRYLOO_ROUTER=live` | Cross-chain Router — Base → Arbitrum One and (BUILD-BASE-001) Arbitrum One → Base, **Simulate/Review only** | — | as chosen |
| `GRYLOO_JUPITER=live` | Jupiter — Solana mainnet-beta, **Simulate/Review only** | — | as chosen |
| `GRYLOO_ORCA_MAINNET=live` | Orca Whirlpools concentrated liquidity — Solana mainnet-beta, verified SOL/USDC 0.30% pool (BUILD-SOLANA-MAINNET-001; cloud flow `orca-liquidity-mainnet`), **Simulate/Review only** | — | as chosen |
| `GRYLOO_METEORA_MAINNET=live` | Meteora DLMM concentrated liquidity — Solana mainnet-beta, the registered SOL/USDC pool (BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001; cloud flow `meteora-liquidity-mainnet`), **Simulate/Review only** | — | as chosen |
| `GRYLOO_KAMINO_LENDING=live` | Kamino Lend (KLend) Supply/Borrow/Repay/Withdraw — Solana mainnet-beta, the pinned Main Market SOL/USDC/USDT reserves (BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001; cloud flow `kamino-lending`); market and position reads are read-only. **Simulate/Review only**. **Hosted activation requires migration 0039 applied first** (owner/operator action, [RELEASE-LENDING-PURGE-0039.md](./RELEASE-LENDING-PURGE-0039.md): without it an owner cannot delete a lending simulation from History) and follows the release order below | — | as chosen |
| `GRYLOO_JUPITER_LEND=live` | Jupiter Lend Supply/Borrow/Repay/Withdraw — Solana mainnet-beta, Earn (SOL/USDC/USDT) and the Borrow vaults 1 (SOL/USDC) and 2 (SOL/USDT) (BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001; cloud flow `jupiter-lend`); vault operations use the official Lend API on the existing `api.jup.ag` gateway and `JUPITER_API_KEY` (no new provider or secret). **Simulate/Review only**. **Hosted activation requires migration 0039 applied first** (owner/operator action, [RELEASE-LENDING-PURGE-0039.md](./RELEASE-LENDING-PURGE-0039.md)) and follows the release order below | — | as chosen |
| `GRYLOO_ROBINHOOD_MAINNET=live` | Robinhood Chain mainnet (BUILD-RH-002): the official Stock Token catalog (Canvas search, chat, MCP), catalog swaps, token transfers, Uniswap v3 liquidity and the Router routes Base/Arbitrum USDC ⇄ Robinhood USDG, **Simulate/Review only** | — | as chosen |
| `GRYLOO_BASE_MAINNET=live` | Base mainnet (BUILD-BASE-001): the Base asset catalog — pinned ETH/USDC/WETH plus the Uniswap Labs Default Token List, read server-side from `https://tokens.uniswap.org` (no redirects, size-capped, validated fail-closed, never a recorded copy) — for Canvas search, chat, Copilot and MCP; catalog swaps; ETH and token transfers (OP Stack L1 data fee bounded at Review and reconciled); Uniswap v3 liquidity; Aave V3 USDC Supply/Borrow/Repay/Withdraw. **Simulate/Review only**. In-process server actions additionally need `NODE_ENV=development`; hosted deployments use the cloud flows (`base-swap`, `base-mainnet-transfer`, `base-liquidity`, `base-aave`). The BUILD-002 Base USDC ⇄ WETH reference swap keeps its observation and fork paths; it uses the Base swap flow only when this gate is on and the Mode A fork runtime is unavailable | — | as chosen |
| `GRYLOO_ROUTER_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`, `GRYLOO_JUPITER_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`, `GRYLOO_ORCA_MAINNET_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`, `GRYLOO_METEORA_MAINNET_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`, `GRYLOO_ROBINHOOD_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`, `GRYLOO_BASE_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`, `GRYLOO_KAMINO_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`, `GRYLOO_JUPITER_LEND_OWNER_EXECUTION=MAINNET_OWNER_APPROVED` | real-funds owner execution (deployment-wide: any connected user signs with their own wallet; no wallet allowlist; the Router gate also covers Arbitrum One → Base) | **never** | only by explicit owner decision; not set by this build |

**Kamino Lend / Jupiter Lend release order (BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001; owner/operator actions, none set by this build).**
1. Apply 0039 (`lending-purge-migrate`, exact schema 38) and the schema-39 least-privilege policy first (`git show 1e3d7990:docs/deploy/database-privileges/policy.sql`; this
   tree's policy is pinned to the schema-40 ledger and needs 0040).
2. Enable `GRYLOO_KAMINO_LENDING` / `GRYLOO_JUPITER_LEND` only after the API, the worker and the web all run this build (a component on an
   older build does not know the `kamino-lending` / `jupiter-lend` flows). The owner-execution opt-ins are a separate, later decision.
3. Before a rollback to a build without these flows: remove the two owner-execution opt-ins first (nothing new is signed or sent; the flows stay
   live, so the worker keeps observing), let every SUBMITTING / SUBMISSION_RESULT_UNKNOWN / PENDING lending run settle, and only then turn
   `GRYLOO_KAMINO_LENDING` / `GRYLOO_JUPITER_LEND` off (with a flow off the worker only postpones its observation) and roll back.
4. Never leave unsettled lending runs while any component runs a build without these flows: a build that does not know a flow dead-letters
   its `reconcile` items (`WORK_PAYLOAD_INVALID`, attention required), the sweep does not re-arm them, and Admin Support's "Resume transaction
   check" refuses that stop reason (it is classed as needing an engineering fix). Steps 2 and 3 prevent it; if it happens anyway, the run is
   recovered by the owner re-opening it in FloFi (its Observe / status read re-checks the signature read-only; nothing is ever resent).

## 4. RPC endpoints and provider keys (optional; all HTTPS, no credentials in the userinfo part)

Each override replaces exactly one chain's public endpoint for every flow on that chain; a client never falls back to another
chain, to Mainnet or to localhost, and every response's chain identity is verified.

| Variable | Chain | Public default | Secret |
| --- | --- | --- | --- |
| `GRYLOO_BASE_SEPOLIA_RPC_URL` | Base Sepolia 84532 — Uniswap swap and liquidity, Aave, Router testnet source (BUILD-CLOUD-PARITY-001: now also Aave and the swap). Must support `eth_simulateV1`. | `https://sepolia.base.org` (Aave: `https://base-sepolia.gateway.tenderly.co`) | if keyed |
| `GRYLOO_ETHEREUM_SEPOLIA_RPC_URL` | Ethereum Sepolia 11155111 — swap, liquidity, Aave WBTC, transfer | `https://ethereum-sepolia-rpc.publicnode.com` | if keyed |
| `GRYLOO_ARBITRUM_SEPOLIA_RPC_URL` | Arbitrum Sepolia 421614 — Router testnet destination | `https://sepolia-rollup.arbitrum.io/rpc` | if keyed |
| `GRYLOO_SOLANA_DEVNET_RPC_URL` | Solana Devnet (genesis-verified) | `https://api.devnet.solana.com` | if keyed |
| `GRYLOO_BASE_RPC_URL`, `GRYLOO_ARBITRUM_RPC_URL` | Base 8453 / Arbitrum One 42161 — Router mainnet (read-only, both directions). BUILD-BASE-001: `GRYLOO_BASE_RPC_URL` also serves the chain-bound Base mainnet swap, transfer, liquidity and Aave reads (OP Stack L1-fee oracle included); it must support `eth_simulateV1` for liquidity | `https://mainnet.base.org`, `https://arb1.arbitrum.io/rpc` | if keyed |
| `GRYLOO_SOLANA_RPC_URL` | Solana mainnet-beta (genesis-verified) — Jupiter, (BUILD-SOLANA-MAINNET-001) Orca mainnet liquidity and (BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001) Kamino Lend and Jupiter Lend, whose position discovery also sends exactly two allowlisted `getProgramAccounts` filter shapes (Kamino obligations by owner, Jupiter Lend positions by position mint). An RPC that refuses (or fails) them degrades lending, fail closed: Kamino discovery covers only the vanilla obligation ids 0..3 (notice `KAMINO_LEND_DISCOVERY_VANILLA_IDS_ONLY`) and a Kamino Simulate with the `DEFAULT` position is refused (`KAMINO_LEND_POSITION_DISCOVERY_UNAVAILABLE`); Jupiter Lend vault discovery is reported unavailable and a `DEFAULT` vault Simulate is refused (`JUPITER_LEND_POSITION_DISCOVERY_UNAVAILABLE`) — an explicit position still works and Earn is unaffected. **Live lending (`GRYLOO_KAMINO_LENDING=live` / `GRYLOO_JUPITER_LEND=live`) needs a keyed provider that serves these lookups**; the public endpoint rate-limits (an unanswered cluster check is `<X>_RPC_UNAVAILABLE`, never a wrong cluster). Jupiter Lend's market and position reads price each vault by a read-only `simulateTransaction` of the vault oracle (sigVerify off, no signature), using the connected owner as fee payer, or — when no owner is connected (markets) — the official SDK's public simulation payer `HEyJLdMf…6dSD` (an external account FloFi does not control: if it ever stops existing, that price reads unavailable and the read fails closed, never estimated) | `https://api.mainnet-beta.solana.com` | if keyed |
| `GRYLOO_ROBINHOOD_RPC_URL` | Robinhood Chain 4663 (chain-bound) — catalog swap, transfer, liquidity and the Robinhood Router routes. Must support `eth_simulateV1` for liquidity. The Router routes also use `GRYLOO_BASE_RPC_URL` / `GRYLOO_ARBITRUM_RPC_URL` for their other chain | `https://rpc.mainnet.chain.robinhood.com` | if keyed |
| `GRYLOO_ALCHEMY_API_KEY` | Keyed Base Sepolia provider the Supply → Borrow → Swap composition requires (public endpoints rate-limit its sequential `eth_simulateV1`; sent only as a server-side Bearer header); dev-only Base observation. BUILD-FLOFI-DEFI-INTELLIGENCE-001: also finds the ERC-20 tokens a wallet holds outside FloFi's catalog on Ethereum, Base and Arbitrum One (`server/token-discovery.ts`, `alchemy_getTokenBalances`, at most 60 calls a minute per process; the wallet address is sent, as the History already does), wherever a portfolio is served: Vercel, and the Railway API and worker for wallet conditions. Without it the portfolio says those tokens were not looked for, and the composition fails closed with `LENDING_PUBLIC_CREDENTIAL_NOT_CONFIGURED` | — | **yes** |
| `LIFI_API_KEY`, `ACROSS_API_KEY`, `ACROSS_INTEGRATOR_ID`, `JUPITER_API_KEY` | Provider quotas | — | **yes** (integrator id: no) |
| `RELAY_API_KEY` | Relay's key, sent by the server only. **Required** in Vercel web, `flofi-api` and `flofi-worker`: the quote endpoint FloFi uses (`/quote/v3`) answers none without a key (seen: HTTP 401 `UNAUTHORIZED_QUOTE`), and Relay's routes are then not offered. A bridge already sent is still followed, because the status endpoint asks for no key | no Relay quotes without it | **yes** |
| `FLOFI_DEXSCREENER` | BUILD-FLOFI-MARKET-DATA-CONTINUITY-001. `enabled` adds DEX Screener (public API, no key) as a second source of reference market data on the web server: token research, discovery and search, and a balance's value in the chat's analysis, MCP, Telegram and the Dashboard when CoinGecko does not answer. With `COINGECKO_API_PLAN=demo` it answers research first, which spares the month's calls; with `pro` CoinGecko stays first. It receives contract or mint addresses and search text, never a wallet. Never used by a quote, a simulation, a Review, an automation's check, an automation wallet, or the portfolio snapshot that sizes amounts. Every answer names its source. Anything else: off, nothing is requested | off | no |
| `COINGECKO_API_KEY`, `COINGECKO_API_PLAN` (Demo) | BUILD-FLOFI-MARKET-DATA-CONTINUITY-001. **Licence:** CoinGecko says a Demo key gives no commercial rights, attribution included, so a FloFi that charges a fee needs a paid plan or CoinGecko's written permission. With `demo`, the 10,000 calls of a month are counted once for web, API and worker in PostgreSQL (`mcp_rate_limits`, bucket `market:coingecko-month`): browsing may use 60% of them, paced over the month; prices of balances and automations may use the rest, up to 9,800. A read past its share answers `MARKET_DATA_QUOTA_RESERVED`. Set the same key and plan on every process. Nothing is counted with `pro` | — | **yes** (plan: no) |
| `COINGECKO_API_KEY`, `COINGECKO_API_PLAN` | V2 start screen market cards (market cap, BTC/ETH/SOL, Fear & Greed; information only), read by the web server through `GET /api/market/overview`. CoinGecko is asked at most once per 15 minutes per source through Next's shared Data Cache (two calls per window), and left alone for 15 minutes (or its longer `Retry-After`, at most 1 hour) after a 429/401/403. `COINGECKO_API_PLAN`: `demo` (default, `api.coingecko.com`) or `pro` (`pro-api.coingecko.com`, every paid plan) — it must match the key: CoinGecko refuses a paid key on the Demo host (HTTP 400, error 10010), and only `/simple/price` answers there, so prices show while the market cap stays unavailable. Build 13: the market-cap card also reads `/global/market_cap_chart?days=1` (paid plans; on Demo the card shows BTC dominance instead), and (Build 14) the Fear & Greed card shows CoinGecko's own index from the same `/global` read. Build 14: the V2 token selector's market preview reads `GET /api/market/asset` (one token by chain + contract, or native; `/coins/{platform}/contract/{address}` or `/coins/{id}`, and `/coins/{id}/market_chart?days=1`, on demand, shared for 15 minutes; a refusal pauses every asset read 15 minutes). CG-001: the server-side onchain provider (`server/coingecko-onchain.ts`: Solana trending pools, token market data and token metadata from `/onchain/networks/...`, Demo and paid plans) uses the same key and plan; no route serves it yet. CG-002: the server-side Market Discovery service (`server/market-discovery.ts`) reads trending, new and searched pools on any plan, and CoinGecko's `/onchain/pools/megafilter` only with `COINGECKO_API_PLAN=pro` on an Analyst plan or above (below it, or on Demo, it filters trending and new pools itself and says the coverage is partial). CG-003: the server-side Token Intelligence service (`server/token-intelligence.ts`) researches one token by mint on any plan (market data, info, top pools, a pool's chart and trades); the token's own chart and trades and its top holders need `COINGECKO_API_PLAN=pro` on an Analyst plan or above, and are reported as unavailable (plan required) otherwise. CG-006: Portfolio Intelligence (`server/portfolio-intelligence.ts`, the web chat's analysis of the connected Solana wallet) values the wallet's on-chain balances with `/onchain/simple/networks/solana/token_price/…` (any plan, 30 mints per request) and reads daily charts for longer periods; CoinGecko's wallet PnL (`/onchain/wallets/{address}/pnl`, which receives the wallet address) is asked only with `COINGECKO_API_PLAN=pro` on an Analyst plan or above, and reported as unavailable (plan required) otherwise. CG-008: automation token conditions and watches (Solana tokens by exact mint) read the same `token_price` endpoint from the processes that serve automations; see §5 automations (`COINGECKO_API_KEY` / `COINGECKO_API_PLAN` row). Vercel only for every other reader. CG-009: the web chat's public market reads (a discovery, or research on one mint) are admitted by the existing public request limiter (`server/public-request-limit.ts`, counted in `mcp_rate_limits`) at the cost of the upstream requests they can make, against 96 a minute per client address and one budget for the web deployment (300 a minute with `COINGECKO_API_PLAN=pro`, else 24); a refused read answers `MARKET_REQUEST_LIMITED` and asks CoinGecko nothing, so neither one caller nor many together spend the key's per-minute allowance; MCP market tools keep their per-account hourly budget. Tests only: `FLOFI_COINGECKO_HARNESS=MOCKED_LOOPBACK_ONLY` points the provider at the browser suite's loopback fixture server (`e2e/coingecko-harness.mjs`); it is refused on every hosted deployment (then: not configured) and is never set on Vercel or Railway. Without a usable key, or with any other plan, the cards say the data is unavailable and nothing else changes | — | **yes** (plan: no) |
| `FLOFI_YIELD_PROVIDER`, `FLOFI_DEFILLAMA_API_KEY` | BUILD-FLOFI-DEFI-INTELLIGENCE-001: the optional outside source of yield markets, history and TVL (`server/defillama-yields.ts`; information only, it never decides what FloFi can execute). `off` (or unset): FloFi compares only the rates it reads on chain (Aave V3, Kamino Lend, Jupiter Lend). `defillama-free`: `yields.llama.fi`, no key; the provider has announced its shutdown. `defillama-pro`: `pro-api.llama.fi`, needs the key, sent as the `x-api-key` header to that host alone. Any other value, or `defillama-pro` without a usable key, is off. **Owner decision before enabling:** DefiLlama's terms allow personal, non-commercial use and forbid republication without written consent. Set the same value on Vercel, the Railway API and the Railway worker: a condition on TVL change exists only where a provider with history is on. One list request an hour per process (about 13 MB, ETag revalidated), one per chart an hour, paused 15 minutes to 1 hour after a refusal | `off` | mode: no, key: **yes** |
| `GRYLOO_BITCOIN_ESPLORA_URLS` | Bitcoin Mainnet (BTC-NATIVE-001), the universal router's destination-only Bitcoin network: the read-only Esplora indexers that prove a Bitcoin delivery (tip, transaction, confirmations; FloFi has no Bitcoin key or send path). Optional comma-separated list of 2–4 HTTPS base URLs on **distinct hosts** (no userinfo, query or fragment); every indexer must agree. A malformed value (one URL, a repeated URL or host, `http://`, credentials…) disables **Bitcoin destinations only**: new Bitcoin quotes are refused, and an in-flight Bitcoin delivery cannot be observed (`UNIVERSAL_RPC_BITCOIN_NOT_CONFIGURED`, retried as a temporary failure until the observation budget is exhausted), while every other route keeps working. Set it identically wherever the universal router runs (the Railway API and worker for remote flows, the web for in-process server actions); the worker needs HTTPS egress to the chosen (or default) hosts | `https://mempool.space/api,https://blockstream.info/api` | if keyed |

The Robinhood Chain Testnet endpoint has no override.

**Bitcoin in the Address Book (BTC-NATIVE-001).** No variable is involved. Saving a Bitcoin Mainnet address as a recipient becomes available only
after the owner applies the certified migration 0040 (`bitcoin-recipients-migrate`, exact schema 39), once every consumer runs this build; until
then a Bitcoin save answers `RECIPIENT_ECOSYSTEM_UNAVAILABLE` and EVM/Solana recipients are unaffected. See
[RELEASE-BITCOIN-RECIPIENTS-0040.md](./RELEASE-BITCOIN-RECIPIENTS-0040.md).

**Bitcoin wallet in the Dashboard and Credentials (BUILD-BITCOIN-WALLET-002).** No new variable is involved. The receive address, QR code,
confirmed and pending balance and history of a proven Native SegWit address are read from the same `GRYLOO_BITCOIN_ESPLORA_URLS` indexers by the
web server (display only, never settlement or spending proof). An external wallet is proven with a signed message (UniSat, Xverse or Leather) and stays bound to the
browser session that proved it. Embedded Bitcoin wallets use the existing Privy configuration. A durable account link becomes available only after
the owner applies the certified migration 0041 (`bitcoin-wallet-links-migrate`, exact schema 40); see
[RELEASE-BITCOIN-WALLET-LINKS-0041.md](./RELEASE-BITCOIN-WALLET-LINKS-0041.md).

**Native Bitcoin transfers (BUILD-BITCOIN-WALLET-003, flow `bitcoin-transfer`).** Off unless enabled; no migration is involved (runs, outpoint
reservations and the per-account index use the existing execution log and lease tables). Set every variable identically on the Railway API and
worker (the flow runtime) and on the web for local/embedded runtimes:

| Variable | Meaning | Default | Secret |
| --- | --- | --- | --- |
| `GRYLOO_BITCOIN_TRANSFER` | `live` enables the read-only spendable read, Estimate (Prepare + Validate) and Review. Anything else: `BITCOIN_TRANSFER_NOT_ENABLED`. | off | no |
| `GRYLOO_BITCOIN_TRANSFER_OWNER_EXECUTION` | `MAINNET_OWNER_APPROVED` additionally enables execution (outpoint reservation, the PSBT handoff to UniSat, Xverse or Leather, the verified broadcast) for **every** signed-in user, each from their own proven wallet and signature ("owner" is the wallet owner who signs, as in the other `*_OWNER_EXECUTION` switches). It is operator activation of the capability, tied to no account; the operator's owner-signed acceptance transfer is a separate step that grants nothing. Without it Begin/Submit answer `BITCOIN_TRANSFER_MAINNET_EXECUTION_NOT_ENABLED`. The deployment's execution pause still applies. | off | no |
| `GRYLOO_BITCOIN_ORIGIN_BRIDGE` | BUILD-BITCOIN-CROSSCHAIN-004 activation switch, on the flow runtime (API and worker) and the web. `enabled` turns on bridges FROM native BTC through Relay (`bridge*` methods of the `bitcoin-transfer` flow, `btcx-` runs, the Bridge from Bitcoin panel) to the verified matrix only. Purpose: it adds a provider leg (quote, order, settlement) to native BTC sending, so the operator enables it separately. Owner execution of the deposit still needs `GRYLOO_BITCOIN_TRANSFER=live` and `GRYLOO_BITCOIN_TRANSFER_OWNER_EXECUTION=MAINNET_OWNER_APPROVED` and the UniSat classifier key; Relay quotes need `RELAY_API_KEY`. Anything else: `BITCOIN_ORIGIN_BRIDGE_NOT_ENABLED`. | off | no |
| `GRYLOO_BITCOIN_UNISAT_API_KEY` | UniSat Open API key (sent only as a server-side `Authorization: Bearer` header) for the asset-bearing outpoint classifier. Without it nothing is spendable (`BITCOIN_UTXO_CLASSIFIER_NOT_CONFIGURED`): an unclassified output is never treated as plain BTC. | — | **yes** |
| `GRYLOO_BITCOIN_UNISAT_API_URL` | Override of the UniSat Open API base (HTTPS). | `https://open-api.unisat.io` | no |
| `GRYLOO_BITCOIN_TRANSFER_HARNESS` | `MOCKED_LOOPBACK_ONLY`: the 127.0.0.1:8552 MOCKED harness (tests only; never on a hosted deployment). | — | no |
| `GRYLOO_BITCOIN_TRANSFER_JOURNAL` | Local development only (no flow runtime): the directory of the file execution journal. | — | no |

The Esplora indexers (`GRYLOO_BITCOIN_ESPLORA_URLS`) supply the tip, outpoints, the live fee rate, the broadcast (`POST /tx` to every
configured indexer) and the confirmations. The worker's observer transport refuses the broadcast method unconditionally.

## 4a. Avalanche C-Chain (BUILD-FLOFI-AVALANCHE-001)

Everything is off by default. Use the same values in Vercel web, `flofi-api` and `flofi-worker`. The order, on and off, is in the [build record](../builds/BUILD-FLOFI-AVALANCHE-001.md#turning-it-on-and-off).

| Variable | Where | Effect | Default |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_FLOFI_AVALANCHE=on` | web (build), API, worker | registers the network. Without it no menu, schema or flow names it and the rows below do nothing (an AVAX feed is then ignored). It is inlined at build time, so a change needs a new web build | off |
| `GRYLOO_AVALANCHE_MAINNET=live` | API, worker, embedded web | reads, quotes, Simulate and Review | off |
| `GRYLOO_AVALANCHE_OWNER_EXECUTION=MAINNET_OWNER_APPROVED` | the same | the owner can sign. Owner's decision | off |
| `GRYLOO_AVALANCHE_RPC_URL` | the same | a dedicated HTTPS endpoint of chain 43114 (secret if keyed) | Avalanche's public endpoint |
| `GRYLOO_AVALANCHE_FALLBACK_RPC_URLS` | the same | other endpoints of the same chain | none |
| `FLOFI_AUTOMATION_CHAINLINK_FEEDS` | as in §5f | add `AVAX=0xE70f2D34Fd04046aaEC26a198A35dD8F2dF5cd92`, Chainlink's AVAX/USD on Base. Without it AVAX has no dollar value | no AVAX |

A bridge that arrives there also needs `GRYLOO_UNIVERSAL_ROUTER`, its owner execution and `RELAY_API_KEY`. **To turn it off, close the owner execution, wait until no Avalanche run is open, then close the reads. Keep the first variable on once the network was used**: past bridges cannot be opened without it.

## 5. Copilot

| Variable | Purpose | Secret | Preview | Prod | Default |
| --- | --- | --- | --- | --- | --- |
| `FLOFI_COPILOT` | `off`, `replay` (committed answers, no model — traced into the deployment), `live` | no | `replay` or `live` | as chosen | `off` |
| `OPENAI_API_KEY` | Required for `live`; a dedicated project key with a spend limit | **yes** | with `live` | with `live` | — (`COPILOT_NOT_CONFIGURED`) |
| `ANTHROPIC_API_KEY` | BUILD-ADMIN-AI-PROVIDERS-001: the Anthropic provider's key, independent of `OPENAI_API_KEY`. Needed only for channels whose AI Settings select Anthropic; a live Copilot with only this key works once an operator activates Anthropic settings. Vercel only (the Copilot never runs on Railway) | **yes** | optional | optional | — (Anthropic channels: `COPILOT_PROVIDER_NOT_CONFIGURED`) |
| `OPENAI_COPILOT_MODEL` | Required for `live`; no built-in default, no fallback | no | with `live` | with `live` | — |
| `OPENAI_COPILOT_TEMPERATURE`, `OPENAI_COPILOT_TIMEOUT_MS`, `OPENAI_COPILOT_MAX_OUTPUT_TOKENS`, `OPENAI_COPILOT_REASONING_EFFORT` | Tuning (an invalid value makes the Copilot unavailable) | no | optional | optional | 0 / 20000 / 4096 / unset |
| `FLOFI_COPILOT_TELEMETRY` | `log` / `off`: one metadata line per live request, never content | no | optional | optional | `log` |
| `FLOFI_COPILOT_LIVE_SMOKE` | Owner-only local smoke test of a live model | no | — | — | — |
| `FLOFI_COPILOT_AGENT` | BUILD-FLOFI-AGENTIC-INTELLIGENCE-001 break-glass: `off` (also `disabled`, `false`, `0`) sends live turns back to the previous interpreter. Live mode only; replay never uses the agent | no | optional | optional | agent on with `live` |
| `FLOFI_COPILOT_AGENT_MAX_ROUNDS`, `FLOFI_COPILOT_AGENT_MAX_TOOL_CALLS`, `FLOFI_COPILOT_AGENT_MAX_CALLS_PER_ROUND`, `FLOFI_COPILOT_AGENT_MAX_TOOL_OUTPUT_BYTES`, `FLOFI_COPILOT_AGENT_DEADLINE_MS` | Agent turn budgets (bounds 1-24, 0-64, 1-16, 8192-262144, 10000-240000). A value outside its bounds is ignored. One web call can last the deadline plus 15 s, which fits the `/app` page's `maxDuration` of 300 s at every allowed value. See [CLOUD.md](CLOUD.md) | no | optional | optional | 10 / 24 / 8 / 98304 / 90000 |
| `FLOFI_COPILOT_EVAL` | Owner-only: `1` runs the real-model evaluation (`copilot-agent-eval.live.test.ts`). For each provider it plays 548 messages, or 874 with `FLOFI_EVAL_WORDINGS=ALL`, and 89 open conversations that a second model scores. A message is one or more paid model calls. Never set in a deployment | no | — | — | — |
| `FLOFI_EVAL_MAX_USD` | Owner-only, required by that evaluation: the most the whole run may cost in USD at list prices, the judge included. A split run shares it equally. Without it nothing is asked | no | — | — | none |
| `FLOFI_EVAL_LANGUAGES`, `FLOFI_EVAL_PROVIDERS`, `FLOFI_EVAL_SUITES`, `FLOFI_EVAL_PATHS`, `FLOFI_EVAL_SURFACES`, `FLOFI_EVAL_WORDINGS`, `FLOFI_EVAL_CASES`, `FLOFI_EVAL_SHARD` | Owner-only, read by that evaluation alone: `PT,EN,ES`; `OPENAI,ANTHROPIC`; `semantic,conversation`; `agent,interpreter`; `WEB,TELEGRAM`; `SAMPLE`, `ALL` or `HELD_OUT`; ids; `k/n` for one part of a run. Acceptance needs `FLOFI_EVAL_WORDINGS=ALL` on both providers ([how to read it](../builds/BUILD-FLOFI-AI-ORCHESTRATION-001.md#8-semantic-evaluation)) | no | — | — | `PT,EN` / every provider with a key / both / `agent` / both / `SAMPLE` / all / whole |
| `FLOFI_EVAL_JUDGE`, `FLOFI_EVAL_JUDGE_MODEL`, `FLOFI_EVAL_PRICE_OPENAI`, `FLOFI_EVAL_PRICE_ANTHROPIC`, `FLOFI_EVAL_PRICE_JUDGE`, `FLOFI_EVAL_OUT` | The same evaluation: who scores the open conversations, the price as `<in>,<out>` in USD per million tokens for a model FloFi lists none of, and the folder of the reports | no | — | — | Anthropic when it has a key / the provider's model / none, and such a model is not asked / `docs/evidence/ai-orchestration` |
| `FLOFI_COPILOT_RUNTIME_CONFIG` | BUILD-ADMIN-001 break-glass: `disabled` ignores the administrator's versioned Copilot settings and uses only `OPENAI_COPILOT_*` | no | optional | optional | runtime settings apply where platform state exists |

BUILD-ADMIN-001: where PostgreSQL platform state exists, an administrator's versioned settings (`/admin` → AI Settings) override the
`OPENAI_COPILOT_*` tuning and model per request without a redeploy; mode and key stay environment-only. See [ADMIN.md](ADMIN.md).

BUILD-ADMIN-AI-PROVIDERS-001: those settings name a provider per channel (OpenAI or Anthropic). Each request uses only the selected
provider's key; a missing key makes that channel unavailable (fail closed) and is never answered by the other provider. The
`OPENAI_COPILOT_*` bootstrap stays OpenAI-only. Both keys are server-side Vercel variables (Production, and Preview only if a Preview
should call the provider); neither belongs on the Railway API or worker, and neither may be `NEXT_PUBLIC_*`.

### Buying crypto with money (BUILD-FLOFI-UNIVERSAL-ONRAMP-001)

| Variable | Purpose | Secret | Where | Default / when missing |
| --- | --- | --- | --- | --- |
| `FLOFI_RAMP_PRIVY_MOONPAY` | Add funds with PIX through Privy and MoonPay. A production deployment takes only `production`, any other only `sandbox` (test payments). Migration 0053 and the steps of [RAMP.md](RAMP.md) come first. `disabled` stops it and keeps the privacy notice | no | web and worker | off: nothing is offered |

### Published documentation for the assistant (BUILD-FLOFI-AGENTIC-RAG-001)

| Variable | Purpose | Secret | Where | Default / when missing |
| --- | --- | --- | --- | --- |
| `FLOFI_KNOWLEDGE` | `enabled` turns on FloFi's documents. On the **worker** it reads the registered sources from `raw.githubusercontent.com`, 12 every 15 minutes, and asks `api.github.com` for the day of a changed one, both without a credential. On **Vercel** it offers the web and Telegram agent the tool `search_documents`. Any other value is off | no | worker, then Vercel | off: the agent has the tools it had |

Needs schema 50 (`knowledge-migrate`, [SCHEMA-COMPATIBILITY.md](SCHEMA-COMPATIBILITY.md#published-documentation-0050)) and the updated privilege policy. Without the tables the worker logs
`knowledge.unavailable` and the tool answers `DOCUMENTS_UNAVAILABLE`. Order and checks: [the build record](../builds/BUILD-FLOFI-AGENTIC-RAG-001.md#8-activation).

## 5b. Remote MCP gateway (BUILD-MCP-001 / BUILD-MCP-002, `POST /api/mcp`, OAuth, `/approve`)

Off unless enabled. Uses no model key. OAuth, approvals and wallet links need PostgreSQL platform state (`DATABASE_URL`,
migration `0005` within the current shipped schema), with either remote or embedded flows.
Guide: [MCP.md](MCP.md).

| Variable | Purpose | Secret | Preview | Prod | Default |
| --- | --- | --- | --- | --- | --- |
| `FLOFI_MCP` | `enabled` turns the endpoint on | no | optional | as chosen | off (`404 MCP_NOT_ENABLED`) |
| `FLOFI_MCP_OAUTH` | `enabled`: FloFi's OAuth 2.1 server for consumer clients (Claude custom connectors, ChatGPT developer mode) | no | optional | `enabled` for consumer access | off (`404 MCP_OAUTH_NOT_ENABLED`) |
| `FLOFI_PUBLIC_ORIGIN` | exact public origin (`https://…`); issuer, resource `<origin>/api/mcp`, approval links. Loopback `http://` only locally | no | with OAuth (the branch alias) | with OAuth | invalid → OAuth disabled (`MCP_OAUTH_CONFIGURATION_INVALID`) |
| `FLOFI_MCP_OAUTH_SECRET` | dedicated key material (≥ 32 chars, `openssl rand -hex 32`) for token, consent, handoff, account-cookie and IP digests; refused if equal to `API_AUTH_TOKEN` or `FLOFI_SESSION_SECRET`. Rotating it signs every MCP client out and invalidates open approvals | **yes** | with OAuth (Preview only) | with OAuth | invalid/reused → OAuth disabled |
| `FLOFI_MCP_OAUTH_ACCESS` | `invite` (default) or `open` for new pseudonymous accounts | no | `invite` | `invite` or `open` | `invite` |
| `FLOFI_MCP_OAUTH_INVITES` | SHA-256 hex digests of invite codes, comma-separated (never the codes) | digests only (keep private) | with `invite` | with `invite` | no invite accepted |
| `FLOFI_MCP_CIMD_HOSTS` | hosts whose Client ID Metadata Documents are fetched (HTTPS, public addresses, no redirects, 5 KiB, 5 s) | no | optional | optional | `claude.ai,chatgpt.com` |
| `FLOFI_MCP_OAUTH_DCR`, `FLOFI_MCP_DCR_REDIRECT_HOSTS` | narrow dynamic client registration and its redirect hosts | no | optional | optional | off; `claude.ai,chatgpt.com` |
| `FLOFI_MCP_HANDOFF_TEST_FUNDS` | `enabled`/`disabled`: test-funds strategies may be handed to their owner | no | optional | optional | `enabled` |
| `FLOFI_MCP_HANDOFF_MAINNET_NETWORKS` | mainnet ids allowed for handoffs (`base`, `arbitrum-one`, `solana`); every mainnet a workflow touches must be listed | no | **leave empty** | **leave empty in BUILD-MCP-002** | empty: `MAINNET_HANDOFF_DISABLED_BY_POLICY` |
| `FLOFI_HANDOFF_BITCOIN` | `enabled`/`disabled` (BTC-NATIVE-001): operational switch for handoffs whose step delivers to Bitcoin Mainnet, the destination-only network. It is read by the MCP/Editor handoff policy (`readHandoffPolicy`: MCP agent handoffs and the Editor's workflow-run approvals) and by the channel handoff policy (`readChannelHandoffPolicy`: Telegram, WhatsApp). `disabled` refuses every such handoff (`MAINNET_HANDOFF_DISABLED_BY_POLICY`) and changes nothing else. The public Developer API's fixed mainnet policy always includes Bitcoin. **Any other value disables every handoff that reads these policies** (MCP: `MCP_HANDOFF_POLICY_INVALID`; Editor workflow runs: `EDITOR_RUNS_CONFIGURATION_INVALID`; channels: `FLOFI_CHANNEL_HANDOFF_POLICY` configuration refusal), like every malformed handoff policy value | no | optional | optional | `enabled` |
| `FLOFI_MCP_APP` | `disabled` removes the in-chat MCP App panel (the link remains) | no | optional | optional | `enabled` |
| `FLOFI_MCP_INFRAME_WALLET_HOSTS` | MCP Apps host names on which the panel shows its in-frame environment probe (diagnostics; never executes) | no | for host experiments | empty | empty |
| `FLOFI_MCP_CLIENTS` | JSON list of `{ principal, tokenSha256, wallets? }`: SHA-256 digests of static developer bearer tokens (never the tokens) and the owner wallets each may read runs of. Must never contain the digest of `API_AUTH_TOKEN`. Optional with OAuth | digests only (keep private) | optional | **refused** (`503 MCP_CONFIGURATION_INVALID`) | invalid → `503 MCP_CONFIGURATION_INVALID` |
| `FLOFI_MCP_ALLOWED_ORIGINS` | Browser origins allowed to call it (others: `403`) | no | optional | optional | none |

## 5c. Developer API (BUILD-DEVELOPER-001, `/api/developer/v1`, `/approve`)

Off unless enabled. Uses no model key. Needs PostgreSQL platform state (`DATABASE_URL`, migrations `0006` and `0007` within the
current shipped schema), with either remote or embedded flows. Missing/unusable state answers `503 DEVELOPER_STORE_UNAVAILABLE`.
Projects and sandbox keys come from the operator CLI. Guide:
[DEVELOPER.md](DEVELOPER.md).

| Variable | Purpose | Secret | Preview | Prod | Default |
| --- | --- | --- | --- | --- | --- |
| `FLOFI_DEVELOPER` | `enabled` serves the Developer API and lets `/approve` resolve `flofi_dhs_` approval links | no | optional | as chosen | off (`404 DEVELOPER_API_NOT_ENABLED`) |
| `FLOFI_PUBLIC_ORIGIN` | exact public origin of approval links (shared with MCP, above) | no | required with the API | required with the API | invalid → `503 DEVELOPER_CONFIGURATION_INVALID` |
| `FLOFI_DEVELOPER_SECRET` | dedicated key material (32–512 chars, `openssl rand -hex 32`) for API-key digests, approval-link digests and webhook signing secrets; refused if equal to `API_AUTH_TOKEN`, `FLOFI_SESSION_SECRET`, `FLOFI_MCP_OAUTH_SECRET` or `FLOFI_CHANNEL_SECRET`. Rotating it invalidates every developer key, open developer approval link and webhook secret | **yes** | with the API (Preview only) | with the API | invalid/reused → `503 DEVELOPER_CONFIGURATION_INVALID` |
| `FLOFI_DEVELOPER_DISPATCH_TOKEN_SHA256` | SHA-256 hex of the scheduler bearer for `/api/developer/v1/internal/dispatch` (Vercel Cron: the digest of `CRON_SECRET`) | digest only | optional | optional (needs an owner-added scheduler) | unset: the route does not exist |
| `FLOFI_DEVELOPER_WEBHOOK_LOOPBACK` | `ALLOW_LOCAL_ONLY`: `http://127.0.0.1` webhook endpoints, for local tests | no | **never** | **never** (refused on hosted deployments) | off |

## 5d. Card and payment providers (Mercado Pago, Woovi) — setup in [PAYMENT_PROVIDERS.md](PAYMENT_PROVIDERS.md)

Each provider is off until all of its variables are set, and its environment must match the deployment: Production uses only
production credentials; Preview, development and local servers use only test/sandbox credentials. A mismatch disables the
provider (`*_ENVIRONMENT_MISMATCH`) instead of crossing over.

| Variable | Purpose | Secret | Dev | CI | Preview | Prod | When missing |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `MERCADO_PAGO_ENVIRONMENT` | `test` or `production` (explicit) | no | `test` | — | `test` | `production` | Add card states `CARD_TOKENIZATION_PROVIDER_REQUIRED` |
| `MERCADO_PAGO_PUBLIC_KEY` | Public key for Secure Fields; rendered only into the card origin's `/card-entry` page (BUILD-FLOFI-PRIVY-UX-001: `FLOFI_CARD_ORIGIN`, §5j), never on the product origin | no | test key | — | test key | production key | same |
| `MERCADO_PAGO_ACCESS_TOKEN` | Server-only token for the Customers/Cards API | **yes** | test token | — | test token | production token | same |
| `WOOVI_ENVIRONMENT` | `sandbox` or `production` (explicit) | no | `sandbox` | — | `sandbox` | `production` | Woovi adapter absent: `PAYMENT_PROVIDER_NOT_CONFIGURED` |
| `WOOVI_APP_ID` | Server-only Woovi App ID (`Authorization` header) | **yes** | sandbox App ID | — | sandbox App ID | production App ID | same |
| `GRYLOO_PAYMENT` | `live` enables the stablecoin → Pix flow (quote, Simulate, Review) | no | `live` to try it | — | `live` to try it | `live` | `PAYMENT_NOT_ENABLED` |
| `GRYLOO_PAYMENT_OWNER_EXECUTION` | `MAINNET_OWNER_APPROVED` additionally allows the owner-signed USDC transfer on Base; honored **only** with `WOOVI_ENVIRONMENT=production` | no | — | — | — | owner decision | `PAYMENT_EXECUTION_NOT_ENABLED` |
| `GRYLOO_PAYMENT_JOURNAL` | Absolute directory of the local payment runs (local runtime only; hosted deployments use the cloud runtime) | no | a disposable dir | — | — | — | `PAYMENT_STORAGE_NOT_CONFIGURED` |

Base reads for verifying the owner's USDC transfer use the Router's `GRYLOO_BASE_RPC_URL` (optional HTTPS override of the public
endpoint). Woovi webhooks go to `POST /api/payments/woovi/webhook`.

Saved-card bindings are MAC'd with a key derived from `FLOFI_SESSION_SECRET` (or `API_AUTH_TOKEN`); rotating it makes saved
cards un-removable at the provider from FloFi (FloFi then removes only its own copy).

## 5e. Conversational channels (BUILD-CHANNELS-001, `/api/channels/*`, `/approve`)

Off unless a provider is enabled. Every channel is an entry point with **zero financial authority**: it composes a proposal and
hands it to the owner on `/approve`; the owner's wallet proof, FloFi's fresh simulation, the Strategy Manifest Review and the owner's
own signature remain the only path to execution. Needs PR #71's shared PostgreSQL platform state host (schema migrated through
`0009_channel_conversations`; a Preview build applies it with `FLOFI_MIGRATE_ON_BUILD=preview`). Embedded and remote-flow deployments
reuse that host; `DATABASE_URL` hosts channel/approval state independently of `API_BASE_URL`. Without ready durable state, every channel route
answers `503 CHANNEL_STORE_UNAVAILABLE` / `CHANNEL_SCHEMA_NOT_INSTALLED`. Any invalid value disables what it configures (fail
closed). All server-only, never `NEXT_PUBLIC_*`. Guides: [TELEGRAM.md](TELEGRAM.md), [WHATSAPP.md](WHATSAPP.md), owner test:
[CHANNELS-OWNER-E2E.md](CHANNELS-OWNER-E2E.md), [universal signing and host/wallet acceptance](UNIVERSAL-SIGNING-OWNER-E2E.md).

**Channel Core** (shared by every provider)

| Variable | Purpose | Secret | Preview | Prod | Default |
| --- | --- | --- | --- | --- | --- |
| `FLOFI_CHANNEL_SECRET` | Channel Core key material (32–512 chars, `openssl rand -hex 32`): HKDF keys for sealing, keyed digests and the `flofi_chs_` approval links. Refused if equal to `API_AUTH_TOKEN`, `FLOFI_SESSION_SECRET`, `FLOFI_MCP_OAUTH_SECRET` or any provider secret | **yes** | required with a channel | required with a channel | invalid → `503` |
| `FLOFI_PUBLIC_ORIGIN` | (shared with §5b/§5c) the exact `https://` origin of the `/approve` links and of the webhooks; loopback `http://` only when not hosted | no | required | required | invalid → `503` |
| `FLOFI_CHANNEL_SUPPORT_CONTACT` | human escalation path shown at first contact and in HELP (e-mail or `https://` URL) | no | required | required | invalid → `503` |
| `FLOFI_CHANNEL_PRIVACY_URL` | privacy policy shown at first contact and in HELP (`https://`) | no | required | required | invalid → `503` |
| `FLOFI_CHANNEL_COPILOT` | `enabled`/`disabled`: natural language through the existing Copilot boundary (also needs `FLOFI_COPILOT`); `disabled` = exact commands only, no model call | no | optional | optional | `enabled` |
| `FLOFI_CHANNEL_SIMULATION` | `enabled`/`disabled`: the read-only simulation preview in the reply (FloFi always simulates again on `/approve`) | no | optional | optional | `enabled` |
| `FLOFI_CHANNEL_LANGUAGE` | `EN`/`PT` default reply language | no | optional | optional | `EN` |
| `FLOFI_CHANNEL_HANDOFF_TEST_FUNDS` | `enabled`/`disabled`: test-funds proposals may be handed to their owner | no | optional | optional | `enabled` |
| `FLOFI_CHANNEL_HANDOFF_MAINNET_NETWORKS` | mainnet ids a channel proposal may be handed over on | no | **leave empty** | **leave empty** | empty: mainnet refused by policy |
| `FLOFI_CHANNEL_DISPATCH_TOKEN_SHA256` | SHA-256 hex of the scheduler bearer for `/api/channels/dispatch` and `/api/channels/health` (Vercel Cron: the digest of `CRON_SECRET`; `channels-admin.ts dispatch-token` creates both) | digest only | recommended | **required** for retries and status without an open page | unset: both endpoints `404` |
| `GRYLOO_UNIVERSAL_ROUTER` | (shared with §3) cross-network route discovery in channels (`find_routes`, `get_quote`) follows the web's own gate (BUILD-FLOFI-E2E-RELIABILITY-001): `live` → available; unset/`off` → `UNIVERSAL_ROUTER_NOT_ENABLED`; `harness` → closed. Channel Core runs on the **web** deployment, so with a remote API (`API_BASE_URL`) it must also be set **here** — the API's value is not visible to it. Other channel tools are unaffected. | no | as the API | `live` where the router is live | unset (off) |

**Telegram** (the live provider; a plain bot, no Mini App)

| Variable | Purpose | Secret | Preview | Prod | Default |
| --- | --- | --- | --- | --- | --- |
| `FLOFI_TELEGRAM` | `enabled` serves `/api/channels/telegram` | no | as chosen | as chosen | off (`404 TELEGRAM_NOT_ENABLED`) |
| `TELEGRAM_BOT_TOKEN` | the bot token from @BotFather (`<bot id>:<secret>`); also used by the operator CLI from your shell | **yes** | with Telegram | with Telegram | invalid → `503` |
| `TELEGRAM_WEBHOOK_SECRET` | the `secret_token` registered with setWebhook (32–256 of `A-Z a-z 0-9 _ -`, `openssl rand -hex 32`); Telegram echoes it in `X-Telegram-Bot-Api-Secret-Token` | **yes** | with Telegram | with Telegram | invalid → `503` |
| `FLOFI_TELEGRAM_ALLOWED_USERS` | SHA-256 hex digests (comma-separated, ≤ 256) of allowed Telegram user ids; others get no reply and a content-free record | digests only | with Telegram | with Telegram | empty: deny all |
| `FLOFI_TELEGRAM_API_BASE` | loopback Bot API double for tests (`http://127.0.0.1:<port>`) | no | **never** | **never** (refused when hosted) | `https://api.telegram.org` |

**WhatsApp** (implemented in full; live activation blocked by owner decision D1 until written clearance is recorded in code)

| Variable | Purpose | Secret | Preview | Prod | Default |
| --- | --- | --- | --- | --- | --- |
| `FLOFI_WHATSAPP` | `enabled` serves `/api/channels/whatsapp` | no | **unset** | **unset** | off (`404 WHATSAPP_NOT_ENABLED`) |
| `FLOFI_WHATSAPP_PROVIDER` | `fixture` (render, record, send nothing; never on a hosted deployment) or `live` (the Cloud API; only with recorded clearance) | no | — | — | `fixture` |
| `FLOFI_WHATSAPP_POLICY_CLEARANCE` | live only: must equal the clearance reference recorded in `src/channels/whatsapp/config.ts` by a reviewed change (none today: `WHATSAPP_LIVE_PROVIDER_NOT_CLEARED`) | no | — | — | unset |
| `FLOFI_WHATSAPP_ALLOWED_SENDERS` | SHA-256 hex digests (comma-separated, ≤ 256) of allowed senders' BSUID or phone digits; others get no reply and a content-free record | digests only | — | — | empty: deny all |
| `WHATSAPP_APP_SECRET`, `WHATSAPP_APP_SECRET_PREVIOUS` | the Meta app secret(s) verifying `X-Hub-Signature-256` over the raw body (rotation: current + previous) | **yes** | — | — | invalid → `503` |
| `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | the subscription verification token (≥ 32 chars, distinct from the app secret) | **yes** | — | — | invalid → `503` |
| `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID` | the only number and account whose deliveries are read; others are dropped | no | — | — | invalid → `503` |
| `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_GRAPH_API_VERSION` | the Cloud API transport (system-user token; `vNN.0`); required for `live` | **yes** (token) | — | — | unset |
| `WHATSAPP_NOTIFICATION_TEMPLATE` | `<name>:<language>` of an approved Utility template with one body variable, for status notifications after the 24-hour window | no | — | — | unset: nothing is sent outside the window |

## 5f. Automations (BUILD-AUTOMATION-001, `/app/automations`, `/v1/automations/*`, `/v1/approvals/*`, `/api/automations/*`, `/approve`)

Off unless enabled. **Automated evaluation and owner-confirmed execution** (`CONFIRM_EACH_TIME`): FloFi evaluates schedules and price
conditions and asks the owner; the scheduler, the price source and every notification have zero financial authority, and execution
still needs `/approve` → wallet proof → fresh simulation → Strategy Manifest Review → the owner's own signature. Needs PostgreSQL migrated
through `0010_automations` (`AUTOMATION_SCHEMA_NOT_INSTALLED` otherwise). Any invalid value disables automations on that process only
(fail closed). All server-only, never `NEXT_PUBLIC_*`. Guide: [AUTOMATIONS.md](AUTOMATIONS.md).

**Where the variables go.** In **standard production** (Vercel BFF → Railway API → Neon + Railway worker) the **API** holds the
automation configuration and serves the workspace and automation approval links; the **worker** evaluates (its 60 s sweep is the
scheduler); **Vercel needs nothing new** (its `API_BASE_URL` / `API_AUTH_TOKEN` carry the calls; PR #71's platform-state
`DATABASE_URL` on Vercel is not used by automations). On an **embedded** web runtime (e.g. a
Preview) the web deployment holds the API's column and, without a worker, the optional dispatch.

| Variable | Purpose | Secret | Railway API (prod) | Railway worker (prod) | Embedded web (Preview) | Default |
| --- | --- | --- | --- | --- | --- | --- |
| `FLOFI_AUTOMATIONS` | `enabled` loads the automation routes (API), handlers and sweep (worker), or the workspace and dispatch (embedded web) | no | **set** | **set** | as chosen | off |
| `FLOFI_AUTOMATION_SECRET` | 32–512 chars (`openssl rand -hex 32`): HKDF keys of the approval-link scheme and the Telegram link codes. Refused if equal to `API_AUTH_TOKEN`, `FLOFI_SESSION_SECRET`, `FLOFI_MCP_OAUTH_SECRET`, `FLOFI_DEVELOPER_SECRET` or `FLOFI_CHANNEL_SECRET` | **yes** | **set** | **never** | with automations | invalid → disabled |
| `FLOFI_PUBLIC_ORIGIN` | (shared) the web origin of `/approve` and of notification links | no | the Vercel origin | the Vercel origin | required | invalid → disabled |
| `FLOFI_AUTOMATION_DISPATCH_TOKEN_SHA256` | SHA-256 hex of the bearer of the optional `/api/automations/dispatch` and `/health` (Vercel Cron: the digest of `CRON_SECRET`) | digest only | — | — | only for the optional dispatch | unset: both `404` |
| `FLOFI_AUTOMATION_HANDOFF_TEST_FUNDS` | `enabled`/`disabled`: test-funds proposals may be handed to their owner | no | optional | — | optional | `enabled` |
| `FLOFI_AUTOMATION_HANDOFF_MAINNET_NETWORKS` | mainnet ids an automation may hand to its owner; the extra id `bitcoin` (BUILD-AUTOMATION-BITCOIN-SOLANA-001) admits native BTC purchase and sale proposals through Relay, still subject to `FLOFI_HANDOFF_BITCOIN`, the stablecoin network being listed too, and the Relay / Bitcoin-origin deployment switches | no | **leave empty** | — | **leave empty** | empty: mainnet refused by policy |
| `FLOFI_AUTOMATION_PRICE_SOURCE` | `off`, `chainlink` (read-only Base mainnet feeds) or `fixture` (tests only; refused when hosted). With `chainlink`, ETH, BTC or SOL without a configured feed is read from CoinGecko where its key is set (set the key on the worker too: it is the process that reads the price) | no | same as worker (observable assets only; the API reads a price once, when a token rule is created) | as chosen | as chosen | `off`: price rules never trigger |
| `FLOFI_AUTOMATION_CHAINLINK_FEEDS` | `ETH=0x…,BTC=0x…,SOL=0x…`: Chainlink USD proxy addresses on **Base mainnet**, copied from data.chain.link; each is verified on-chain (chain 8453, `description()` = `<ASSET> / USD`, decimals) before use | no | with `chainlink` | with `chainlink` | with `chainlink` | — |
| `FLOFI_AUTOMATION_CHAINLINK_RPC_URL` | Base mainnet JSON-RPC (`https://`, no userinfo); only `eth_chainId` and `eth_call` are ever sent | if keyed | with `chainlink` | recommended (keyed) | optional | `GRYLOO_BASE_RPC_URL`, else `https://mainnet.base.org` |
| `FLOFI_AUTOMATION_PRICE_MAX_AGE_SECONDS` | an observation older than this (by the feed's own `updatedAt`) is stale and ignored | no | same as worker | optional | optional | `3600` |
| `COINGECKO_API_KEY`, `COINGECKO_API_PLAN` | CG-008: CoinGecko onchain reference prices of tokens by exact address or mint (Solana, Base, Ethereum, Arbitrum One, Robinhood Chain) for token conditions and watches (`automations/market-source.ts`, through the CG-001 provider: one batched `token_price` request per evaluation, shared for 60 s, paused after a 429/401/403). Values are the same as the web's (never `NEXT_PUBLIC_*`, never logged). Without a usable key a token rule is refused at creation (`PRICE_ASSET_NOT_OBSERVABLE`) and a stored one observes nothing (`PRICE_SOURCE_OFF`); ETH, BTC and SOL rules use it only for a coin without a Chainlink feed | **yes** (plan: no) | **set** to accept token rules (the API never queries a price) | **set** to evaluate them | with token rules | unset: no token rules |
| `FLOFI_AUTOMATION_PRICE_FIXTURE` | fixture source: absolute path under `/tmp/` or the process's own absolute `TMPDIR` (never `/`) | no | **never** | **never** | **never** | — |
| `FLOFI_AUTOMATION_TEST_CLOCK` | `enabled`: the bearer dispatch accepts `x-flofi-automation-now` (browser tests) | no | — | — | **never** (refused when hosted) | off |
| Channels Telegram variables (§5e) | Telegram notifications through Channel Core in the processes that serve automations | as §5e | — (not set in standard production: Telegram stays unavailable for automations, although PR #71 runs Channel Core on Vercel) | only to deliver notifications for an embedded web runtime | as §5e | no Telegram |

The worker never needs `FLOFI_AUTOMATION_SECRET`, the dispatch digest or the handoff policy variables: it mints no approval, links no
chat and serves no route. CG-008: a token rule that prepares a Jupiter swap on Solana mainnet is handed to its owner only where
`FLOFI_AUTOMATION_HANDOFF_MAINNET_NETWORKS` lists `solana` on the API (an owner decision; left empty, such a rule is refused at creation and
notify-only token rules still work). Startup logs: `automation.api_enabled` (routes registered **and** configuration valid) /
`automation.api_unavailable` (routes registered, configuration invalid: `error_code`, `reason` = the variable; every automation call answers
the closed code) / `automation.api_disabled` (load failure) on the API, `automation.worker_enabled` / `automation.worker_disabled` (worker);
a disabled or failed load leaves every other route and the reconciliation running.

**Telegram automation notifications (BUILD-FLOFI-RELIABILITY-FIX-001, P04-B).** In the standard topology the Railway worker is the only
automation processor: no scheduler calls `/api/automations/dispatch`, and the per-minute cron on
`/api/channels/dispatch` (`vercel.json`, needs `CRON_SECRET`) sweeps conversations, never automations. The worker delivers `automation.notify` items
only when its own environment carries the Telegram channel configuration of §5e (`FLOFI_TELEGRAM=enabled`, `TELEGRAM_BOT_TOKEN`,
`TELEGRAM_WEBHOOK_SECRET`, `FLOFI_CHANNEL_SECRET`, the support contact, privacy URL and handoff policy, the same values and tenant as the web
deployment); without it the items stay unclaimed and no notification reaches Telegram. Such a worker now logs
`automation.telegram_notifications_undeliverable` (`error_code`, `reason` = the missing or invalid variable) at startup, and
`automation.worker_enabled` reports `telegram: true` once it can deliver. A send Telegram did not take yet is retried by the worker's own
work item every minute until the outbox message ends; nothing is sent twice.

## 5g. Delegated execution (BUILD-AUTOMATION-002, Passkeys, Credentials → Automatic execution, `/v1/delegation/*`, `/api/delegation/dispatch`)

**Automation wallets ([ADR-0012](../adr/ADR-0012-automation-wallets.md)) are the only mechanism that executes.** Their variables
(`FLOFI_AUTOMATION_WALLETS`, `FLOFI_AUTOMATION_WALLET_CHAINS`, `FLOFI_AUTOMATION_WALLET_SIGNER_ID` and the worker's **secret** `FLOFI_AUTOMATION_WALLET_KEY`), who
sets each and the checks before turning them on are in [AUTOMATION-WALLETS.md](AUTOMATION-WALLETS.md). They are off by default. Swaps (`FLOFI_AUTOMATION_WALLET_SWAPS`) and Solana (`FLOFI_AUTOMATION_WALLET_SOLANA`,
`FLOFI_DELEGATION_RPC_SOLANA`) are turned on apart, also off by default, and a wrong value there stops only that part. Automation wallets do need `FLOFI_DELEGATION`, `FLOFI_PASSKEY_ORIGIN`, the RPCs and, in the
worker, `FLOFI_DELEGATED_EXECUTION`: where that guide and the table below differ, the guide is right. The rest of this section is
the retired session signers.

Off by default and fully opt-in on top of §5f. **Standard production sets none of these**, and if it did, nothing would execute:
no production custody provider (KMS/HSM) exists, so a hosted deployment refuses every session-signer provider and reports
`DELEGATED_SIGNER_UNAVAILABLE`. "Automatic within limits" is then shown as unavailable. `CONFIRM_EACH_TIME` is unchanged. Any malformed
value disables the feature (`DELEGATION_CONFIGURATION_INVALID`); nothing falls back to another mode, transport or signer.

| Variable | Purpose | Secret | Railway API (prod) | Railway worker (prod) | Embedded web / local rehearsal | Default |
| --- | --- | --- | --- | --- | --- | --- |
| `FLOFI_DELEGATION` | `enabled` serves the owner operations: passkeys, execution Credentials, delegated automations and their one authorization. These authorize nothing without an executor | no | leave unset | leave unset | as chosen | off |
| `FLOFI_PASSKEY_ORIGIN` | origin passkeys are registered for and assert; its host is the WebAuthn RP id (must be a domain, not an IP; `https://` when hosted) | no | — | — | with delegation | `FLOFI_PUBLIC_ORIGIN` |
| `FLOFI_DELEGATION_RPC_<chainId>` | per-EVM-chain read/submit JSON-RPC in production mode (`https://`, no userinfo), e.g. `FLOFI_DELEGATION_RPC_84532` | if keyed | — | — | with delegation | unset: that chain is unavailable |
| `FLOFI_DELEGATED_SIGNER` | the session-signer provider: `none`, `local-disposable` or `memory`. The last two are refused on hosted deployments (not production custody) | no | **never** | **never** | rehearsal only | `none` |
| `FLOFI_DELEGATED_SIGNER_DIR` | `local-disposable` only: an absolute directory under `/tmp/` (keys in mode-0600 files, outside Git) | no | **never** | **never** | rehearsal only | — |
| `FLOFI_DELEGATED_EXECUTION` | `enabled` runs the delegated executor in this process (requires a signer provider) | no | **never** | **never** (blocked: no custody) | rehearsal only | off |
| `FLOFI_DELEGATION_DISPATCH_TOKEN_SHA256` | SHA-256 hex of the bearer of the optional `/api/delegation/dispatch` (embedded executor without a worker) | digest only | — | — | optional | unset: `404` |
| `FLOFI_DELEGATION_HARNESS` / `_URL` | `MOCKED_LOOPBACK_ONLY` and a `http://127.0.0.1:<port>` URL: every chain is the loopback chain double (tests and rehearsals; refused when hosted) | no | **never** | **never** | tests only | off |

The executor is a separate durable work kind (`delegation.execute`). It never shares the AUTOMATION-001 dispatch or the existing
flows' worker, which keep `WORKER_SUBMISSION_FORBIDDEN`. Startup logs: `delegation.api_enabled` / `delegation.api_disabled` and
`delegation.worker_enabled` / `delegation.worker_disabled`.

## 5h. Admin console (BUILD-ADMIN-001, `/admin`, `/admin/api/*`) — guide: [ADMIN.md](ADMIN.md)

| Variable | Purpose | Secret | Preview | Prod | Default |
| --- | --- | --- | --- | --- | --- |
| `FLOFI_ADMIN` | `enabled` serves the private console (needs `DATABASE_URL` platform state) | no | optional | as chosen | off (`/admin` answers 404) |
| `FLOFI_ADMIN_SESSION_SECRET` | dedicated key for admin session references and CSRF tokens (32–512 characters); refused when equal to any other FloFi secret | **yes** | with `FLOFI_ADMIN` | with `FLOFI_ADMIN` | — (console off: `ADMIN_SESSION_SECRET_INVALID`) |
| `FLOFI_SUPPORT_TEXT_RETENTION_DAYS` | BUILD-FLOFI-RECONCILIATION-PRIVACY-UX-001: scheduled expiry (days, 30–3650) of new Support reasons/notes. **Proposal, not legal advice**; deleting nothing by itself — removal needs an approved `retention-activate` | no | optional (default 365) | — | 365 |
| `FLOFI_SUPPORT_LOOKUP_RETENTION_DAYS` | days after a quarter ends before its lookup-fingerprint key may be destroyed (30–3650); used by the CLI dry run until an activation records the approved period | no | — | — | 365 |

Administrators are granted only by the operator CLI (`apps/reference-dapp/backend/admin-cli.ts`, needs `DATABASE_ADMIN_OPERATIONS_URL` in the operator's
shell). No Railway variable is needed.

## 5i. Copilot learning (BUILD-CHAT-LEARNING-001/002, Privacy & memory, `/admin/ai-learning`) — guide: [LEARNING.md](LEARNING.md)

| Variable | Purpose | Secret | Preview | Prod | Default |
| --- | --- | --- | --- | --- | --- |
| `FLOFI_LEARNING` | `session` (BUILD-CHAT-LEARNING-002): in-conversation adaptation only — nothing stored, no database or secret used. `enabled`: adaptation plus the stored tiers — individual memory, the reviewed global glossary and content-free feedback, for the web chat and Channel Core; needs `DATABASE_URL` platform state | no | optional | as chosen | off (the Copilot exactly as before) |
| `FLOFI_LEARNING_SECRET` | dedicated key for the pseudonymous learning identities (≥ 32 characters, `openssl rand -hex 32`); refused when equal to `API_AUTH_TOKEN`, `FLOFI_SESSION_SECRET`, `FLOFI_CHANNEL_SECRET`, `FLOFI_MCP_OAUTH_SECRET` or `FLOFI_ADMIN_SESSION_SECRET`. Rotating it detaches every stored memory | **yes** | with `FLOFI_LEARNING` | with `FLOFI_LEARNING` | — (learning off) |
| `FLOFI_LEARNING_GLOBAL` | break-glass: `disabled` stops serving the global glossary without a database change (private memory unaffected) | no | optional | optional | `enabled` |
| `FLOFI_LEARNING_AUTOMATIC` | BUILD-CHAT-LEARNING-002: persistent automatic learning per verified identity, and its legal basis — `off`: nothing observed is stored; `consent`: only identities that turned it on in Privacy & memory (or sent `memory on` on a channel); `legitimate_interest`: every verified identity that did not object. **Set it only after the owner/counsel decision** in [LEARNING-PRIVACY.md](../security/LEARNING-PRIVACY.md) §6; needs `FLOFI_LEARNING=enabled` and schema 0014. An invalid value turns all learning off | no | optional | only after the legal decision | `off` |

Vercel only (the web chat, Channel Core and the console run there); nothing on Railway. Any misconfiguration turns learning off — never on.

## 5j. FloFi accounts and wallets — Privy (BUILD-FLOFI-PRIVY-UX-001, `/login`, `/onboarding/wallets`, Credentials → My wallets)

Privy is FloFi's authentication and embedded-wallet provider (Google, email code and Web3 wallet sign-in; one-click EVM/Solana wallets;
private-key import; signing). Accounts also need `DATABASE_URL` (migrations 0018 and 0019). Without the two Privy variables, `/login` says
sign-in is not configured and nothing is simulated.

Privy matches the return address of a Google or Apple sign-in whole, its query included. FloFi always returns to `<origin>/login` (`src/accounts/oauth-return.ts`),
so each origin that serves sign-in needs exactly that address in the Privy dashboard's allowed OAuth redirect URLs; production has `https://flofi.xyz/login`. Any other
is refused before Google opens, with "Redirect URL is not allowed" (`PRIVY_RETURN_ADDRESS_REFUSED`).

| Variable | Purpose | Secret | Preview | Prod | Default |
| --- | --- | --- | --- | --- | --- |
| `NEXT_PUBLIC_PRIVY_APP_ID` | the Privy app id (public: FloFi's server hands it to the browser at runtime). Use a separate Privy app for previews | no | for account previews | **yes** | — (no sign-in) |
| `PRIVY_APP_SECRET` | the Privy app secret: FloFi's server reads users from Privy's API with it (Basic auth). Never sent to a browser, logged or stored | **yes** | with the app id | **yes** | — (no sign-in) |
| `PRIVY_VERIFICATION_KEY` | optional: the app's access-token verification key (Privy dashboard, PEM; `\n` escapes accepted). Without it the official SDK fetches the app's JWKS from `api.privy.io` | no | optional | recommended | JWKS |
| `FLOFI_PRIVY_APPLE_LOGIN` | `enabled` shows Apple sign-in, only after Apple is configured in Privy with FloFi's own Apple Services ID (so existing Apple accounts keep their subject) | no | optional | after Apple setup | off |
| `FLOFI_PRIVY_BOT_PROTECTION` | `turnstile` or `hcaptcha` when Privy's bot protection is on in its dashboard: only then may that loader script run, and only on `/login` (src/accounts/account-csp.ts); never on the import screen or product pages. Unset: no third-party script runs on any page hosting the Privy signer, and a bot check enabled at Privy alone is blocked (sign-in fails visibly) | no | if enabled at Privy | if enabled at Privy | none |
| `FLOFI_CARD_ORIGIN` | the card origin (`https://cards.flofi.xyz` in production; a preview may name its own https host): the only place Mercado Pago's Secure Fields SDK runs, so third-party payment code never runs where the Privy signer lives (src/server/card-origin.ts). Served by this same deployment (add the domain to the Vercel project); it serves only `/card-entry`, and only the product origin (`FLOFI_PUBLIC_ORIGIN`, exactly the URL people open: a per-deployment preview URL is a different origin) may frame it. Exact origin, no path or trailing slash. Unset or invalid: Add card is unavailable | no | for card previews | **yes** for cards | — (no Add card) |

Privy dashboard (owner), production app: allowed origin `https://flofi.xyz` only — never a preview origin, since preview code must not obtain
tokens that production accepts; previews use their own Privy app (its allowed origins are the preview origins). Login methods Google, email
and external wallets (Apple only when configured); embedded wallets for Ethereum and Solana with **no automatic creation** (FloFi creates on
click), no session signers / delegated actions on a person's FloFi Wallet (the one exception is an automation wallet, with the authorization key and
policies of [AUTOMATION-WALLETS.md](AUTOMATION-WALLETS.md)); recommended: require MFA (or re-authentication) for wallet export in Privy, because FloFi
does not add its own step before Privy's export screen; Google client configured in Privy (the same Google account keeps the same `sub`, so
existing Google accounts are found). The CSP already allows `auth.privy.io`, `*.rpc.privy.systems` and Privy's bot-check frames (src/accounts/privy-hosts.ts).

Legacy FloFi Wallet (Turnkey, export of wallets created before Privy only): `FLOFI_TURNKEY_ORGANIZATION_ID`, `FLOFI_TURNKEY_API_PUBLIC_KEY`,
`FLOFI_TURNKEY_API_PRIVATE_KEY` (**secret**), `FLOFI_WALLET_ORIGIN` and FloFi Wallet's own `FLOFI_WALLET_GOOGLE_CLIENT_ID` /
`_SECRET` / `FLOFI_WALLET_APPLE_CLIENT_ID`, unchanged from BUILD-FLOFI-AUTH-WALLETS-001. Keep them only while
[RELEASE-PRIVY-0019.md](RELEASE-PRIVY-0019.md) §Legacy finds Turnkey wallets in production (owner-verified 2026-11-01: 0 wallets, 0 organizations,
so production needs none of them). The product's own `FLOFI_GOOGLE_CLIENT_*` / `FLOFI_APPLE_CLIENT_ID` are no longer used for sign-in by
this build (Privy replaced them), but a rollback to a version-18 build signs in with them: keep them configured until the rollback window
closes.

## 5k. Execution performance (BUILD-FLOFI-EXECUTION-PERFORMANCE-001)

All optional; none is required in Production or Preview. `GRYLOO_RPC_READ_PROFILE` unset keeps the previous one-at-a-time pacing;
unset `GRYLOO_DEPLOYMENT_FACT_CACHE` turns the deployment-fact cache on (`off` opts out). Journey telemetry is **off** unless the
deployment owner opts in with both `NEXT_PUBLIC_FLOFI_JOURNEY_TELEMETRY=on` and `FLOFI_JOURNEY_TELEMETRY=on` (issue #149).

| Variable | Where | Default | Effect |
| --- | --- | --- | --- |
| `GRYLOO_RPC_READ_PROFILE` | web + API | unset (paced: one read at a time, 250 ms apart) | `dedicated`: operator-configured RPC endpoints (`GRYLOO_<NETWORK>_RPC_URL`, router fallback URLs, the keyed Alchemy URL) run up to 6 reads at once, 25 ms apart. Never applies to a public default endpoint. Set it only when those endpoints are keyed providers with capacity for parallel reads. |
| `GRYLOO_DEPLOYMENT_FACT_CACHE` | web + API | on for live mainnets (10-minute lifetime, per server instance) | `off`: re-verify every immutable deployment fact (pinned contract code, router/quoter immutables, pool immutables) on every Uniswap catalog quote. A fact is cached only after the same-block check; an EIP-7702 delegation is never cached. It also turns off what the Portfolio, token discovery and the position scan remember of an endpoint (its chain for one minute, immutable contract code for ten). Economic state (balances, allowances, liquidity, prices, nonces, fees) is always read fresh either way. |
| `FLOFI_JOURNEY_TELEMETRY` | web | off | Only `on` logs. Unset or any other value (`off`, `true`, a typo): `/api/flofi/journey` answers 204 and reads and logs nothing, so a missing or misconfigured switch never collects. See below. |
| `NEXT_PUBLIC_FLOFI_JOURNEY_TELEMETRY` | web (build) | off | Only `on` lets browsers send journey timings; inlined at build time (redeploy to change). Anything else: no request is made **by new bundles** — tabs still running an earlier bundle keep sending until they reload; `FLOFI_JOURNEY_TELEMETRY` is what stops FloFi's logging. |

With both switches on, `/api/flofi/journey` logs one content-free line per finished journey (`journey.timing`, labelled `CLIENT_REPORTED`) to the existing structured
log stream: no table, no address, amount, hash, signature, chat text, account or session identifier. It accepts only same-origin posts from a
signed-in FloFi session. That session cookie is checked cryptographically only (MAC, host, expiry): to keep a database read off every beacon it
skips the account store's revocation check, so a session revoked by sign-out-everywhere or account deletion can keep sending rate-bounded,
content-free timings until its cookie expires; the account is used only as an in-memory rate key and is never logged, so erasure is unaffected.
Bounds per server instance: 60 events per account per 10 minutes, 600 per minute overall, 4 KiB per body, each journey id logged once. The
line's retention is the log platform's. Purpose, proposed legal basis (LGPD art. 7 IX / GDPR art. 6(1)(f), pending owner and legal
review), retention, deletion, access and the prerequisites before opting in: [docs/privacy/JOURNEY-TELEMETRY.md](../privacy/JOURNEY-TELEMETRY.md). `node scripts/journey-latency-report.mjs --environment
<label>` turns these lines into p50/p95 (at least 20 samples per group) and refuses lines written by another deployment. Server-measured
lines (`quote.discovery_window` and the operation spans `flow.call`, `flow.preview`, `quote.endpoint`, `mcp.tool`) carry `deployment_environment` since
BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002 and are filtered by the same label; lines written before it have no label and are
left out unless `--accept-unlabelled-server-lines` is passed, in which case the report says so (report format v3).

Since BUILD-FLOFI-PERFORMANCE-CORE-001 every span line also states what the operation waited for, when it waited for anything: `db_queries`, `db_ms`, `db_slowest_ms`,
`rpc_requests`, `rpc_ms`, `rpc_failed`, `rpc_wait_ms` (the public RPC's own pacing), `provider_requests`, `provider_ms` and `provider_failed`. They are counts and
milliseconds only: no statement, address, endpoint, amount or account. The report reads them for the API routes (`http.request`), the worker (`work.process`, `work.sweep`)
(one operation inside another is a line of each, so `serverOperations` counts lines, and a wait inside both counts in both)
and four page reads (`conversation.recents`, `conversation.read`, `portfolio.snapshot`, `copilot.turn`). There is no switch and nothing is stored: they are fields of log
lines the service already wrote, plus one line for each of those four reads.

Release order for this build: deploy the API (Railway) before the web (Vercel). A newer web against an older API still
works (chat route discovery falls back to the old call shape), but only the newer API applies the conversational
discovery window. No migration, schema certificate or credential change is required.

## 5k-bis. Catalog reliability: quotes, simulation admission and where each workflow gate is read (P0 catalog reliability)

| Variable | Where | Default | Effect |
| --- | --- | --- | --- |
| `GRYLOO_<NETWORK>_RPC_URL` (`ARBITRUM`, `BASE`, `ETHEREUM`, `ROBINHOOD`, `SOLANA`) | **Railway `flofi-api` and `flofi-worker`** as well as Vercel web | the network's public endpoint | In production the web tier forwards quotes, simulation previews and single-flow execution reads to the API (`API_BASE_URL`), so for those the endpoint that matters is the **API's**; a value set only on Vercel does not change them. Exception: `/approve`'s user-funded group execution runs on the web tier and reads Vercel's `FLOFI_USER_FUNDED_RPC_<chainId>` and, for Solana groups, `GRYLOO_SOLANA_RPC_URL`. |
| `GRYLOO_RPC_READ_PROFILE` | Railway `flofi-api` and `flofi-worker` (and web) | unset (one read at a time, 250 ms apart) | `dedicated` lets the configured **EVM** endpoints above (`ARBITRUM`, `BASE`, `ETHEREUM`, `ROBINHOOD`) take parallel reads (§5k); the Solana client does not read this profile. Set it only after confirming those endpoints are keyed providers with capacity; a public endpoint never gets it. |
| `FLOFI_SIMULATION_CONCURRENCY` | Vercel web | `4` | Read-only simulation previews in flight per web instance, shared by MCP, Developer API and channels (1–16; anything else keeps the default). |
| `FLOFI_SIMULATION_WAIT_MS` | Vercel web | `5000` | How long a preview waits for a free slot before `SIMULATION_BUSY` (0–15000; at most 8 waiting). The per-account MCP budget is consulted when a slot is free at once, or before the request queues (so a spent budget never occupies a waiting seat; a queued request that then times out has spent one unit). |

Quote and preview deadlines are coordinated in code, not configured: the browser waits 45 s, the build-estimate route may run 45 s, the BFF waits
30 s for the API, and the API stops the preview 1.5 s earlier (`x-flofi-deadline-ms`) with `CLOUD_PREVIEW_TIMEOUT`. A browser that cancels (a newer
edit) cancels the API preview behind it, identical concurrent previews share one computation, and reads queued for an abandoned preview are dropped.

**Multi-step workflow gates are read by each service from its own environment.** The token-authenticated `/api/flofi/readiness?detail=1`
reports this web tier's own view under `workflows` (`runs`, `userFunded`, `editorRuns`, `simulation`). The public route returns health and
the deployment commit. Detail and `?probe=networks` require `Authorization: Bearer $FLOFI_READINESS_TOKEN`.

| Variable | Where | Default |
| --- | --- | --- |
| `FLOFI_READINESS_TOKEN` | Vercel web, **sensitive**, Production (and Preview if checked there). Use a random value of at least 32 characters. Keep it in the operator's shell for `scripts/cloud-preview-smoke.mjs`. | Unset. Detail and probe return 401. |

| Variable | Vercel web (Editor, Chat, MCP, `/approve`, Developer API) | Railway `flofi-api` | Railway `flofi-worker` |
| --- | --- | --- | --- |
| `FLOFI_WORKFLOW_RUNS=enabled` | **required**: without it every multi-step workflow is refused (`WORKFLOW_RUNS_NOT_ENABLED`; Editor `EDITOR_RUNS_NOT_ENABLED`) | not read | required (the runner) |
| `FLOFI_USER_FUNDED_EXECUTION=enabled` (+ `FLOFI_USER_FUNDED_CHAINS`, `FLOFI_USER_FUNDED_RPC_<chainId>`) | required for user-funded groups; ineffective while `FLOFI_WORKFLOW_RUNS` is off (readiness: `INEFFECTIVE_WORKFLOW_RUNS_DISABLED`) | not read | same values as web |
| `FLOFI_EDITOR_WORKFLOW_RUNS` | optional (`disabled` turns the Editor's runs off); also needs `DATABASE_URL` and `FLOFI_PUBLIC_ORIGIN` | not read | not read |
| `TENANT_ID` | identical on all three services | identical | identical |

Scope these to the **Production** environment on Vercel: Preview deployments share the production database (see SCHEMA-COMPATIBILITY.md).

The worker's startup log says `workflow_run.worker_enabled` once the runner is loaded, with `kinds: workflow-run.advance`, `user_funded`
(`enabled`, or the closed code that leaves USER_FUNDED runs waiting) and `delegation` (whether delegated runs are mirrored). Its sweep logs
`workflow_run.swept` (`expired`, `rearmed`) when it changed something and `workflow_run.sweep_failed` with the cause fields below. A load failure logs
`workflow_run.worker_disabled` with `error_code: WORKFLOW_RUN_WORKER_LOAD_FAILED` and the cause as closed fields only: `cause_code` (a closed
code or Node's `ERR_*` code), `node_error`, `sql_state`, `system_error`, `error_type` and `module` (the repository file it points at). The
exception text is never logged.
The other opt-in subsystems (`automation.*`, `delegation.*`, `flight.email.*`, API and worker) log the same fields on a load failure. Every
module the backend loads must also load on plain Node with type stripping only, so no constructor parameter properties, `enum` or `namespace`:
`backend/plain-node-closure.test.ts` checks the whole import graph. A violation in a module the runner imports disabled multi-step workflow runs
on the production worker from 2026-11-13 to the hotfix (`src/gas-sponsorship/paymaster-service.ts`, `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`).

## 5l. Dashboard wallet portfolio (BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001, Dashboard → Wallet portfolio)

A read-only snapshot of the connected wallet's balances: no signer, no submission, nothing persisted. Which networks it reads follows the
deployment's existing flow gates (§3: on a hosted deployment the web asks the API for each network's swap-flow mode; Solana follows Jupiter or
Solana transfer), so it adds no gate of its own. The reads themselves run **in the Vercel web process** (a server action), with that
process's environment: set the dedicated RPC endpoints and the price source on the **Vercel web project** (Production, and Preview if wanted),
not only on the API. Nothing here is set by this build; production configuration is the owner's change.

| Variable | Where | Purpose | Secret | Default without it |
| --- | --- | --- | --- | --- |
| `GRYLOO_ETHEREUM_RPC_URL`, `GRYLOO_BASE_RPC_URL`, `GRYLOO_ARBITRUM_RPC_URL`, `GRYLOO_ROBINHOOD_RPC_URL` | Vercel web | Dedicated (keyed) production EVM endpoints, one per chain (§4). The portfolio sends only `eth_chainId`, `eth_blockNumber`, `eth_getCode`, `eth_call` (one Multicall3 `aggregate3` per ≤ 120 listed tokens) and `eth_getBalance`, and verifies the chain id first | yes if keyed (mark Sensitive) | the chain's public endpoint (rate-limited) |
| `GRYLOO_SOLANA_RPC_URL` | Vercel web | Dedicated Solana mainnet-beta endpoint (genesis-verified). The portfolio sends `getGenesisHash`, `getMultipleAccounts` (owner; listed Token-2022 mints with the Clock sysvar) and `getTokenAccountsByOwner` (SPL Token and Token-2022) | yes if keyed | `https://api.mainnet-beta.solana.com` (rate-limited) |
| `GRYLOO_RPC_READ_PROFILE` | Vercel web | `dedicated` lets the dedicated endpoints above take parallel reads (§5k) | no | paced one read at a time |
| `FLOFI_AUTOMATION_PRICE_SOURCE` | Vercel web | `chainlink`: USD values from the existing verified Chainlink source (§5f). Without it the portfolio shows balances and no USD value or total | no | `off` |
| `FLOFI_AUTOMATION_CHAINLINK_FEEDS` | Vercel web | Base mainnet USD proxy addresses from data.chain.link. The portfolio values `ETH` (ETH, WETH), `SOL` (SOL, WSOL) and, since this build, `USDC` and `USDT` — e.g. `ETH=0x…,SOL=0x…,USDC=0x…,USDT=0x…`. Each feed is verified on-chain before use (chain 8453, `description()` = `<ASSET> / USD`, decimals); a stablecoin is never assumed to be $1. USDC/USDT feeds value only the issuer-canonical contracts (Circle USDC on Ethereum, Base, Arbitrum One and Solana; Tether USDt on Ethereum and Solana); automations never use them as trigger assets | no | — (asset unpriced) |
| `FLOFI_AUTOMATION_CHAINLINK_RPC_URL` | Vercel web | Keyed Base mainnet endpoint for the feeds (`eth_chainId`, `eth_call` only) | yes if keyed | `GRYLOO_BASE_RPC_URL`, else `https://mainnet.base.org` |
| `FLOFI_AUTOMATION_PRICE_MAX_AGE_SECONDS` | Vercel web | One maximum age for every feed (also automations'). A feed whose heartbeat is longer than this — check each feed's heartbeat on data.chain.link; stablecoin feeds typically update less often than ETH/USD — is stale between updates and its asset then shows no value | no | `3600` |

Assets outside these feeds (other tokens, Robinhood Stock Tokens, every Token-2022 mint) are listed without a USD value. Solana Token-2022
balances are shown by each mint's own Scaled UI Amount or Interest-Bearing rules at the cluster time; a mint FloFi cannot interpret is
listed as unavailable. No migration and no new secret.

## 5m. Flight FloFi campaign (BUILD-FLOFI-FLIGHT-001, `/board`, `/api/board/*`) — release: [RELEASE-FLIGHT-0020.md](RELEASE-FLIGHT-0020.md)

No required variable of its own (two optional calendar variables, below). `/board` needs `DATABASE_URL` with migration 0020 applied (a build shipping 0020 refuses a database still at 19
for every database-backed feature, not only `/board`: see the release order), the Privy variables of §5j (sign-in for "Board now") and
`FLOFI_SESSION_SECRET` (it also keys the list form's rate-limit digest of the client's IPv4 address or IPv6 /64, from the platform's
`x-real-ip`/`x-forwarded-for`; without it, or without an address, a request counts only toward the deployment-wide limit). Simulation
evidence is recorded only on the web deployment, by the flow runtime's observer that the /app server actions register
(`src/app/cloud-flow.ts`); the Railway API and worker never record any (they hold no account session). Runtime logs show
`flight.observer.registered` once per instance and `flight.evidence` (a fixed outcome code and the flow) for each boarding-phase
simulation. The list form allows 30 requests per client per hour (mobile carriers share IPv4 addresses) and 3000 per ten minutes for
the deployment; a rotating-IPv6 flood can still reach the deployment-wide limit, for which Vercel's firewall rate limiting is the
platform-level answer. Operators run `backend/flight-admin.ts`.

**Campaign calendar (BUILD-FLOFI-UX-005).** Two optional, server-only variables move the campaign without a code change:
`FLOFI_FLIGHT_LIST_CLOSES_AT` (the beta list closes: Final call → Gate closed) and `FLOFI_FLIGHT_BOARDING_OPENS_AT` (boarding opens:
Gate closed → Boarding; also the default opening of entries with no boarding group, and the boarding day the /board copy and its page
description show). Each is an ISO 8601 instant **with an offset**, e.g. `2026-11-11T23:59:00-03:00` and `2026-11-12T09:00:00-03:00`.
Unset, the approved calendar applies: list closes **2026-11-11 23:59 BRT**, boarding opens **2026-11-12 09:00 BRT** (UTC-3). They are read
on every request (never `NEXT_PUBLIC_`, never inlined by the build), so a change needs no new build: it applies to the next deployment or
restart that picks up the environment (on Vercel, a redeploy of the same commit). Fail-closed: a set value without an offset, that does not
parse or names an impossible date (31 Nov, 30 Feb, 24:00), or a list closing after boarding opens, refuses the calendar: `/board` and its
API answer "unavailable" (no list join, access answer, simulation evidence or pass) until it is fixed, and `flight.calendar_refused` is
logged once per instance with the variable names only. A mistyped postponement therefore never opens boarding on the earlier default.
Set them on the web deployment (Vercel); the Railway API and worker never decide a phase. Existing list entries, groups and passes are
unchanged by a calendar move (no migration). Two rules when moving it: keep the approved shape (the list closes the evening before boarding
opens: the Gate closed copy says "Boarding starts tomorrow"), and never move `FLOFI_FLIGHT_LIST_CLOSES_AT` later once the list has closed
(addresses that joined in between are on the next flight's list and are not promoted). After a move, run `flight-admin.ts stats` and
re-run `create-batch` for any boarding group planned against the old dates (a group opening before boarding boards when boarding opens).

## 5n. Flight FloFi launch: email, access links, public cards (BUILD-FLOFI-FLIGHT-LAUNCH-001) — release: [RELEASE-FLIGHT-LAUNCH-0024.md](RELEASE-FLIGHT-LAUNCH-0024.md), runbook: [FLIGHT-EMAIL-RESEND.md](FLIGHT-EMAIL-RESEND.md)

Every variable below is **server-only** (never `NEXT_PUBLIC_`); values are never printed or logged.

| Variable | Where | Required | Meaning |
| --- | --- | --- | --- |
| `FLOFI_FLIGHT_ACCESS_SECRET` | Vercel Production **and** Railway worker (the same value) | Yes, for access links, codes and unsubscribe | ≥ 32 random characters. Derives each Email 3 link and code and signs unsubscribe links (HMAC); the database keeps only digests. Without it the access and unsubscribe routes answer `FLIGHT_UNAVAILABLE` and the worker sends nothing (fail closed). Rotating it voids every unused link and code (a new one is one request away). |
| `FLOFI_FLIGHT_EMAIL` | Railway worker | `enabled` to send | Loads campaign email delivery on `main.ts worker` (its own 15-second cycle). Unset: no email is sent; nothing else changes. |
| `RESEND_API_KEY` | Railway worker only (and an operator shell for `email-send-due`) | Yes, to send | The Resend key (`re_…`). A full-access key lets the worker verify the domain through the API; a sending-only key needs `FLOFI_RESEND_DOMAIN_ATTESTED`. Never on Vercel (the web never sends). |
| `FLOFI_RESEND_DOMAIN_ATTESTED` | Railway worker | Only with a sending-only key | `flofi.xyz`: the operator attests the domain shows **Verified** in the Resend dashboard. Without it (and without a full-access key) the worker logs `flight.email.domain_not_ready` and sends nothing. |
| `FLOFI_EMAIL_FROM` | Railway worker | No | Default `FloFi <hello@flofi.xyz>` (must be an `@flofi.xyz` address). |
| `FLOFI_EMAIL_REPLY_TO` | Railway worker | No | Default `flofi.xyz@gmail.com`. |
| `FLOFI_PUBLIC_ORIGIN` | Railway worker | No | Default `https://flofi.xyz`: where links and images in emails point. |
| `FLOFI_EMAIL_DAILY_LIMIT` / `FLOFI_EMAIL_MONTHLY_LIMIT` | Railway worker (and operator shell) | No | Default 100 / 3000 (Resend free plan). Confirm the account's real limits in the Resend dashboard before launch. |
| `FLOFI_EMAIL_EXTERNAL_DAILY_RESERVE` / `…_MONTHLY_RESERVE` | Railway worker | No | Room kept for emails sent outside FloFi from the same Resend account (tests, other tools). Default 0. |
| `FLOFI_EMAIL_PER_SECOND` | Railway worker | No | Default 2: pacing under Resend's per-second request limit (a 429 is retried later). |
| `FLOFI_FLIGHT_CREATORS_OPEN_AT` | Vercel Production and Railway worker | No | Default `2026-11-11T14:00:00-03:00`: the creators' four-hour test flight (TEST card) and the Email 6 test-flight time. |
| `FLOFI_FLIGHT_EVE_EMAIL_AT` | Railway worker (and Vercel, for one calendar) | No | Default `2026-11-11T20:00:00-03:00`: when Email 2 is enqueued for the beta list. Must be before boarding. |

The calendar variables of §5m (`FLOFI_FLIGHT_LIST_CLOSES_AT`, `FLOFI_FLIGHT_BOARDING_OPENS_AT`) must also be set on the **Railway worker**
whenever they are set on Vercel: the worker schedules Email 2 and Email 3 and writes the dates into emails from its own environment. A refused
calendar disables email delivery (`FLIGHT_CALENDAR_INVALID`), like the page.

What does **not** change: `/app`, sign-in, wallets, simulation, review and execution are not gated by the campaign; no campaign variable is read
by any financial flow. Stopping campaign email without touching the product: `flight-admin.ts email-pause` (immediate, no deploy), or unset
`FLOFI_FLIGHT_EMAIL` on the worker.

## 5o. Token-paid network fees (BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003, [ADR-0010](../adr/ADR-0010-token-paid-network-fees.md)) — runbook: [GAS-ABSTRACTION.md](GAS-ABSTRACTION.md)

Each mechanism is off unless its switch is `enabled`; a malformed value disables only that mechanism (native gas, exactly as before). None makes
FloFi a payer. FloFi-paid sponsorship (ADR-0009, `FLOFI_GAS_SPONSORSHIP`, `FLOFI_PAYMASTER_*`, `FLOFI_SPONSOR_*`) is documented in
[GAS-SPONSORSHIP.md](GAS-SPONSORSHIP.md) and stays off.

| Variable | Purpose | Secret | Where | Dev | CI | Preview | Prod | Default / when missing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `FLOFI_FIRST_BATCH` | `off`: a FloFi Wallet address that was never upgraded sends its first Batch Payment only through Circle or a bundler, as before MASTER-003. Unset (default): it may upgrade itself and pay in one transaction of its own, in ETH, without a bundler ([USER-FUNDED-EXECUTION.md](USER-FUNDED-EXECUTION.md)) | no | Vercel + worker | — | — | optional | optional | on: a kill switch, never a requirement |
| `FLOFI_CIRCLE_USDC_GAS` | `enabled`: workflow runs may pay an EVM group's network fee in USDC through Circle's paymaster when the owner's ETH cannot (needs `FLOFI_BUNDLER_RPC_<chainId>` and the Chainlink price source `FLOFI_AUTOMATION_*` with an `ETH=` feed) | no | Vercel + worker | — | tests set it | optional | optional | off: `CIRCLE_GAS_NOT_ENABLED` |
| `FLOFI_CIRCLE_USDC_GAS_CHAINS` | subset of `eip155:1,eip155:8453,eip155:42161` | no | Vercel + worker | — | — | optional | optional | all three |
| `FLOFI_KORA_TOKEN_GAS` | `enabled`: Solana fees paid in USDC/USDT to Pimlico's hosted Kora fee payer when the owner's SOL cannot | no | API + worker + Vercel | — | tests set it | optional | optional | off: `KORA_NOT_ENABLED` |
| `FLOFI_PIMLICO_KORA_RPC_URL` | `https://solana.pimlico.io/v1/mainnet/rpc?apikey=…` (any other host or a devnet path disables Kora) | **yes** | same | — | loopback only | optional | optional | Kora off |
| `FLOFI_KORA_SIGNER`, `FLOFI_KORA_PAYMENT_ADDRESS` | pinned `getPayerSigner` answer (fee payer, payment wallet) | no | same | — | test keys | optional | optional | Kora off |
| `FLOFI_KORA_FEE_TOKENS` | `USDC`, `USDT` or both | no | same | — | — | optional | optional | both |
| `FLOFI_ZEROX_GASLESS` | `enabled`: Robinhood Chain swaps through the 0x Gasless API when the owner's ETH cannot pay the network fee | no | API + worker (+ Vercel server actions) | — | tests set it | optional | optional | off: `ZEROX_GASLESS_NOT_ENABLED` |
| `FLOFI_ZEROX_API_KEY` | 0x dashboard key with Gasless enabled (header `0x-api-key`, server-side only) | **yes** | same | — | test value | optional | optional | `ZEROX_API_KEY_NOT_CONFIGURED` |
| `FLOFI_ZEROX_API_URL` | override of `https://api.0x.org`; only that host or the loopback harness | no | same | — | loopback only | — | — | `https://api.0x.org` |

## 5p. FinOps automatic synchronization (BUILD-FLOFI-FINOPS-AUTOMATED-SYNC-002, Admin → FinOps → Financial integrations)

Read only by the **Railway worker** (and, for Sync Now/Sync All, the Admin API only writes a schedule row). Every credential is a
dedicated, least-privilege, server-side billing credential: never a deployment or runtime credential, never `NEXT_PUBLIC_*`, never
logged, and never sent anywhere except the provider's fixed HTTPS endpoint. Requires schema 30 (`finops-sync-migrate`,
[SCHEMA-COMPATIBILITY.md §22](SCHEMA-COMPATIBILITY.md#22-certificate-0030_finops_sync)); before activation the worker loop stays idle and
Admin reports "awaiting database activation". The worker logs `finops.worker_enabled` (provider ids, cadence), `finops.worker_ineligible`
(tenant mismatch) or `finops.worker_disabled` (load failure, closed code). Unset credentials leave that provider "Not configured"; Resend has
no authoritative usage API and stays "Manual records only". The worker reads one provider at a time. CircleCI exports can contain up to 32
parts, retrieved four at a time with up to 8 MB per part and 100 MB of decoded response data per export. Parsed rows and deduplication also use memory.

| Variable | Purpose / minimum permission | Secret | Where | Prod | Default / when missing |
| --- | --- | --- | --- | --- | --- |
| `FLOFI_FINOPS_SYNC` | `enabled` starts the single-item billing loop on the worker (own 1-connection pool, outside the execution queue) | no | worker | after schema 30 | off |
| `FLOFI_FINOPS_BILLING_TENANT` | Must equal the worker's tenant (`default`); any other value disables collection. Never active on a Vercel Preview | no | worker, API | `default` | off |
| `FLOFI_FINOPS_SYNC_HOURS` | Cadence, whole hours 6–168 | no | worker | optional | 24 |
| `FLOFI_FINOPS_NEON_API_KEY` | Neon **organization** API key for `org-odd-block-82235574` (Consumption Metrics v2; Launch/Scale/Agent/Enterprise plans) | **yes** | worker | optional | Neon not configured |
| `FLOFI_FINOPS_RAILWAY_API_TOKEN` | Railway account/workspace token able to read `usage` of project `e0ea4b67…` (GraphQL `Authorization: Bearer`) | **yes** | worker | optional | Railway not configured |
| `FLOFI_FINOPS_VERCEL_BILLING_TOKEN` | Vercel token of a Billing (or Viewer-with-billing) member of team `team_absG3F…` (`GET /v1/billing/charges`, FOCUS v1.3) | **yes** | worker | optional | Vercel not configured |
| `FLOFI_FINOPS_OPENAI_ADMIN_KEY`, `FLOFI_FINOPS_OPENAI_PROJECT_ID` | OpenAI **Admin** key (organization Costs + Usage read) and the FloFi `proj_…` id; existing PR #215 variables (Vercel reads them only for the legacy manual OpenAI sync shown before schema 30) | **yes** / no | worker (Vercel before schema 30) | optional | OpenAI not configured |
| `FLOFI_FINOPS_ANTHROPIC_ADMIN_KEY`, `FLOFI_FINOPS_ANTHROPIC_WORKSPACE_ID` | Anthropic **Admin** key (or `read:analytics` key) for the Usage and Cost Analytics API; the FloFi `wrkspc_…` workspace. API products only | **yes** / no | worker | optional | Anthropic not configured |
| `FLOFI_FINOPS_CIRCLECI_BILLING_TOKEN` | CircleCI personal token of an organization admin (Usage Export API; 10 exports per hour per org) | **yes** | worker | optional | CircleCI not configured |
| `FLOFI_FINOPS_ALCHEMY_USAGE_KEY`, `FLOFI_FINOPS_ALCHEMY_APP_IDS`, `FLOFI_FINOPS_ALCHEMY_LOOKBACK_DAYS` | Alchemy Admin API access key with `ADMIN_USAGE_READ`, up to 10 attributable FloFi app IDs, eligible plan lookback `7` or `90` days. The one-day Free setting has no verified per-app export access and reports unavailable. | **yes** / no / no | worker | optional | Alchemy not configured / 7 |

Settlement reads (P0, same build): Universal bridge native deliveries through a contract (RelayRouter) need a read path that serves
`trace_transaction` or `debug_traceTransaction` (callTracer). The public Base/Arbitrum endpoints refuse both, so at least one of the
existing `GRYLOO_ALCHEMY_API_KEY` or `GRYLOO_<NETWORK>_FALLBACK_RPC_URLS` paths must support tracing on each destination network; without
one such deliveries stay pending (fail-closed) instead of being reconciled. No new variable is introduced for this.

## 5q. Platform fee accounting and collection (BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001, integrated by BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001) — release: [RELEASE-REVENUE-ORIGINS-0037.md](RELEASE-REVENUE-ORIGINS-0037.md), activation: [BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001.md](../builds/BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001.md#7-production-activation)

The fee rate (80 bps, 0.80%) and its policy identity (`flofi-platform-fee/v3-80bps-integrated`, effective 2026-11-30T00:00:00Z) are code, not
configuration (`apps/reference-dapp/src/platform-fee/policy.ts`). The fee is collected only INSIDE the execution the owner signs (one more exact
debit of the operation's own asset to the treasury, in the same atomic transaction or batch); there is no separate payment. Read by the flow
coordinators (Simulate and again before any wallet request), the API's worker sweep, the operator command `platform-fee-accrue` and the Admin fee
panel. Set the same values on Railway (api, worker) and Vercel (production): the planner reads the process's own environment.

| Variable | Default | Meaning |
|---|---|---|
| `FLOFI_PLATFORM_FEE_ACCOUNTING_FROM` | unset (off) | ISO 8601 UTC instant (`2026-12-01T00:00:00Z`). Executions created at or after it (and never before the policy's effective instant) are accounted in `platform_fee_ledger` (migration 0037). Nothing created before it is ever accounted. |
| `FLOFI_PLATFORM_FEE_COLLECTION` | `off` | The kill switch. `on`, with every other condition met, makes new Reviews carry the fee leg. `off` (or anything else): no new Review carries it, and a Review that carried it is refused before the wallet is asked (a fresh Simulate then carries none). Never touches reconciliation of anything already submitted. |
| `FLOFI_PLATFORM_FEE_TREASURY_EVM` | unset | Checksummed EVM treasury (an EOA if native ETH fees are collected), the only possible EVM fee recipient. Never inferred, never from a client, a model or a workflow. |
| `FLOFI_PLATFORM_FEE_TREASURY_SOLANA` | unset | Base58 Solana treasury wallet (on-curve). It and its associated token accounts for each collected SPL token (USDC, USDT) must already exist: the owner never pays FloFi's account rent, and a missing account means that Review is not charged. |
| `FLOFI_PLATFORM_FEE_POLICY_APPROVAL` | unset | Reference of the owner-approved financial accounting policy; required for collection. |

The Admin fee panel names the first missing condition (`PLATFORM_FEE_ACCOUNTING_NOT_ACTIVATED`, `PLATFORM_FEE_ACCOUNTING_NOT_STARTED`,
`PLATFORM_FEE_COLLECTION_DISABLED`, `PLATFORM_FEE_TREASURY_NOT_CONFIGURED`, `PLATFORM_FEE_TREASURY_INVALID`, `PLATFORM_FEE_POLICY_NOT_APPROVED`).
An impossible date (2026-11-31) is refused, never rolled forward. Rollback: `FLOFI_PLATFORM_FEE_COLLECTION=off` only. It stops new collection at
once and keeps accounting running, so every fee already signed into a transaction (an execution still reconciling, a wallet batch still open
until its on-chain deadline) is still recorded from its reconciled proof. Once collection has run, never unset or move
`FLOFI_PLATFORM_FEE_ACCOUNTING_FROM` later: executions it no longer covers would never be accrued, even if their fee reached the treasury.
Existing ledger rows always stay.

## 6. Platform-provided (read, never set by hand)

`VERCEL` (`1`: hosted), `VERCEL_ENV` (`production`/`preview`/`development`), `VERCEL_GIT_COMMIT_REF` (Preview tenant derivation),
`VERCEL_GIT_COMMIT_SHA` (reported by readiness), `VERCEL_DEPLOYMENT_ID` (lease holder label), `VERCEL_REGION` (readiness),
`RAILWAY_PROJECT_ID` / `RAILWAY_ENVIRONMENT_ID` (hosted detection), `NODE_ENV`.

## 7. Local, CI and rehearsal only — never set on a hosted deployment

These select local journals, loopback MOCKED harnesses or local forks. On a hosted deployment they are refused: journals and
`/tmp` state are never used, harness gates leave the flow `off`, and fork/demo actions report themselves unavailable.

`FLOFI_PRIVY_E2E=MOCKED_LOOPBACK_ONLY` with `PRIVY_API_URL` (a loopback http origin: the browser suite's Privy stand-in, e2e/privy-emulator.ts;
refused on a hosted deployment, where it disables Privy), `GRYLOO_*_HARNESS=MOCKED_LOOPBACK_ONLY` (supply, lending, Jupiter, Solana Devnet, Robinhood, Robinhood mainnet — `GRYLOO_ROBINHOOD_MAINNET_HARNESS`, its registry read from 127.0.0.1:8561 — Base mainnet — `GRYLOO_BASE_MAINNET_HARNESS`, its token list and RPC on 127.0.0.1:8562; Kamino Lend and Jupiter Lend — `GRYLOO_KAMINO_LENDING_HARNESS`, `GRYLOO_JUPITER_LEND_HARNESS`, their MOCKED chains and the Lend API loopback on 127.0.0.1:8552; it always wins over `live` — Uniswap liquidity, Router, Router testnet, card
provider — `GRYLOO_CARD_HARNESS` points Add card at the loopback Mercado Pago stand-in on 127.0.0.1:8555),
`GRYLOO_*_JOURNAL` (supply, public testnet, Robinhood, Base — `GRYLOO_BASE_JOURNAL`, with one subdirectory per capability — Jupiter, Solana Devnet, Kamino Lend — `GRYLOO_KAMINO_LENDING_JOURNAL` — Jupiter Lend — `GRYLOO_JUPITER_LEND_JOURNAL` — Uniswap liquidity, Router, Router testnet, liquidity,
Mode A, bridge), `GRYLOO_PUBLIC_TESTNET_READ`, `GRYLOO_BASE_OBSERVATION=live`, `GRYLOO_MODE_A`/`_PROFILE`, `GRYLOO_MODE_B`/`_PROFILE`/
`_EXECUTOR_KEY_FILE`/`_SMOKE_PROFILE`, `GRYLOO_COMPOSITION_MODE`/`_PROFILE`/`_EXECUTOR_KEY_FILE`/`_ALLOW_MOCKED_UI`/`_SMOKE_PROFILE`,
`GRYLOO_LIQUIDITY`/`_PROFILE`, `GRYLOO_COW`/`GRYLOO_COW_RUNTIME`, `GRYLOO_BRIDGE`, `FLOFI_DEVELOPER_WEBHOOK_LOOPBACK`, `FLOFI_TELEGRAM_API_BASE` (loopback Bot API double), `GRYLOO_CHANNEL_E2E`, and the
browser-suite selectors `GRYLOO_*_E2E`,
`GRYLOO_CLOUD_RUNTIME_E2E`, `FLOFI_E2E_*`, `TEST_DATABASE_URL`, `BUILD002_BROWSER_CACHE`, `GRYLOO_ANVIL_BIN`,
`FLOFI_FLIGHT_CLOCK_HARNESS=MOCKED_LOOPBACK_ONLY` and `FLOFI_FLIGHT_E2E` (BUILD-FLOFI-FLIGHT-001: the /board browser suite's campaign clock, set per
browser by the `flofi_flight_clock` cookie; ignored on a hosted deployment, where the campaign always reads the real time).
`GRYLOO_BASE_OBSERVATION=replay` is the one safe value on a deployment (it serves committed recordings).
