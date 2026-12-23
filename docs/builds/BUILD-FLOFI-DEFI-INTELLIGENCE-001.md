# BUILD-FLOFI-DEFI-INTELLIGENCE-001: implementation report

Branch `build/flofi-defi-intelligence-001`, from `origin/main` `c9af3207` (PR 360). Architecture, contracts, limits and configuration:
[DEFI-INTELLIGENCE.md](../engineering/DEFI-INTELLIGENCE.md). Certification is CircleCI's, on the commit of the pull request.

## 1. Why the chat refused to show a portfolio

Three causes had to meet. The web's phrase matcher missed most ways to ask (28 of 169, while Telegram's own matcher recognised 153). What it
missed went to a model that had no portfolio tool on the web. The prompt told that model to say FloFi cannot show what no tool returns, and
it did, on both providers. Earlier fixes added phrases to one of the two matchers, so the refusal came back.

What changed: one classifier for the web and Telegram; a tool that lets the model ask FloFi to show the report and gives it no figure; and a
check after the model that puts the report in place of a refusal. Regression tests: `domain/portfolio-intent.test.ts`,
`domain/portfolio-conversation.test.ts`, `components/copilot-ai-portfolio.test.ts` (OpenAI and Anthropic, on captured requests).

## 2. What was built

| Workstream | Delivered | Not delivered, and why |
| --- | --- | --- |
| A. Portfolio | One snapshot for the chat, the Portfolio page, Telegram and MCP: gross, net, debt, wallet, DeFi, allocation, coverage and what has no price, in exact cents. Tokens outside the catalog. Follow-ups, restored chats, account switch | Private (Cloak) balances are not in the snapshot: they stay in the person's unlocked browser. Reward amounts: no source states them |
| B. Yields | On chain rates of Aave V3, Kamino Lend and Jupiter Lend. DefiLlama client, **off**. Discovery, comparison, one market, history, own assets against the markets, a deposit through the existing compiler. Chat, Telegram, MCP | With the provider off there is no history and no market of other protocols. Switching cost is said to be unknown unless each part was verified |
| C. Conditions | AND, OR, NOT, groups, time windows, sustained time. Editor, plain language in the chat, values now, evidence of each check, Telegram link | Volatility, reward amounts and "position in range": no reliable source, so they are not offered. Automatic execution of an expression: never |

## 3. What was reused

The automations worker, scheduler, tables, notifications, limits and history; the action registry, compiler, simulation, review and signing
path; the portfolio, lending and position readers; CoinGecko and Chainlink; the MCP server, Channel Core and the Copilot's tool dispatch; the
public request limits; the V2 components and themes. No new dependency, service, table or migration.

## 4. Requests to providers

| Read | Budget |
| --- | --- |
| Portfolio | at most 6 wallets, 20 s of reads and about 10 s of prices, two at once per process. Kept 30 s when whole, 5 s when not. Dropped after a settled transaction |
| Tokens outside the catalog | up to 180 per network, one indexed list through Alchemy, then on chain |
| Yields on chain | the existing lending reads and their caches, shared by every surface |
| DefiLlama (off) | one list an hour per process, one chart per market an hour, circuit breaker and `Retry-After` |
| Conditions | rules that watch the same thing share one read for 30 s |

## 5. CI

The specs added here run in existing profiles (`default-product-2`, `automations`, `chat-automations`, `market-intelligence`). No job was
added. The type check of the app was at its 4 GB limit before this build, so the build and type check now have 5 GB.

## 6. Interface corrections asked for by the owner during the build

Explanatory notes were removed from the portfolio, the chat and the Send settings: figures and short labels only. A partial total keeps its
"Partial" mark, with the reason on hover and for screen readers. Pages wait in silence for up to 4 seconds and draw their answer once
(`appv2/waiting.tsx`, checked by `e2e/quiet-loading.spec.ts`).

## 7. Not verified

No live provider, live RPC or real model was used in tests. Nothing was signed or sent on mainnet.
