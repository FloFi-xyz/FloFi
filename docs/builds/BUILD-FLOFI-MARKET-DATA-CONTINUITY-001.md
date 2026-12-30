# BUILD-FLOFI-MARKET-DATA-CONTINUITY-001

Base `f4072b13` (certified `main` after #410). No migration, no new network, no paid service, no hosted setting changed, no funds moved.

## P01 · CoinGecko and the Demo plan

**The licence does not allow it as FloFi runs today.** CoinGecko's support page says a Demo key cannot be used commercially and that attribution alone grants no commercial rights. Its price table lists the commercial licence as not included on Demo. FloFi charges a fee. The code now works on Demo and controls its quota, but production needs a paid plan or CoinGecko's written permission. That choice is the owner's.

The 21 endpoints the code uses, checked against CoinGecko's official Demo reference on 2026-12-30:

| Endpoint | Used for | Demo |
|---|---|---|
| `/simple/price` | home prices, BTC reference | yes |
| `/global` | market cap, dominance, Fear & Greed | yes |
| `/global/market_cap_chart` | 24h market cap line | **paid** |
| `/coins/{id}` | native coin | yes |
| `/coins/{platform}/contract/{address}` | token preview | yes |
| `/coins/{id}/market_chart` | charts, daily closes | yes |
| `/coins/{platform}/contract/{address}/market_chart` | daily closes of a token | yes |
| onchain `simple/…/token_price` | balances, token conditions | yes |
| onchain `trending_pools`, `new_pools`, `search/pools` | discovery | yes |
| onchain `tokens/{address}`, `/info`, `/pools` | research | yes |
| onchain `pools/{address}/ohlcv/…`, `/trades` | research | yes |
| onchain `pools/megafilter` | filter over a whole network | **paid** |
| onchain `tokens/{address}/ohlcv/…`, `/trades`, `/top_holders` | research | **paid** |
| onchain `wallets/{address}/pnl` | wallet PnL | **paid** |

A 22nd, onchain `/networks/{network}/pools` by volume, is new and available on Demo.

Quota control (Demo only, `server/coingecko-quota.ts`): the 10,000 calls of a month are counted once for web, API and worker, in the existing `mcp_rate_limits` table. Browsing may use 60%, paced over the month. Prices of balances and automations may use the rest, up to 9,800. If the database does not answer, prices continue and browsing is held to a small share. The market cap chart is no longer asked on Demo, where a refusal cost a call. Home cards on Demo are refreshed every 30 minutes instead of 15.

## P02 · DEX Screener

Its API terms allow commercial use, but not reselling the API or a product that mainly competes with DEX Screener. It covers the five networks FloFi reads. **Off until `FLOFI_DEXSCREENER=enabled`.**

- Used for research, discovery, search, and a balance's value in the chat's analysis, MCP, Telegram and the Dashboard when CoinGecko does not answer. Every answer, table and note names the source it came from.
- Matched by network and contract or mint. Time is that of DEX Screener's own answer. A price needs a pair with at least US$ 10,000 of liquidity. Its market cap is not shown, because it does not verify supply.
- Never used by a quote, a simulation, a Review, an automation's check or an automation wallet. The portfolio snapshot refuses it too, because rebalances, amounts written in dollars and funding plans are sized with it. So the V2 Portfolio page shows no value for a token only DEX Screener prices.

## P03 · The six paid endpoints

| Endpoint | On Demo now | What is still missing |
|---|---|---|
| megafilter | FloFi filters trending, new and most traded pools | it stays a sample and says so |
| token_ohlcv | the chart of the most liquid pool (already existed) | one pool, not all |
| token_trades | trades of the most liquid pool (already existed) | one pool, not all |
| top_holders | Solana: owners of the 20 largest accounts, read from the chain | **EVM: no free authorized source.** Exchanges and pools are not labelled |
| wallet_pnl | the price movement of current balances (already existed) | **no free source of realized PnL** |
| global/market_cap_chart | BTC dominance (already existed) | **no free source of total market cap history** |

Nothing is estimated in place of these gaps. Solana holders need a dedicated `GRYLOO_SOLANA_RPC_URL`, because the public endpoint refused that read (429).

## P04 · KAN-161

**Cause.** For Base ETH or WETH to Arbitrum WETH, Relay's order commits two refunds: native ETH on Base, and native ETH on Arbitrum, both to the owner. Relay's documentation says refunds are paid in the currencies its solvers hold. FloFi required the second one in WETH and refused the order. `refundOnOrigin` is officially deprecated in Relay's v2 and v3 schemas, and FloFi does not send it.

**Second cause, found in review.** Relay often delivers WETH through its router: the solver sends ETH and the router wraps it. A real fill of this kind on Arbitrum was read from the chain. FloFi's delivery check knew only direct token payments. The bridge would have arrived and stayed "not verified", and the Aave step would never have opened.

**Correction.** A destination refund may be in that network's native coin only when the output is its pinned wrapped coin. Recipient, networks, the source refund, amount, limit, fees and recovery are checked as before. A refund currency that changes between Review and signature is a material change. The Review says such a refund may arrive as ETH and does not fund the next step. #410's preflight is unchanged. A router delivery is proven only when all of these hold: the order's solver or a registered executor sent it, to Relay's pinned router, with this order's id as the last word; the token is the network's pinned WETH; every unit came from the router and is covered by the ETH of the same transaction. A router fill of any other shape waits and is never called a divergence.

**Evidence, live and read-only** (synthetic owner, 0.00004, 2026-12-30 19:19 UTC):

| From Base | Relay before | Relay now | Minimum on Arbitrum |
|---|---|---|---|
| ETH | refused | EXECUTABLE, recommended | 0.0000223505 WETH |
| WETH | refused | EXECUTABLE, recommended | 0.0000222534 WETH |

The ticket supplies 0.000015 WETH. Mayan had no route at this size. LI.FI and Across were indicative only and are not offered as executable. Relay's cost is high at this size: about 44% of the amount.

**Tests.** Both complete Relay answers are recorded and verified. Both journeys run from the finished swap (the ticket's amounts) through the bridge to the Aave Review, on mocked chains, with a direct and with a router delivery. The real router delivery is replayed with its identifiers substituted. After a reload, finished steps are proven from their records and not sent again. A refund in ETH on Arbitrum is verified on chain, keeps the swap and does not release the next step.

**Not proven:** a real signed bridge. A refund paid in ETH by a Relay executor other than the order's solver is still not recognized (it already was so for source refunds): it stays pending, never wrong. Arbitrum has only that solver. KAN-161 was not changed in Jira.

**Relay deadline.** FloFi uses quote v2, which Relay deprecated on 2026-11-25. Limits for requests without a key get lower from 2027-01-09, and v2 ends on **2027-02-23**. v3 requires a key and has another shape, so it could not be proven here. It needs its own build before that date.

## P05 · Privacy

`/privacy` (PT and EN) has "Scheduled payments on Solana": signed payments are kept encrypted until due, and the plan until its deposits are recovered and for 90 days after. A test ties the 90 days to `KEPT_DAYS`. No change to UX, permissions or the Solana architecture. The version date is now 30 December 2026.

## Review

One round: flofi-workflow, flofi-bridge and flofi-protocol-integrations. Confirmed and fixed: the router delivery above; DEX Screener prices reaching amounts; a browsing refusal that paused the Ether price for 15 minutes; an empty second source read as "no price"; the month's count lost when an instance ended; and wrong credits in several texts. Not changed: an order with both a WETH and an ETH refund on the destination, a shape Relay has not been seen to send.

## Not checked here

- The shared monthly count on PostgreSQL has its own suite, which ran only in CI: this machine has no PostgreSQL server.
- No Demo key was used. `getTokenLargestAccounts` was not verified on the deployment's own RPC.
- DEX Screener was read live once, without a key. No CI job calls it.

## After merge, by the owner

Nothing turns on by itself. Without these steps FloFi keeps today's sources.

1. **CoinGecko plan.** Keep `COINGECKO_API_PLAN=pro` with the current key, unless CoinGecko authorizes Demo in writing. Then set the same Demo key and `COINGECKO_API_PLAN=demo` on Vercel, `flofi-api` and `flofi-worker` together.
2. **DEX Screener (optional).** `FLOFI_DEXSCREENER=enabled` on Vercel.
3. **Solana holders (only without a paid CoinGecko plan).** `GRYLOO_SOLANA_RPC_URL` on Vercel must be a dedicated endpoint that answers `getTokenLargestAccounts`.
4. **Relay.** Create a key and set `RELAY_API_KEY` on Vercel, `flofi-api` and `flofi-worker`, before 2027-01-09. Schedule the v3 build before 2027-02-23.
5. **KAN-161.** Repeat both flows with your own wallet and small amounts, then close the ticket.
6. **Scheduled Solana payments.** Once the notice is deployed, continue with `docs/deploy/SCHEDULED-PAYMENTS.md`, step 5.
