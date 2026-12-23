---
name: automations
description: Review schedules, observation freshness, gated swap proposals and durable occurrences.
---

# Automation review

- Trace the rule version and owner through [slot computation](../../../apps/reference-dapp/src/automations/schedule.ts), fenced claims, replacement, cancellation and approval. Use an injected clock. A slot uses its logical local date and time in the selected IANA zone. An overlap uses the earlier instant and a gap shifts forward. Check grace and duplicate delivery with schedule and scheduler PostgreSQL tests.
- [Price observations](../../../apps/reference-dapp/src/automations/price-source.ts) use configured Chainlink feeds on Base. Check chain, description, decimals, answer and freshness independently of the swap network. Exercise missing and stale readings. Use [market intelligence](../market-intelligence/SKILL.md) for CoinGecko token watches.
- Inspect [route definitions](../../../apps/reference-dapp/src/automations/assets.ts) and deployment gates together. Base, Ethereum and Arbitrum One use USDC/WETH, Robinhood Chain uses USDG/WETH, and Solana uses USDC/SOL. Any other token is bought or triggered only by exact network and address, through its official EVM catalog entry or its classic SPL mint, and recurring rules only buy it. A BTC observation grants no BTC swap. Keep test networks separate.
- A watch reports an observation without a swap. A CONFIRM_EACH_TIME swap proposal needs current owner approval and the normal simulation and wallet flow. Verify owner isolation, missed slots and durable recovery in multichain.pg.test.ts and scheduler.pg.test.ts. Retired delegated rules grant no new authority.
- A Guardian is a rule with `definition.guardian` that watches each position or asset by itself. Read [the guide](../../../docs/engineering/POSITION-GUARDIAN.md) first. Check in [the evaluator](../../../apps/reference-dapp/src/automations/guardian-evaluator.ts) that an unknown reading changes nothing, that one target never silences another and that the state fits 1,024 bytes. A prepared workflow is built when its owner opens it. No figure or target reaches a model, a log or a chat without the portfolio consent.
