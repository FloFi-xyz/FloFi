# BUILD-FLOFI-PRODUCT-FIX-003

Scope: P01–P06 from production feedback, plus the two red CI runs (main after PR #323, PR #324).
Evidence levels are stated per item: **unit/PG** (offline tests), **local build** (loopback `next start`),
**production observation** (read-only, unauthenticated requests to flofi.xyz). Nothing here was executed
against production data, wallets or funds.

## Root causes and corrections

| Item | Root cause (demonstrated) | Correction |
| --- | --- | --- |
| CI main #323 (browser-8) | `editor-single-card.spec.ts` clicked "Load workflow progress" while the panel was already loading the run; the button detached and the click waited out the 240 s test timeout. | A click that cannot land is accepted only when the button is gone; a button still offered still fails. |
| CI PR #324 (unit) | `robinhood-transfer-store.test.tsx` read the recovered record after a fixed number of event-loop turns; recovery had not finished on a loaded runner. | Waits for the recovered record itself. |
| P01 Telegram disconnect | The Automations overview shows a wallet the link of the account that **holds** the wallet (`targetsOf`), with or without that account's session. `telegramUnlink` ended only the **session** account's link, and the page ignored `{ unlinked: false }`: with a lapsed or absent account session the page said "Telegram desconectado" while the persisted account link stayed, Disconnect remained and no new code could be issued. | Unlink also ends the holder account's link when no other account is signed in (never another account's link; `HELD_WALLETS` already excludes addresses two accounts claim) and returns the canonical `linked` state. The page reports what the server confirmed and refreshes. Reconnection after the channel-secret rotation uses the existing code flow: a fresh chat message seals the address under the current key (PG test). |
| P02 Processing text | Static text. | CSS-only highlight on the same line (`background-position` only), theme tokens, static under reduced motion / forced colours. |
| P03 "de1 usdc" | The deterministic amount grounding (`numbersIn` → `groundedAmount`) ignored any digit glued to a preceding letter, so the agent's correct amount 1 was "not found in your message" → clarification. Before: `O Flofi não encontrou o valor 1 na sua mensagem`; after: proposal. | A number glued after an ordinary word (≥2 letters) is read; never after an all-caps ticker, a lone version/layer letter, or an asset/protocol/network name (`usdc2`, `aave3`, `uniswapv3`). Invented amounts are still refused. No phrase grammar; model and provider unchanged. |
| P04 Amount shortcuts | Balance resolution verified correct: a zero is READY only when the network and every listed token were read for the signing wallet; a failed read is "could not be read". A verified zero disabled all four buttons with no reason. | The note names the wallet read, says it holds none of the asset on that network, and that an amount can still be typed. |
| P05 COPILOT_TIMEOUT | The provider request (Anthropic and OpenAI transports) had one `AbortSignal.timeout(timeoutMs)` (20 s default) that also covered the **streamed** body, so a healthy agent round still streaming after 20 s was aborted. | Bound by progress: wait for the response, then silence between chunks (same `timeoutMs`), under a 110 s hard total; the 90 s turn deadline is unchanged. One retry of a round that failed before any output (timeout/unreachable) when ≥20 s of the turn remain; never after visible text, cancellation, refusal, billing or rate limit. Failed turns offer **Send again** (resends the kept message). Telemetry adds `providerRetries`. |
| P06 Page-load waterfall | ~60 server actions on a cold `/app` load in production, executed one at a time by Next.js (~130 ms each: flight-access check on PostgreSQL plus the API flow mode on Railway). The router store probed 13 networks one by one; the liquidity and position stores each probed 4 catalog networks' mode and info. | `crossChainRouterModes` and `catalogLiquidityCapabilities` answer every network in one action (parallel server-side); `probeOnce` shares identical probes across stores/mounts and reuses enabled answers for the page. `off`, failures and refusals are never reused. |

Runtime configuration precedence (P03/P05): live Copilot requests use the active `admin_settings_versions`
row when platform state exists and `FLOFI_COPILOT_RUNTIME_CONFIG` is not `disabled`
(`server/copilot-runtime.ts`); the environment's OpenAI model is only the bootstrap. This is why production
metrics show `claude-sonnet-5-5` despite the Vercel variable. No model or provider was changed.

## Measurements

| Area | Before | After | Change | Evidence | Remaining bottleneck |
| --- | --- | --- | --- | --- | --- |
| `/app` page-load server actions | 55 actions, last done at 8.8 s | 36 actions, last done at 5.9 s | −35 % actions, −33 % time | local build, 130 ms injected per action, median of 3 | ~25 single capability probes still serial (see residuals) |
| `/app` production cold load | ~60 actions, network idle ≈ 10–11 s, LCP 1.9 s, CLS 0.054, 2.3 MB JS | not measured (not deployed) | expected ≥ 27 fewer actions (router 13→1, catalog 16→1) | production observation, unauthenticated | JS bundle size; remaining probes |
| Production TTFB (warm) | `/` 0.28 s, `/app` 0.35 s | — | — | production observation | Authenticated routes not measurable from here |
| Agent round streaming > 20 s | aborted (COPILOT_TIMEOUT) | completes while progressing | defect removed | unit (paced streams) | Provider latency itself |

Not measured (no credentials or access from this environment, by design): authenticated routes, Neon query
statistics, Vercel/Railway telemetry, real provider time to first token, field LCP/INP percentiles. No field
percentile is claimed.

## Review notes (flofi-security, low findings addressed or recorded)

- P01 authority: without an account session, a proven wallet ends the link of the account that verifiably holds it, which stops
  notifications for every wallet that account holds (never funds; undone by linking again). The holder is now resolved and deleted in
  one statement (`unlinkHolderAccount`), so a wallet moving between accounts meanwhile cannot end the previous holder's link. An address
  two accounts claim ends nothing account-level (PG test).
- P05 budget: the single retry is one extra provider request per turn that is not charged to `allowRequest`; it happens only after a
  provider timeout or outage and its billing record is kept.

## Residual findings (not implemented, outside this build)

- About 25 single deployment probes (`*Info`, availability, status) remain serial on page load; one
  capability snapshot action would remove most of the remaining ~3 s (local, 130 ms/action).
- The 2.3 MB client JavaScript on `/app` is shared by every route; route-level code splitting of the
  provider tower was not attempted here.
- The chat amount shortcuts read the shared portfolio (all networks of the wallet) to use one asset on one
  network; a single-asset balance read would be lighter.

## Production configuration

None. No migration, secret, model, provider, infrastructure or paid-service change.
