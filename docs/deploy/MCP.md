# FloFi Remote MCP Gateway — operator and integrator guide (BUILD-MCP-001, BUILD-MCP-002)

BUILD-CHANNEL-SIGNING-001 updates approval transport: model-visible results now carry an account-authenticated, nonsecret
`/approve#apr_…` reference; private capability URLs are delivered to the panel only in tool-result `_meta['flofi/approval']`.
The public fallback requires the browser that completed FloFi OAuth. See [universal signing](UNIVERSAL-SIGNING.md) and the
[host/wallet capability matrix and four owner E2E procedures](UNIVERSAL-SIGNING-OWNER-E2E.md). In-frame signing remains disabled.

FloFi's official production website is **https://flofi.xyz** and its MCP endpoint is **https://flofi.xyz/api/mcp**. Assistants must
use genuine successful tool results for navigation and approvals; unavailable/failed tools must produce no invented CTA.
Server instructions cannot enforce arbitrary links a third-party host generates without tools. The
[link-integrity incident assessment and fresh-account acceptance procedure](../builds/BUILD-MCP-LINK-INTEGRITY-P0.md) records
the evidence limits, security checks, host-side mitigations and owner-controlled release/rollback steps.

The gateway is `POST /api/mcp` on the FloFi web deployment (Next.js route, Vercel function). It speaks the Model Context
Protocol over Streamable HTTP through the official TypeScript SDK v2 (`@modelcontextprotocol/server` 2.3.0): the 2026-07-28
revision and, statelessly, the 2025-era revisions current clients use (2025-11-25, 2025-06-18, 2025-03-26). Each request gets
a fresh server instance; nothing is kept in memory between requests. Design and evidence: [MCP-001 plan](../builds/BUILD-MCP-001-PLAN.md)
and [report](../builds/BUILD-MCP-001-REPORT.md); [MCP-002 plan](../builds/BUILD-MCP-002-PLAN.md) and [report](../builds/BUILD-MCP-002-REPORT.md).

> The connected model is an untrusted interpreter. No tool signs, submits, approves a Review, or accepts calldata, keys or seed
> phrases; a contract address is accepted only as an exact market token identity or a catalog-confirmed `contract@decimals` asset. OAuth authentication is not wallet ownership, an MCP account is not financial authority, and
> an approval link is not financial authority. Execution always happens in FloFi: the owner proves their wallet, runs a fresh
> simulation, reviews the Strategy Manifest, approves explicitly and signs with their own wallet.

## 1. Enable it (server-side variables, never `NEXT_PUBLIC_*`)

