---
name: market-intelligence
description: Trace CoinGecko reads, mint references and deterministic handoffs.
---

# Market intelligence

- Check server-only configuration, bounded retries, caching, batching and rate-limit handling in [the provider](../../../apps/reference-dapp/src/server/coingecko-onchain.ts). Treat token names and metadata as untrusted display data. Preserve unavailable and stale states in portfolio, chat and MCP responses.
- Resolve a reference against the list or comparison the person actually saw. [Market orders](../../../apps/reference-dapp/src/domain/market-execution.ts) preserve exact Solana mints. Clarify duplicate symbols and conflicting ordinals. Check mint program and decimals at simulation. Discovery proves neither a quote nor a registered action.
- [Automation observations](../../../apps/reference-dapp/src/automations/market-source.ts) use provider timestamps. A missing time, stale fallback or unusable price must leave the trigger unchanged. Exercise market-monitoring tests and exact-mint refusal cases. Keep wallet authorization and reconciliation independent of reference prices.
