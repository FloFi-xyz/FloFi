<p align="center">
  <a href="https://flofi.xyz">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="apps/reference-dapp/public/brand/flofi-wordmark-dark.png" />
      <img src="apps/reference-dapp/public/brand/flofi-wordmark-light.png" alt="FloFi" width="230" />
    </picture>
  </a>
</p>

<h1 align="center">The open-source financial workflow layer</h1>

<p align="center">
  <strong>Many ways in. One clear path.</strong><br />
  From a natural-language request to a reviewed, wallet-authorized on-chain workflow.<br />
  One platform for people, developers and AI agents.
</p>

<p align="center">
  <a href="https://flofi.xyz/app"><img alt="Public mainnet beta" src="https://img.shields.io/badge/product-public%20mainnet%20beta-2343D9?style=flat-square" /></a>
  <a href="package.json"><img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white" /></a>
  <a href="docs/engineering/CI.md"><img alt="CircleCI certification" src="https://img.shields.io/badge/CI-CircleCI-171717?style=flat-square&logo=circleci&logoColor=white" /></a>
  <a href="LICENSE"><img alt="Multi-licensed: Apache 2.0 and AGPL 3.0 only" src="https://img.shields.io/badge/license-Apache--2.0%20%2B%20AGPL--3.0--only-68768B?style=flat-square" /></a>
</p>

<p align="center">
  <a href="https://flofi.xyz/app"><strong>Launch FloFi</strong></a> ·
  <a href="https://flofi.xyz/docs">Documentation</a> ·
  <a href="https://flofi.xyz/developers">Developers</a> ·
  <a href="https://x.com/FloFi_xyz">X</a> ·
  <a href="https://discord.gg/36rEhdUa">Discord</a> ·
  <a href="https://www.linkedin.com/company/flofixyz/home/">LinkedIn</a>
</p>

<p align="center">
  <a href="#what-you-can-build">Capabilities</a> ·
  <a href="#networks-and-operations">Networks</a> ·
  <a href="#repository-architecture">Architecture</a> ·
  <a href="#run-flofi-locally">Quickstart</a> ·
  <a href="#contributing">Contributing</a>
</p>

---

## What is FloFi?

FloFi is a non-custodial platform that brings decentralized finance, market intelligence and financial workflows into one experience. Instead of navigating separate protocol interfaces, users describe what they want to accomplish, inspect a structured workflow and authorize the relevant on-chain steps from their own wallet.

The same workflow contracts, capability registry and execution lifecycle connect the web app, the optional visual Canvas, developer integrations and connected AI clients. The AI model reads what a person writes and calls FloFi's typed tools; deterministic services resolve, calculate and check every financial value. **AI interprets and proposes; the financial engine validates; the wallet owner authorizes.**

> [!IMPORTANT]
> The hosted application is a public mainnet beta and uses real funds. Simulation is not a guarantee of price, execution or safety. A feature in the repository may still require deployment activation or a supported wallet, asset and protocol. Check the app's discovery and review for availability.

## What you can build

| Capability | What FloFi provides |
| --- | --- |
| **Agentic chat & Canvas** | Natural-language workflow composition in English and Portuguese, with an optional visual editor, saved plans and reviewed execution. |
| **Multichain execution** | Eligible swaps, bridges, transfers, lending and liquidity operations through registered protocols, composed into a single workflow. A step can be paid from what the wallet holds on another supported network, and the next one starts once the delivery is verified. |
| **Portfolio intelligence** | Wallet and position balances, asset valuation, debt, coverage and portfolio insights across supported networks. Partial or missing reads remain explicit. |
| **DeFi intelligence** | On-chain lending market discovery, yield comparisons and research with source and freshness information; optional wider DeFiLlama coverage. |
| **Automations** | Scheduled and price-triggered rules, nested conditions and wallet-authorized execution handoffs. |
| **Position Guardians** | Watch loans, pools, stablecoins, yield, idle balances, fees and allocation targets; alert the owner and prepare eligible corrective workflows. A Guardian never signs. |
| **Privacy** | Cloak integration on Solana for supported private balance and payment journeys, subject to deployment opt-in and separate authorization. |
| **Bitcoin** | Native BTC wallet reads, transfers signed in UniSat, Xverse or Leather, and selected cross-chain journeys, subject to runtime gates. |
| **Developer infrastructure** | Versioned API, TypeScript SDK, hosted approval links, signed webhooks and MCP tools with scoped access. |

