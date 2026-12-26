# FloFi changelog

This log covers selected merges on `main` and tagged versions. A merge alone
does not establish deployment, feature availability or live execution.

## Unreleased

### 2026-12-26

- The chat can test a recurring purchase against historical prices and propose
  the strategy it tested ([#376](https://github.com/FloFi-xyz/FloFi/pull/376)).
- The assistant can search published documentation and cite its sources
  ([#374](https://github.com/FloFi-xyz/FloFi/pull/374)).
- Infrastructure changes covered database transport verification, preview builds
  and polling ([#375](https://github.com/FloFi-xyz/FloFi/pull/375)).

### 2026-12-23 to 2026-12-25

- Added Position Guardians for monitoring positions
  ([#362](https://github.com/FloFi-xyz/FloFi/pull/362)) and updated the
  automation lifecycle ([#370](https://github.com/FloFi-xyz/FloFi/pull/370)).
- Separated interpretation of chat requests from FloFi's validation of proposed
  actions ([#365](https://github.com/FloFi-xyz/FloFi/pull/365)).
- Updated native Bitcoin wallet support, batching, fees and recovery
  ([#368](https://github.com/FloFi-xyz/FloFi/pull/368)).

### 2026-12-14

- Improved Solana token search, workspace navigation and reopening recent
  conversations ([#300](https://github.com/FloFi-xyz/FloFi/pull/300)).

## [v2.2.0](https://github.com/FloFi-xyz/FloFi/releases/tag/v2.2.0) — 2026-12-10

- Added CoinGecko market discovery, token research and comparisons, portfolio
  insights and market monitoring ([#283](https://github.com/FloFi-xyz/FloFi/pull/283)).

## [v2.1.0](https://github.com/FloFi-xyz/FloFi/releases/tag/v2.1.0) — 2026-12-09

- Updated transfers, MCP approvals and chat confirmations.
- Integrated Jupiter Perps and reconciliation changes. Fixed wallet switching,
  Canvas and conversation continuity, and included security hardening.
  [Compare v2.0.0 with v2.1.0](https://github.com/FloFi-xyz/FloFi/compare/v2.0.0...v2.1.0).

## [v2.0.0](https://github.com/FloFi-xyz/FloFi/releases/tag/v2.0.0) — 2026-12-07

- Made V2 the application at `/app`, with chat as the entry point, an optional
  visual workflow editor and updated navigation and conversation history
  ([#274](https://github.com/FloFi-xyz/FloFi/pull/274)).