| Variable | Required | Meaning |
| --- | --- | --- |
| `FLOFI_MCP` | yes | `enabled`. Anything else: the endpoint answers `404 MCP_NOT_ENABLED`. |
| `FLOFI_MCP_OAUTH` | for consumer clients | `enabled`: FloFi's OAuth 2.1 authorization server (section 2). Needs PostgreSQL platform state (`DATABASE_URL`), with either remote or embedded flows. |
| `FLOFI_PUBLIC_ORIGIN` | with OAuth | Production: exactly `https://flofi.xyz`. Deliberate previews: their exact server-configured HTTPS origin, e.g. `https://flofi-git-claude-build-mcp-002-….vercel.app`. Issuer, resource (`<origin>/api/mcp`) and approval links derive from it, never from request headers. `http://` only for loopback on a local server. |
| `FLOFI_MCP_OAUTH_SECRET` | with OAuth | ≥ 32 characters (`openssl rand -hex 32`), dedicated: refused if equal to `API_AUTH_TOKEN` or `FLOFI_SESSION_SECRET`. Keys the token, consent, handoff, account-cookie and IP digests (one HKDF key each). |
| `FLOFI_MCP_OAUTH_ACCESS` | no | `open` (default). `invite` is restricted to local engineering. The hosted beta requires an eligible linked FloFi account independently of OAuth consent. |
| `FLOFI_MCP_OAUTH_INVITES` | with `invite` | Comma-separated SHA-256 hex digests of invite codes (`printf '%s' "$CODE" \| sha256sum`). Codes are never configured in clear. |
| `FLOFI_MCP_CIMD_HOSTS` | no | Hosts whose Client ID Metadata Documents are accepted. Default `claude.ai,chatgpt.com`. |
| `FLOFI_MCP_EXTERNAL_CLIENTS` | no | The external clients this operator checked, as a closed JSON list (section 2.1). None by default. No secret is in it. |
| `FLOFI_MCP_OAUTH_DCR` / `FLOFI_MCP_DCR_REDIRECT_HOSTS` | no | `enabled` turns on narrow dynamic registration (public clients; redirect URIs on the listed hosts, default `claude.ai,chatgpt.com`, or loopback). Off by default. |
| `FLOFI_MCP_HANDOFF_TEST_FUNDS` | no | `enabled` (default) or `disabled`: whether test-funds strategies may be handed to their owner. |
| `FLOFI_MCP_HANDOFF_MAINNET_NETWORKS` | no | Empty (default): every mainnet handoff is refused with `MAINNET_HANDOFF_DISABLED_BY_POLICY`. A comma list of mainnet ids (`base`, `arbitrum-one`, `solana`) enables exactly those; every mainnet a workflow touches must be listed. A testnet name here is a configuration error. |
| `FLOFI_MCP_APP` | no | `enabled` (default): attach the in-chat MCP App panel to `request_user_approval`. `disabled`: link only. |
| `FLOFI_MCP_INFRAME_WALLET_HOSTS` | no | MCP Apps host names (`hostInfo.name`) on which the panel offers its in-frame environment probe (diagnostics only; never executes). Empty by default. |
| `FLOFI_MCP_CLIENTS` | development/Preview only | Static developer credentials of BUILD-MCP-001: JSON `[{"principal":"dev-alice","tokenSha256":"<64 hex>","wallets":["0x…"]}]`. **Refused on a production deployment** (`503 MCP_CONFIGURATION_INVALID`). Optional when OAuth is enabled. They keep the read-only MCP-001 tools and cannot request approvals. |
| `FLOFI_MCP_PORTFOLIO_LINKS_FROM` | to enable `get_portfolio` | BUILD-FLOFI-UNIVERSAL-CHANNELS-001: UTC instant (`2026-11-25T12:00:00Z`). Balance/position reads use only wallet links created at or after it, i.e. under the `/connections` text that discloses those reads. Set it in **Production only**, at or after the moment the deployment serving that text is live, then redeploy. Unset or invalid: `get_portfolio` fails closed with `PORTFOLIO_READS_NOT_ENABLED` (`relinkHelps: false`; an instant still in the future: `deployment: NOT_YET_EFFECTIVE`), and `get_account` lists each wallet with `balancesUnreadableReason: DEPLOYMENT_PORTFOLIO_READS_NOT_ENABLED` (`..._NOT_YET_EFFECTIVE` for a future instant). A value earlier than `PORTFOLIO_DISCLOSURE_LIVE_FROM` (`2026-11-24T04:40:00Z`, when the disclosure went live in production) would backdate consent and is treated as not enabled (warning `mcp.portfolio_consent_before_disclosure`). `PORTFOLIO_RELINK_REQUIRED` (`relinkHelps: true`) is answered only for a link made before a configured, effective instant (BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001). Not a secret. On rollback, unset it first; when rolling forward again, use a new instant. |
| `FLOFI_MCP_ALLOWED_ORIGINS` | no | Comma-separated browser origins (e.g. a hosted MCP inspector). Any other `Origin` header is refused (`403`). Server-to-server clients send no `Origin`. |

OAuth, approvals and wallet links live in the deployment's PostgreSQL (migration `0005_mcp_oauth`, applied by the normal
migration step; a Preview with `FLOFI_MIGRATE_ON_BUILD=preview` applies it on build). The shared platform-state host supports
`API_BASE_URL` + `API_AUTH_TOKEN` + pooled `DATABASE_URL`: OAuth/accounts/handoffs connect directly to PostgreSQL while financial
previews and owner-scoped reads still use Railway. Without usable/current PostgreSQL, state operations fail closed with
`MCP_OAUTH_STORE_UNAVAILABLE`; nothing falls back to memory or files. See [ENVIRONMENT.md §1](ENVIRONMENT.md).
No OpenAI or Anthropic key is used or needed: the client's own model interprets, FloFi only computes.

**Vercel Preview reachability.** MCP clients and the consent page cannot pass Vercel Authentication. Use the branch alias
with Deployment Protection disabled for Previews.

## 2. Connect a consumer client (OAuth)

FloFi is its own authorization server (MCP authorization spec 2026-07-28):