### FloFi for users

Open [FloFi](https://flofi.xyz/app) and try describing an intent:

```text
What is trending on Solana right now?
Show my portfolio across my connected wallets.
Swap 10 USDC to ETH on Base.
Notify me when ETH drops below a price I choose.
Watch my lending position and alert me if its health factor drops below my threshold.
```

Requests for financial actions produce a proposal, not an authorization. Availability depends on supported capabilities and the current deployment. The Canvas is optional: edit from chat or inspect and adjust a plan visually, then simulate, review and authorize the applicable transactions.

## How the workflow infrastructure works

```mermaid
flowchart TD
    Web[Web: Chat / Canvas]
    Tg[Telegram]
    Mcp[MCP clients]
    Dev[Developer API / SDK]
    Web --> Intent[Compose intent]
    Tg --> Intent
    Mcp --> Intent
    Dev --> Intent
    Intent --> Strategy[Versioned strategy and workflow hash]
    Strategy --> Registry[Capability registry and validation]
    Registry --> Sim[Simulation and fresh review]
    Sim --> Owner{Wallet authorization}
    Owner -->|Approved| Exec[Execution through eligible protocol adapters]
    Owner -->|Declined| Stop[Stop without submission]
    Exec --> Observe[Observe and reconcile]
    Observe --> Results[Receipts, workflow history and consented results]
    classDef engine fill:#2343D9,stroke:#2343D9,color:#fff;
    classDef boundary fill:#C9D2F8,stroke:#2343D9,color:#041B3D;
    class Strategy,Registry,Sim,Exec,Observe engine;
    class Owner,Results boundary;
```

1. FloFi composes a versioned strategy and computes its canonical workflow hash.
2. The registry checks supported networks, actions and protocols; simulation previews the relevant flow.
3. An expiring approval binds the exact strategy revision, amounts, networks, assets, permissions, providers and fees to a fresh review.
4. The owner authorizes the applicable transaction or compatible batch in their wallet. Sequential dependent steps proceed using reconciled outputs within the reviewed limits.
5. FloFi observes submissions, records actual evidence and reconciles each step. Integration clients receive only results the user has authorized them to read.

## Networks and operations

Registered implementation paths, **not a guarantee of live execution**. Assets, routes, wallets, provider health and deployment policy can restrict each operation. What still needs activation is [listed below](#what-needs-activation).

| Network | Swaps | Bridges and transfers | Lending | Liquidity |
| --- | --- | --- | --- | --- |
| <img src="apps/reference-dapp/public/brand/crypto/ethereum-network.svg" alt="" width="18" /> **Ethereum** | Uniswap v3 | Eligible routes | Aave V3 | Uniswap v3 |
| <img src="apps/reference-dapp/public/brand/crypto/base.svg" alt="" width="18" /> **Base** | Uniswap v3 | Eligible routes | Aave V3 | Uniswap v3 |
| <img src="apps/reference-dapp/public/brand/crypto/arbitrum.png" alt="" width="18" /> **Arbitrum One** | Uniswap v3 | Eligible routes | Aave V3 | Uniswap v3 |
| **Robinhood Chain** | Uniswap v3, including eligible stock tokens | Eligible routes | — | Uniswap v3 |
| <img src="apps/reference-dapp/public/brand/crypto/solana.svg" alt="" width="18" /> **Solana** | Jupiter | Eligible routes; SOL and SPL transfers | Kamino Lend and Jupiter Lend¹ | Orca and Meteora (one registered SOL/USDC pool each) |
| <img src="apps/reference-dapp/public/brand/crypto/bitcoin.svg" alt="" width="18" /> **Bitcoin** | — | Native BTC transfers via UniSat, Xverse or Leather; selected Relay routes² | — | — |
| **Avalanche C-Chain**³ | Uniswap v3 | Transfers; USDC arriving by bridge | Aave V3 | — |

¹ Kamino and Jupiter Lend flows support registered SOL/USDC/USDT markets as specified in the [lending build](docs/builds/BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001.md). They require deployment activation; the build's read-only mainnet and deterministic test evidence does not establish real-money execution.

² Native Bitcoin uses confirmed eligible UTXOs, a verified UniSat, Xverse or Leather wallet and a reviewed PSBT. The [native Bitcoin implementation](docs/builds/BUILD-BITCOIN-WALLET-003-PROGRESS.md) and [cross-chain automation integration](docs/builds/BUILD-AUTOMATION-BITCOIN-SOLANA-001.md) describe their separate gates. BTC-origin routing is not assumed to be enabled; embedded wallet PSBT signing is not implied by the UniSat path.

³ Implemented and **not active**: a build leaves the network out unless it is registered, and its reads and execution have their own gates. Bridges that start there, liquidity and batch payments are not supported. See the [Avalanche build](docs/builds/BUILD-FLOFI-AVALANCHE-001.md).

**Cross-chain routing.** FloFi resolves applicable bridges between supported networks, including EVM and Solana; it identifies the actual provider, fees and minimum receiving amount before signing. Relay quotes use its v3 API, which needs a provider key. Supported combinations are discovered per asset and route. [Nora Finance BRS](docs/builds/BUILD-NORA-002.md) adds registered LayerZero V2 OFT routes from Base and Ethereum to eligible destinations, including Solana. Solana-source BRS routes are not implemented. The documented evidence is read-only quotes and simulations, not proof of completed mainnet sends.

### What needs activation

| State | What it covers |
| --- | --- |
| **In the public beta** | Chat, Canvas, portfolio, market research, automations that ask for a signature, Guardians, and the swaps, bridges, transfers, lending and liquidity the app offers at the moment of the request |
| **Implemented, off until the deployment turns it on** | Avalanche C-Chain · Meteora liquidity · Kamino Lend, Jupiter Lend and Jupiter Perps · Bitcoin transfers and Bitcoin-origin routes · [automation wallets](docs/adr/ADR-0012-automation-wallets.md), which run one narrow EVM automation within limits their owner signed · [scheduled Solana payments](docs/deploy/SCHEDULED-PAYMENTS.md) signed in advance · Cloak privacy · wider DeFiLlama coverage |
| **Not supported** | Liquidity, batch payments and outgoing bridges on Avalanche · BRS routes that start on Solana · automatic swaps or lending on Solana · claiming protocol rewards · a Guardian that signs or spends |

An item in the second row may already be on in a given deployment. The app's own discovery and Review are what say so.

### Intelligence, automations and privacy

| Area | Scope and availability |
| --- | --- |
| Portfolio | Reads Ethereum, Base, Arbitrum One, Robinhood Chain, Solana and Bitcoin; positions and prices have explicit coverage and freshness. [Portfolio intelligence](docs/engineering/DEFI-INTELLIGENCE.md#1-portfolio) |
| Market research | CoinGecko-powered token discovery, exact-mint research, comparisons and supported follow-up workflow composition. [Market intelligence](#coingecko-and-solana-market-intelligence) |
| Yields & conditions | On-chain registered lending markets and nested AND/OR/NOT, time-window and sustained conditions. The optional DeFiLlama provider is off by default. [DeFi intelligence](docs/engineering/DEFI-INTELLIGENCE.md) |
| Position Guardians | Monitoring, alerts and prepared workflows: restoring a loan, rebalancing a pool, collecting fees and sending them on. No autonomous signing; unsupported metrics remain explicit. [Guardian documentation](docs/engineering/POSITION-GUARDIAN.md) |
| Cloak | Built and certified as separate enabled staging and production bundle variants, with a default-disabled ordinary build. Production activation is an explicit opt-in, not implied by CI or a merge. [Privacy release record](docs/builds/BUILD-PRIVACY-012.md) |

## FloFi for Developers

Integrate FloFi as a financial workflow layer for a wallet, fintech, protocol, application or AI agent. A backend can compose an intent, validate its strategy and send the user to a hosted FloFi review. Wallet authority remains with the user; project API keys and MCP tools are not signing credentials.

`Discover → Compose → Validate → Simulate → Hosted approval → Wallet authorization → Results`

| Integration | Reference |
| --- | --- |
| Developer API v1 | [API guide](https://flofi.xyz/docs/developer-api) · [API contracts and OpenAPI](docs/developer/API.md) |
| TypeScript SDK | [SDK package and build instructions](packages/developer-sdk/README.md) |
| Webhooks | [Signed webhook verification](docs/developer/WEBHOOKS.md) |
| Model Context Protocol (MCP) | [OAuth clients and approval handoffs](docs/deploy/MCP.md) |
| Telegram | [Channel access and configuration](docs/deploy/TELEGRAM.md) |

Developer API sandbox access is available on configured engineering deployments. The account-based Developer Console, external mainnet API journeys, public live keys and package-registry publication remain release-gated. MCP access for Claude and ChatGPT is in beta and follows deployment configuration. Each MCP client gets only the tools its authorized scopes allow.

### Get started as a developer

Follow the [developer quickstart](docs/developer/QUICKSTART.md) to provision a sandbox key on a configured engineering deployment and install the [versioned SDK tarball](packages/developer-sdk/README.md). Store API credentials exclusively on the backend. Set `FLOFI_BASE_URL`, `FLOFI_API_KEY` and the test wallet's public `FLOFI_SIMULATION_SUBJECT` in the server environment.

```ts
import { FloFi } from '@defi-workflow-engine/developer-sdk';

const flofi = new FloFi({
  apiKey: process.env.FLOFI_API_KEY!,
  baseUrl: process.env.FLOFI_BASE_URL!,
});
const { data } = await flofi.capabilities.list({ action: 'bridge' });
const row = data.find(({ operations }) =>
  operations.compose.available && operations.simulate.available && operations.approve.available
);
if (!row) throw new Error('Bridge unavailable on this deployment');

const strategy = await flofi.strategies.create({ strategy: row.exampleStrategy });
const validation = await flofi.strategies.validate(strategy.id);
if (!validation.availability.approvable) throw new Error(validation.availability.reason ?? 'Review blocked');
await flofi.strategies.simulate(strategy.id, { simulationSubject: process.env.FLOFI_SIMULATION_SUBJECT! });
const approval = await flofi.approvals.create({ strategy });
// Give approval.approvalUrl to the user. Retrieve status with flofi.approvals.get(approval.id).
```

The backend retains `approval.id` for status and gives `approval.approvalUrl` to the user. This example previews an eligible sandbox workflow; it does not sign or submit a transaction.

## Repository architecture

```mermaid
flowchart LR
    UI[Next.js web / Vercel] --> API[Financial runtime / Railway API]
    UI --> Embedded[Embedded runtime when configured]
    API --> Engine[Contracts, registry and execution engine]
    Embedded --> Engine
    API --> DB[(Neon PostgreSQL)]
    Embedded --> DB
    Worker[Railway worker] --> DB
    Worker --> Engine
    Engine --> Chains[Registered protocol adapters and RPCs]
    Worker --> Notify[Notifications and reconciliation]
    classDef core fill:#2343D9,stroke:#2343D9,color:#fff;
    class API,Engine,Worker core;
```

| Directory | Responsibility |
| --- | --- |
| [`apps/reference-dapp`](apps/reference-dapp) | Next.js product, wallets, accounts, API, MCP, channels and protocol/runtime adapters |
| [`packages/workflow-contracts`](packages/workflow-contracts) | Canonical workflow and strategy contracts |
| [`packages/action-registry`](packages/action-registry) | Network, action and protocol capabilities |
| [`packages/reference-compiler`](packages/reference-compiler) / [`reference-linter`](packages/reference-linter) | Compilation, policy validation and compatibility checks |
| [`packages/reference-executor`](packages/reference-executor) / [`reference-reconciler`](packages/reference-reconciler) | Execution coordination and evidence verification |
| [`packages/cloud-runtime`](packages/cloud-runtime) | Durable PostgreSQL state, migrations, leases and persistence |
| [`packages/developer-sdk`](packages/developer-sdk) | Typed server client and webhook verification |

**Stack:** TypeScript · Next.js · pnpm · Turborepo · PostgreSQL / Neon · Vercel · Railway · CircleCI

## Run FloFi locally

Requires the pinned **Node.js 24.21.0** and **pnpm 11.22.0** versions.

```bash
git clone https://github.com/FloFi-xyz/FloFi.git
cd FloFi
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
pnpm --filter @defi-workflow-engine/reference-dapp dev
```

Open [localhost:3000](http://127.0.0.1:3000), or [`/app`](http://127.0.0.1:3000/app) for Chat and the optional Canvas. A plain local run allows workflow authoring without a connected wallet; execution flows are off until configured. Quotes, simulation, accounts, providers, channels and execution require their documented settings. Test networks are available only on local engineering deployments (`FLOFI_NETWORK_SCOPE=ENGINEERING_TESTNETS`). Some runtime settings retain `GRYLOO_*` names for compatibility.

- [Engineering application map](docs/engineering/README.md#application-map)
- [Environment requirements](docs/deploy/ENVIRONMENT.md)
- [Cloud runtime guide](docs/deploy/CLOUD.md)

### Testing and certification

```bash
pnpm check                         # typecheck, lint, build, schema drift and unit tests
python3 scripts/governance_lite.py # repository safety checks
```

[CircleCI](docs/engineering/CI.md) is the repository's certification authority. It checks each required revision through governance, supply-chain validation, static checks, application builds, unit and PostgreSQL tests, fork and browser suites, and a final certification ledger. Browser, PostgreSQL and fork suites require additional local tooling. Follow the [CI guide](docs/engineering/CI.md) for focused checks and the evidence boundary.

## Security and authorization

- **Non-custodial:** FloFi does not ask users for private keys or recovery phrases. Wallet providers manage their applicable signing mechanisms.
- **Wallet authority:** Chat, AI, API keys, monitoring rules and MCP tools cannot independently authorize spending. The reviewed wallet authorization governs the exact action.
- **Fresh review:** Material edits, expired quotes or changed conditions require the applicable review and simulation again.
- **Fail closed:** Unsupported combinations, mismatched identities or networks, and uncertain execution outcomes stop rather than guess.
- **Traceable results:** Confirmation and reconciliation are distinguished, and evidence is never upgraded beyond its actual provenance.

Simulation is not a guarantee of price or outcome. Open-source code and passing automated tests are not a security audit. Read the [security model](docs/SECURITY_MODEL.md), [authority matrix](docs/AUTHORITY_MATRIX.md) and [evidence levels](docs/EVIDENCE_LEVELS.md). Report suspected vulnerabilities privately: [Security policy](SECURITY.md).

The review itemizes network, provider and applicable FloFi fees. The repository's platform-fee policy sets 0.80% (80 bps) of eligible independently introduced funds. Where collection is activated and can be included atomically, the fee is part of the reviewed transaction; otherwise the operation does not collect it. See the [fee policy and implementation record](docs/builds/BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001.md). Code implementation alone does not establish activation.

## Documentation

| Start here | For |
| --- | --- |
| [Product docs](https://flofi.xyz/docs) | Users learning workflows, review and wallet authorization |
| [Developer documentation](docs/developer/README.md) | API, SDK, OpenAPI and webhooks |
| [Engineering map](docs/engineering/README.md) | Architecture, ownership, application surfaces and regression contracts |
| [Product specification](docs/specs/MASTER_SPEC_V3.2.md) | Product model and intended scope |
| [DeFi intelligence](docs/engineering/DEFI-INTELLIGENCE.md) · [Position Guardian](docs/engineering/POSITION-GUARDIAN.md) | Portfolio, markets, conditions and monitoring |
| [Adding an EVM network](docs/engineering/NETWORK-ONBOARDING.md) | Profiles, certified actions and the lists decided one by one |
| [Deployment guides](docs/deploy) | Operators managing environments, credentials and runtime policy |
| [Engineering history](docs/builds/README-ENGINEERING-HISTORY.md) | Historical builds and implementation records |
| [Scope and governance](docs/SCOPE_GUARD.md) | Contribution boundaries, certification and owner approval |

## CoinGecko and Solana market intelligence

FloFi's submission for the [Superteam Trading & Financial Markets track](https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data) lets traders investigate trending pools, identify the exact token behind a pool, compare mints and carry a verified token identity into a supported Jupiter swap proposal.

<details>
<summary>December 2026 delivery history</summary>

### What was built from December 1, 2026

FloFi already had workflow authoring, Jupiter swaps, Automations and wallet authorization before December. The dates below describe additions to that product.

- **December 7** — The V2 home screen gained global market cards, chart links and a token selector preview.
- **December 10** — [#283](https://github.com/FloFi-xyz/FloFi/pull/283) added the onchain reader, discovery and research (CG-001–003), chat and exact-mint swap composition (CG-004–005), portfolio analysis, MCP reads and token monitoring (CG-006–008). CG-009 covered regression tests and fixes.
- **December 12** — [#287](https://github.com/FloFi-xyz/FloFi/pull/287) gave the web agent market tools and added rich replies.
- **December 13** — [#294](https://github.com/FloFi-xyz/FloFi/pull/294) extended market intelligence to Base, Ethereum, Arbitrum One and Robinhood Chain. [#295](https://github.com/FloFi-xyz/FloFi/pull/295) shared portfolio reads across the interface.
- **December 13** — [#299](https://github.com/FloFi-xyz/FloFi/pull/299) unified market context across the chat and the agent: "the 4th token" or "that one" resolves to the exact mint the user saw, the agent can propose a Jupiter swap only for a mint FloFi's own market tools returned, and each mint's token program is read on chain so a Token-2022 token is refused before a swap step is added, with supported next steps.
- **December 14** — [#300](https://github.com/FloFi-xyz/FloFi/pull/300) Solana swap cards on the Canvas search the verified token catalog by exact mint, without Token-2022 mints.

</details>

### How the CoinGecko API is used

The server reads trending, new and matching pools, then looks up tokens by network and address. Pool liquidity and volume describe a particular pool. Token research reports broader figures, holder concentration, history and available risk indicators. Missing indicators give no assurance of safety. Chat and [MCP](docs/deploy/MCP.md) use the same services. Token watches can check a reference price periodically. Portfolio analysis separates current holdings, price changes and the provider's optional wallet PnL. Coverage depends on the network and [API plan](docs/deploy/RELEASE-COINGECKO-MARKET-INTELLIGENCE.md). Powered by [CoinGecko API](https://www.coingecko.com/en/api).

### How Solana is used

On Solana Mainnet, a mint distinguishes tokens even when their tickers match. FloFi reads balances via RPC. For a supported swap, Jupiter supplies the quote and FloFi checks the mint and decimals and requests simulation. A price alert or quote grants no spending permission. Execution requires review and the applicable wallet signature.

### Run the market flow locally

Follow [Run FloFi locally](#run-flofi-locally) above. Before starting the dev server, run `cp -n .env.example apps/reference-dapp/.env.local` from the repository root. Set `COINGECKO_API_KEY` locally and match `COINGECKO_API_PLAN` to the key (`demo` or `pro`). Restart the server after editing. Keep secrets server-side.

Open [the app](http://127.0.0.1:3000/app), check the market cards and ask “What is trending on Solana right now?”, then “Research the first token” or “Compare 1 and 2”. Check the mint, pool coverage and retrieval time. For wallet reads, Jupiter simulation or monitoring, follow the separate [environment requirements](docs/deploy/ENVIRONMENT.md). No signature is needed for public market research.

### Historical market evidence

Public-app captures from December 13, 2026: [Solana trending pools](docs/images/solana-trending.png) and [token comparison by exact mint](docs/images/solana-comparison.png). The historical data shown was supplied by [CoinGecko API](https://www.coingecko.com/en/api) and is not a current quote.

## Contributing

FloFi welcomes focused contributions to its open-source workflow infrastructure. See the full [contribution guide](CONTRIBUTING.md). Start from the [engineering map](docs/engineering/README.md), read the [scope guard](docs/SCOPE_GUARD.md) and follow repository instructions in [AGENTS.md](AGENTS.md).

1. Search or open an issue for the problem you want to solve.
2. Create a dedicated branch from the latest `main` and make a focused change.
3. Run the relevant tests and secret-scan checks described in the engineering guide.
4. Open a pull request explaining the change, risks, tested evidence and any gaps.
5. Wait for CircleCI certification and maintainer review. Only the repository owner merges.

Preserve wallet authority, fail-closed behavior, dependency and licensing integrity, and evidence levels. Do not post private keys, credentials, wallet secrets or sensitive user data in issues or PRs. Contact the team privately before disclosing a suspected security issue.

[Report a bug or propose a feature](https://github.com/FloFi-xyz/FloFi/issues) · [Join the Discord community](https://discord.gg/36rEhdUa) · [Follow FloFi on X](https://x.com/FloFi_xyz)

## License

FloFi is multi-licensed. Workflow contracts, the action registry, the Developer SDK and eligible documentation are **Apache-2.0**; the reference app and the reference linter, compiler, executor and reconciler are **AGPL-3.0-only**. See [LICENSE](LICENSE), the [license map](docs/LICENSE_MAP.md), [NOTICE](NOTICE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The FloFi name and marks are not licensed by the source licenses; see [TRADEMARKS.md](TRADEMARKS.md).

FloFi was formerly named Gryloo. Historical records and some runtime identifiers keep that name ([brand ADR](docs/adr/ADR-0006-flofi-product-brand.md)).

<p align="center">
  <a href="https://flofi.xyz"><strong>flofi.xyz</strong></a> · Built for open, user-authorized financial workflows.
</p>
