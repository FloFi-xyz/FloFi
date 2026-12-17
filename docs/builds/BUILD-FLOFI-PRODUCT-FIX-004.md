# BUILD-FLOFI-PRODUCT-FIX-004

Scope: P01 Telegram connection, P02 performance phase 2, P03 token-selector balances. Evidence levels: **unit/PG** (offline
tests), **local build** (loopback `next start`, unconfigured deployment), **production observation** (read-only, unauthenticated
requests to flofi.xyz). No production data, wallet or funds were touched; no Neon or Vercel log access from this environment.

## Root causes and corrections

| Item | Root cause (demonstrated in code) | Correction |
| --- | --- | --- |
| P01 opted-out chat | An `OPTED_OUT` conversation accepted a code only through Telegram's `/start auto_<code>` payload; the manual fallback `automations CODE` (and a pasted code) was ignored with no reply. A chat that sent STOP — or whose Start button carried nothing — could not reconnect. | Any code the person sends (Start payload, typed command, or the code alone) is their explicit request and reaches the existing one-time subscription path, which reactivates the chat and seals its address under the current secret. Anything else from an opted-out chat stays ignored. |
| P01 WALLET scope | A code is account-scoped only with a verified account session on the request; without one the code silently linked this wallet only. | Codes report their scope; without a session the overview says whether the wallet belongs to an account and the page states that a wallet-only code links this wallet only (never a silent downgrade). Account authority is not inferred from a wallet proof. |
| P01 status | The page re-read the link only on focus/visibility. | While a code is open the persisted link is re-read every 4 s (joining any read in flight), stopping when linked, expired or unmounted; copy, Telegram and Telegram Web links, and an explicit expired state. |
| P02 page load | ~37 server actions on a cold `/app` in production, run serially by Next.js; ~20 were deployment probes asked by separate stores, plus repeated wallet-session reads. | One `deploymentCapabilities` action (probes in parallel server-side, each through its own action and access check) shared by every store; simultaneous mount-time session reads share one in-flight request. |
| P03 selector | No balances in the selector. | Figures from the page's one shared portfolio answer (no request per token, row or opening), for the selector's network only; held tokens first in the single list by USD value; tiles show held tokens; re-read once after a followed run settles. |

The production event sequence of 2026-12-17 16:27–16:28 UTC (code created with WALLET scope, an event processed as
`OPTED_OUT` with a reply, the code left unconsumed) could not be replayed from here. The code paths above explain each
observation; which message the person sent was not established.

## Measurements

| Metric or area | Before | After | Conditions |
| --- | --- | --- | --- |
| Server actions opening `/app` | 36 | 17 | local build, unconfigured, 130 ms injected per action, median of 3 |
| Last page-load action finished | 5.9 s | 3.2 s | same |
| Server actions opening `/app` (production) | 37 | not measured (not deployed) | production, unauthenticated |
| Internal navigation `/app` → Automations / Saved plans / Dashboard | 163–254 ms, 0–1 actions | 64–71 ms, 0–1 actions locally | production (#325) vs local; not comparable environments |
| Token selector opening | — | no additional request (shared answer; one background re-read if older than 60 s) | unit |

Not measured: authenticated routes, chat reopening, Neon/RPC latency, field LCP/INP/CLS percentiles.

## Browser certification: tests that relied on the slow page-load waterfall

Two browser profiles passed on `main` only because a deployment answer arrived after their assertion, queued behind ~37 serial server
actions (verified from the `main` trace: the assertion passed at 6.9 s, the `publicSwapAvailability` answer arrived at 7.4 s). With the
answers now arriving at once:

- `canvas-automation-ux` "normal Simulate…" authored a Base Sepolia swap, which that profile does not serve; once the real answer arrives
  the panel correctly says "Simulation unavailable". The test now authors a step the profile serves (its MOCKED supply harness); every
  assertion is unchanged.
- `solana-mainnet-network` (Orca): the token picker opens on the default network before Solana is chosen; its catalog now loads in time and
  the rows request provider logos, which this spec now answers with the existing closed loopback replay (`replayProviderLogos`), as the
  other catalog specs do. The network guard is unchanged.

## Residual findings (not implemented)

- Engineering harness probes (`compositionInfo`, `modeBInfo`, `liquidityStatus`, `modeAStatus`, `bridgeInfo`) and `cowInfo` (takes the
  workflow) still run as their own actions; they return run lists when their harness is enabled, so they were left out of the
  deployment snapshot.
- The 2.3 MB shared client bundle on `/app` was not split.

## Production configuration

None. No migration, secret, bot, model, provider, infrastructure or paid-service change.