| Endpoint | Standard |
| --- | --- |
| `GET /.well-known/oauth-protected-resource/api/mcp` | RFC 9728: `resource` = `<origin>/api/mcp`, one `authorization_servers` entry, scopes |
| `GET /.well-known/oauth-authorization-server` | RFC 8414: `code` + PKCE `S256` only, `token_endpoint_auth_methods_supported: ["none"]`, `client_id_metadata_document_supported: true`, `authorization_response_iss_parameter_supported: true` |
| `GET/POST /oauth/authorize` | consent page (script-free, no framing, CSRF-bound), invite code only for engineering deployments configured for invites, `code` + `state` + `iss` redirect |
| `POST /oauth/token` | `authorization_code` (exact client, redirect, verifier, resource) and `refresh_token` (rotation; reuse detection) |
| `POST /oauth/revoke` | RFC 7009 |
| `POST /oauth/register` | RFC 7591, only with `FLOFI_MCP_OAUTH_DCR=enabled` |

An unauthenticated `/api/mcp` request gets `401` with `WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/api/mcp", scope="flofi.strategy flofi.approval"`;
a tool outside the token's scopes gets `403 insufficient_scope` (the client can step up).

| Client | How |
| --- | --- |
| Claude (claude.ai web/desktop custom connector; Free: 1 connector, Pro, Max; Team/Enterprise: added by an Owner) | Settings → Connectors → Add custom connector → URL `<origin>/api/mcp`. Claude uses its Client ID Metadata Document (`https://claude.ai/oauth/mcp-oauth-client-metadata`, callback `https://claude.ai/api/mcp/auth_callback`). Complete the FloFi consent page with an eligible account when the beta gate applies. |
| ChatGPT developer mode | Settings → Apps & Connectors → Advanced → Developer mode → Create → URL `<origin>/api/mcp`, authentication OAuth. ChatGPT's CIMD (`https://chatgpt.com/oauth/BpZIpxL-aggt/client.json`) lists `none` besides `private_key_jwt`; FloFi treats it as a public client with PKCE. |
| Claude Code | `claude mcp add --transport http flofi <origin>/api/mcp` → OAuth in the browser (CIMD `https://claude.ai/oauth/claude-code-client-metadata`, loopback callback on any port, RFC 8252). |
| Developer/partner with a static credential (development, Preview) | `Authorization: Bearer <token>` from `FLOFI_MCP_CLIENTS` (section 7). |

Its person ends a connection on FloFi (`/connections` → **Connected apps** → Disconnect; in the browser that allowed it, or signed in to the FloFi account it was allowed with) or from the client (it calls `/oauth/revoke`); a revoked or expired token
stops working on the next request. Access tokens live 15 minutes; a refresh family at most 30 days. The exact menus of each
client change over time; these paths follow the clients' documentation as of 2026-10-06 and were not exercised with the live
clients in BUILD-MCP-002 (see the report's consumer acceptance section).

### 2.1 An external client (a person's own bot, a partner)

Dynamic registration stays off. An external client is one line its operator writes after checking who is behind it:

```
FLOFI_MCP_EXTERNAL_CLIENTS=[{"id":"kuka-bot","name":"Kuka bot","redirectUris":["http://127.0.0.1/callback"],"scopes":["flofi.strategy","flofi.approval","flofi.runs"]}]
```

| Field | Rule |
| --- | --- |
| `id` | 3 to 32 of `a-z 0-9 -`. The client id is `flofi_ext_<id>`. It is no secret: PKCE binds a code to whoever asked for it. |
| `name` | What the consent page shows. A name with FloFi, Claude, Anthropic, ChatGPT or OpenAI in it is refused. Any other likeness is for the operator to judge. |
| `redirectUris` | 1 to 4, exact. HTTPS, or a loopback address without a port, which matches any port (RFC 8252) for a program on the person's own computer. |
| `scopes` | The most it can ever be given. Default: the three. The person still consents, for their own account alone. |

One wrong field refuses the whole list and, as any OAuth configuration error, turns OAuth off (`503 MCP_CONFIGURATION_INVALID`), so check a change on a preview first. Taking a client off the list, or a scope
off a client, takes effect at its next request, for everybody. How a bot connects, with an example: [EXTERNAL-BOTS.md](../developer/EXTERNAL-BOTS.md).

## 3. Scopes and tools

| Scope | Tools |
| --- | --- |
| `flofi.strategy` | `get_supported_networks`, `get_supported_assets`, `get_capabilities`, `plan_strategy`, `compose_strategy`, `validate_strategy`, `review_strategy`, `simulate_strategy`; education and product guide (general knowledge, never live data): `explain_concept`, `explain_strategy`, `get_platform_help`; the static `list_automation_types`; `draft_guardian` (reads nobody's data); CoinGecko market reads (reference data, read only): `discover_tokens`, `research_token`, `compare_tokens` and the Solana-only `discover_solana_tokens`, `research_solana_token`, `compare_solana_tokens`; yield markets (public rates, read only): `discover_yield_markets`, `compare_yield_markets`, `get_yield_history` |
| `flofi.approval` | `request_user_approval`, `get_approval_status`, `list_approvals`, `cancel_approval`; app-only (MCP Apps visibility `["app"]`, hidden from the model): `open_approval_session`, `get_execution_progress` |
| `flofi.runs` | `get_account`, `get_portfolio`, `list_executions`, `get_execution_status`, `get_evidence`, `get_automation_status`, `list_guardians`, `get_guardian`, `propose_guardian_change` (read-only) — only wallets the account **linked on FloFi** (`/connections`); `get_portfolio`, `analyze_portfolio`, `analyze_solana_portfolio` and `compare_portfolio_yield` only for links made under the current consent text (`FLOFI_MCP_PORTFOLIO_LINKS_FROM`) |

BUILD-FLOFI-UNIVERSAL-CHANNELS-001: results that describe a workflow or execution add `conversationState` (`state`, `final`, `completed`,
`nextStep`, `reason`) derived only from durable state — `DRAFT_CREATED`, `MISSING_INFORMATION`, `VALIDATION_REQUIRED`, `SIMULATION_COMPLETED`,
`REVIEW_REQUIRED`, `AWAITING_WALLET_CONNECTION`, `AWAITING_SIGNATURE`, `SUBMITTED`, `PENDING_CONFIRMATION`, `PARTIALLY_EXECUTED`, `CONFIRMED`
(the only completed state), `FAILED`, `CANCELLED`, `EXPIRED`, `NEEDS_ATTENTION`, `STATUS_UNKNOWN`. A failed call keeps its structured
`{ ok: false, code }` and adds a second text block `userMessage (EN)` / `userMessage (PT)` for the person.

Every tool input is a closed JSON Schema. Errors are `{ ok: false, code }`; schema violations name the path and rule, never the value.
No account tool takes a wallet or address input.

| Tool | Input | Notes |
| --- | --- | --- |
| `get_capabilities` | `{ network?, action? }` | `claims`: what each protocol pays, whether FloFi collects it and why not; per action × network: `supportedByCode`, `enabledByDeployment`, `enabledByPolicy`, `demonstratedEvidence`; whether the caller can request an approval; the step-list contract |
| `plan_strategy` | `{ goal: { sourceNetwork?, sourceAsset?, amount?, targetNetwork?, targetAsset?, use, preference?, cap?, beneficiary? } }` | BUILD-FLOFI-INTELLIGENCE-001: FloFi's goal planner (the same as its own chat) → `kind: PLAN` with one composed `strategy` (v2 with bindings when a step spends an earlier step's output), `workflowHash`, `reasons`, `alternatives`; or `NEEDS` (the one missing field), `UNSUPPORTED` (closed code), `NOTHING_TO_DO`, `LIQUIDITY`; authorizes nothing |
| `compose_strategy` | `{ strategy }` | canonical IR, `workflowHash`, steps, explanation, `executionPlan` |
| `validate_strategy` / `review_strategy` | `{ strategy, workflowHash? }` | authoring rules + hash binding; BLOCK / WARNING / INFORMATION findings; authorize nothing |
| `simulate_strategy` | `{ strategy, workflowHash, simulationSubject }` | the flow's own simulation, read-only; one step at a time; never calldata |
| `request_user_approval` | `{ strategy, workflowHash }` | re-composes and re-checks; returns `approvalId`, the nonsecret `approvalUrl` (`<origin>/approve#apr_…`), `workflowHash`, `expiresAt`, `status`, `networkEnvironment`, `fundsClass`, `steps`, `authority: "NONE"`, `requires`, `preExecution`; attaches the panel. Private capability URLs are delivered to the panel through client-only `_meta`, outside model-visible content. |
| `get_approval_status` | `{ approvalId }` | PENDING / CLAIMED / APPLIED / EXPIRED / SUPERSEDED / REVOKED / STALE, and the runs started from it while the owner shares them |
| `get_execution_status`, `get_evidence` | `{ executionId, … }` | owner-scoped; anything not readable is `RUN_NOT_FOUND` |
| `get_account` | `{}` | client, scopes, linked wallets (`balancesReadable` each), the `/connections` link; identity is only proven wallet links |
| `get_portfolio` | `{ positions? }` | of up to 4 linked wallets: `summary`, the total over all of them from the service the FloFi app uses (net worth, assets in wallets and in DeFi, debt, allocation by network, asset and protocol, lending risk, fees to collect apart, tokens outside FloFi's list as not verified, suspected spam only counted, coverage), with `display` lines in EN and PT; and per wallet the balances (enabled mainnets, validated catalogs) and Aave/Uniswap/Orca/Kamino Lend/Jupiter Lend positions. USD from the verified feed first, then CoinGecko by exact address (`priceSource`), on the deployment's shared market budget; no price means no value. A net worth is null while a debt could not be read or priced; anything missing makes the total partial, `totals.partsComplete` says which part (a lending protocol searched only in part leaves the debt partial), and `collectable.complete` is false while a fee has no price. Unread networks `UNAVAILABLE`, failed wallets `complete:false`; `summary.available:false` with a code when it could not be computed (`positions: false` never computes it). Token names are untrusted text and are cleaned; 30 per account per hour |
| `list_executions` | `{}` | newest 25 runs per linked wallet (up to 4) across flows from `GET /v1/runs`, with canonical lifecycle and `conversationState`; remote runtime only (`HISTORY_NOT_AVAILABLE` otherwise); 60 per account per hour |
| `list_approvals` | `{ limit? }` | this connection's approval requests with status and `conversationState` (APPLIED or claimed multi-step: read `get_approval_status`) |
| `cancel_approval` | `{ approvalId }` | withdraws a PENDING request or a CLAIMED single-step one; `APPROVAL_NOT_CANCELLABLE` once APPLIED or a multi-step run was claimed; never reports a request cancelled that reached the signing flow |
| `explain_concept` | `{ concept? \| term?, level?, protocol?, language? }` (exactly one of `concept` — a catalog id — or `term` — ≤ 80 characters in the user's words, EN/PT) | FloFi's shared concept catalog (`domain/intelligence/concepts.ts`, the same text as the web chat and channels): `id`, `name`, `text`, `notes`, `related`, `generalKnowledge: true`, `liveData: false`, `liveValues` (live values come only from Simulation and Review). `CONCEPT_UNKNOWN` (with the catalog ids; the term is never echoed), `CONCEPT_INPUT_INVALID` |
| `explain_strategy` | `{ strategy, workflowHash?, language? }` | the same composition and hash as `compose_strategy` (same refusal codes); each canonical step in FloFi's presentation words with its key concepts, the deterministic review findings, and every concept that applies to the steps (collateral, health factor, liquidation, LTV for a borrow; slippage for swaps and bridges; token approvals; impermanent loss for liquidity) located in the workflow. No live health factor, LTV, price or APY; `authority: NONE…` |
| `get_platform_help` | `{ topic? \| question?, language? }` | FloFi's platform guide on the MCP surface (`platformGuide(…, 'MCP')`: never an `APPLY_CHANGE` / `PREPARE_CHANGE` mode; web-only topics such as saved recipients are not offered); the whole guide without input; links are relative FloFi paths on `websiteUrl`. `PLATFORM_TOPIC_UNKNOWN`, `PLATFORM_HELP_INPUT_INVALID` |
| `list_automation_types` | `{ language? }` | static: `SCHEDULED_DCA`, `PRICE_TRIGGER`, `DAILY_WATCH` with FloFi's EN/PT descriptions; `executionMode: CONFIRM_EACH_TIME` (the owner confirms every execution in their wallet); delegated execution retired (`EXECUTOR_FUNDED_GAS_RETIRED`); the automation FAQ; managing an automation is the owner's, in the FloFi app |
| `get_automation_status` | `{ ruleId?, language? }` (`ruleId`: `aut_` + 26 base32) | read-only, owner-scoped AS each linked wallet (namespace kept: EVM and Solana; a developer credential: its granted EVM wallets), through the Automations read path (`server/automation-operation.ts`: embedded, or `POST /v1/automations/overview\|history` on the API with the owner header). Per rule: `summary`, `state`, `nextEvaluationAt`, `lastOutcome`, `explanation` (why it ran or not, from recorded facts) — never balances or approval links. `AUTOMATION_NOT_FOUND` (absent and not owned are identical), `MCP_WALLET_LINK_REQUIRED`, `AUTOMATIONS_NOT_ENABLED`; a failed wallet read makes the answer `status: INCOMPLETE` (never an empty list); a timeout is `STATUS_UNKNOWN`. No tool creates, pauses, resumes, archives, changes or approves an automation |
| `list_guardians` | `{ language? }` | BUILD-FLOFI-POSITION-GUARDIAN-001: the Guardians of the linked wallets, one entry for each (a Guardian over several wallets is one): `name` (its type: the owner's own name for it is not told), `type`, `condition` in words, `otherMarkets` when it compares with them, `scope` without addresses ("One position" for a Guardian of one), `mode`, `prepares`, `state`, `lastCheckAt`, `nextCheckAt` and a link to it. A failed wallet read makes the answer `status: INCOMPLETE` |
| `get_guardian` | `{ guardianId, language? }` (`grd_…`, or the `aut_…` of one of its wallets) | the same, and `history`: what its owner did to it (created, edited, paused, resumed), that it ended or that its wallet left the account. `GUARDIAN_NOT_FOUND` (absent and not owned are identical) |
| `draft_guardian` | `{ type, networks?, protocols?, assets?, mode?, conditions? (1–4), join?, sustainedMinutes?, checkEveryMinutes?, cooldownMinutes?, tellWhenOver?, prepare?, language? }` | a new Guardian in words and a `link` that opens the form filled in on `/app/agents`. Creates nothing. Without `conditions`, FloFi's starting point (`startingPoint: true`); `chooseInFloFi` says what the link leaves open. Two or more conditions need `join`; a threshold is the person's own. Closed codes: `GUARDIAN_CONDITION_INVALID`, `GUARDIAN_RECIPE_INVALID`, `CONDITION_THRESHOLD_INVALID` and the others of the stored condition |
| `propose_guardian_change` | `{ guardianId, change: EDIT \| PAUSE \| RESUME \| DELETE, …settings of an EDIT, language? }` | checks that the Guardian is the account's and can take the change, and returns a `link` where its owner confirms. `changes` lists every setting an EDIT changes, in words. `applied` is always `false`. `GUARDIAN_NOT_FOUND`, `GUARDIAN_CHANGE_NOT_POSSIBLE`, `GUARDIAN_CHANGE_INVALID` |
| `discover_tokens`, `research_token`, `compare_tokens` | `{ network, mode, … }`, `{ network, address, historyDays? }`, `{ tokens: [{ network, address }] (2–4) }` | CoinGecko onchain reference data on Solana, Base, Ethereum, Arbitrum One and Robinhood Chain by exact contract or mint (the `*_solana_*` tools are the same reads for Solana); each token's `strategyAsset` (catalog-confirmed swap asset), EVM `bridgeAsset` and `strategyNote`; never a quote, a recommendation or authority; the account's hourly market budget ([build report](../builds/BUILD-FLOFI-MARKET-INTELLIGENCE-MULTICHAIN-001.md)) |
| `analyze_portfolio` | `{ network \| 'all', days? }` | Portfolio Intelligence of the account's own consented linked wallets (EVM on the market mainnets, Solana), never an address from the conversation; price moves are not profit; PnL only from CoinGecko's `pnl`; the portfolio hourly budget, and the market budget when an EVM wallet is read |
| `discover_yield_markets` | `{ network?, asset?, address?, protocols?, categories?, stablecoinsOnly?, executableOnly?, minTvlUsd?, sort?, limit? }` | BUILD-FLOFI-DEFI-INTELLIGENCE-001: yield markets with rate (percent APY), size and what it measures, source and time, and `execution` in words: executable in FloFi, closed now, or research only with its reason. The lending markets FloFi reads on chain (Aave V3, Kamino Lend, Jupiter Lend Earn) are always covered; `broadDiscovery` says whether an external provider is on (`FLOFI_YIELD_PROVIDER`, off by default), and only then is it named and credited. The order is for reading, never advice. `display` also says what could not be read, by protocol and network, the source and time of the rates, and that a provider's list is old. A symbol matches only a token FloFi's list names; 120 yield reads per account per hour |
| `compare_yield_markets` | `{ markets: [id] (1–4) }` | the same facts side by side, in the order asked; what was not found or could not be read is in `missing` and in `display`; `YIELD_DATA_UNAVAILABLE` when none could be read. No ranking |
| `get_yield_history` | `{ market, days? }` (1–365) | one point a day from the external provider; `YIELD_HISTORY_NOT_ENABLED` where there is none, never an estimate |
| `compare_portfolio_yield` | `{ minimumUsd? }` | the account's own consented linked wallets beside the lending markets FloFi reads on chain: idle and earning holdings, other markets for the same exact asset, the difference in points and a gross yearly estimate. The costs of moving are `UNKNOWN`, so no net gain is stated. A holding whose markets could not be read is in `marketsNotRead`, apart from `notCompared.withoutMarket`; `display` says that, a partial portfolio, linked wallets left out and the time of the rates. Same consent, scope and hourly budget as `get_portfolio` |

A `strategy` is a version 1 single action — `bridge`, `swap`, `supply`, `borrow`, `repay`, `withdraw`, `add_liquidity`,
`lending_composition` (fields as in the `get_capabilities` examples) — or a version 2 workflow `{ "version": 2, "steps": [ … ] }`
of 1–8 such actions. One step is exactly version 1 (same hash). Supply → borrow → swap of the borrowed USDC on Base Sepolia is
the existing lending composition. BUILD-CHAT-E2E-001: any other sequence whose every step has an owner-execution flow is `SEQUENTIAL`
and, where the deployment sets `FLOFI_WORKFLOW_RUNS=enabled`, is handed off as ONE approval whose workflow run executes the steps in order
(each after the previous one reconciled). `request_user_approval` returns `authorizationPlan` (at least one wallet confirmation per step, or
one passkey authorization where the owner's delegated Credentials cover every step and the deployment can sign delegated steps);
`get_approval_status` returns `workflowRun` (step states always; submissions, reconciled amounts and evidence only while the owner shares
status). Elsewhere a sequence is refused with `WORKFLOW_RUNS_NOT_ENABLED`. An optional `bindings: [{step, amountFrom}]` makes a step spend
what an earlier step actually delivered (capped by its own amount); owner-signed sequences refuse it with
`DEPENDENT_AMOUNT_SOURCE_NOT_IMPLEMENTED`. See [WORKFLOW-RUNS.md](WORKFLOW-RUNS.md).

## 4. The approval journey

1. The assistant composes (and optionally simulates), then calls `request_user_approval`. FloFi refuses a hash mismatch, a
   genuine review blocker, a path no existing flow executes with the owner's wallet, a flow the deployment has not enabled, or
   funds the policy does not allow — with the four facts in the refusal.
2. The user sees the FloFi panel in the chat (hosts with MCP Apps) or the approval link (every host). The panel shows the proposal
   as FloFi's workflow visual (BUILD-WORKFLOW-VISUAL-PRESENTATION-001); the result also carries the same picture as standard MCP
   image content and a readable summary with the public Open in FloFi link, after the unchanged JSON text block. `compose_strategy`
   adds the summary (no picture). `structuredContent.visual` is the presentation model; it never replaces `workflowHash`.
3. **Review with your wallet in FloFi** opens a fresh, five-minute FloFi approval link (`ui/open-link`) in the browser: the
   signing window. MetaMask's mobile link carries the private capability in the fragment. Phantom opens the public FloFi
   landing page; the owner pastes the private approval link into its browser. The model-visible fallback (`/approve#apr_…`)
   requires the requesting account's existing browser cookie or an already-proven owner resuming an applied proposal.
4. `/approve` opens FloFi's signing surface with the proposal, optional Canvas access and a compact
   notice: from which client, that nothing is authorized, the REAL_FUNDS warning when relevant, the AI disclosure, the sharing
   choice and (under **Proposal details**) network, funds class and workflow hash. Proving a wallet (EIP-4361 or Sign-In With
   Solana, or an existing FloFi sign-in session) loads the exact proposal: FloFi re-composes it, re-checks hash, engine,
   deployment, policy and the claim rule, restores it and marks it applied by hash. Simulate and Execute stay closed until then.
   From there it is FloFi's existing flow: fresh simulation, Strategy Manifest Review, explicit approval, the wallet's own
   signature, reconciliation, evidence. A proposal that is already applied (a reload) is restored only with **Restore proposal**.
5. The panel follows the run (`get_execution_progress`) and, once reconciled, puts the status and the evidence environment and
   bundle hash into the model's context. Status is shared with the requesting account only while the owner leaves the
   **Share** box checked (default: checked only in the browser that holds that account).

The approval secret travels only in the URL fragment, is stored as a digest, expires (15 minutes; a claim must be applied
within 10), is bound to one account, tenant, workflow hash and engine version, and works for one wallet. Terminal states never
revive. In-frame wallets inside a host iframe are **not** an execution path: on listed hosts the panel only reports what its
iframe can see (diagnostics for the owner's experiments).

## 5. Wallet links (`/connections`)

In the browser that holds the FloFi account (the consent cookie), prove a wallet and click **Link** to let that account's MCP
connections read the wallet's runs (status, evidence, history), the read-only status of its automations and — for links made under the
current text (`FLOFI_MCP_PORTFOLIO_LINKS_FROM`) — its balances and DeFi positions (`flofi.runs`). Links expire after 30 days and can be
removed there; `/connections` also withdraws open approval requests. A link never lets anyone sign, move funds or change an automation.

### Guardians over MCP

The consent text says that a connected app cannot create, change or pause an automation, so no tool does. A draft and a change are links (`domain/guardian-link.ts`): a
fragment of `/app/agents`, never sent to a server, without a wallet address, a position, a figure or a name. It is no approval. The page reads it again with the reader of
every stored Guardian, and only the owner's button there acts.

These answers reach an AI model, so what a Guardian found is withheld in `list_guardians`, `get_guardian` and `get_automation_status`: every figure and target, whether its
condition holds, its alerts, their number and their times, and its name, which often says what the wallet holds. A Guardian checks again sooner while a figure is near its threshold, so the times of its checks are given on its
ordinary clock only. An answer is the same whatever the wallet holds (`mcp/guardians.test.ts`).

## 6. Mainnet

Disabled by **policy only**. `get_capabilities` and every refusal report `supportedByCode`, `enabledByDeployment`,
`enabledByPolicy` and `demonstratedEvidence` separately, so a mainnet path shows as supported by code (Jupiter on Solana; the
Cross-chain Router Base → Arbitrum One) yet refused with `MAINNET_HANDOFF_DISABLED_BY_POLICY`. Enabling one later is the flow's
own owner-execution switch (`GRYLOO_JUPITER_OWNER_EXECUTION` / `GRYLOO_ROUTER_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`), keyed
RPCs, demonstrated evidence and `FLOFI_MCP_HANDOFF_MAINNET_NETWORKS` — no schema, migration or tool change. See the report's
"Mainnet Activation Path".

## 7. Static developer credentials (BUILD-MCP-001)

Generate a credential locally and give the token to the client owner over a private channel:

```sh
umask 077
TOKEN=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')     # ≥ 32 chars; shorter tokens never authenticate
printf '%s' "$TOKEN" > /tmp/flofi-mcp-token                      # mode 0600, outside Git
printf '%s' "$TOKEN" | sha256sum | cut -d' ' -f1                 # → tokenSha256 for FLOFI_MCP_CLIENTS
```

Use it as `Authorization: Bearer <token>` (Claude Code `--header`, the Claude API MCP connector, the OpenAI Responses API
remote MCP tool, MCP Inspector). Rotate by adding the new digest, moving the client, then removing the old entry. Not on
production deployments.

## 8. Operations and limits

Logs: `mcp.tool` per call (principal id — a grant id for OAuth — tenant, tool, outcome code, duration) and `mcp.oauth.*`
events (client name, grant type, refusal reason) — never a token, code, secret, argument, address or result. Limits (fixed
windows in PostgreSQL, IPs stored only as keyed digests): authorize 30 / 10 min per IP; consent decisions 20 / 10 min per IP;
invite attempts 10 / h per IP; token 600 / 10 min per IP; registration 10 / h per IP; CIMD fetches 30 / h per host; approval
requests 20 / h and 5 open per account; simulations 30 / h per account and two concurrent per function instance; request
bodies 64 KiB. A platform firewall/rate limit in front of `/api/mcp` and `/oauth/*` is still recommended for production.
Retention: expired tokens, requests and caches are purged after 7 days, counters after 1 day, handoffs after 30 days.
