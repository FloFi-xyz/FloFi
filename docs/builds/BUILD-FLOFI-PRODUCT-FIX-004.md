# BUILD-FLOFI-PRODUCT-FIX-004

Scope: P01 Telegram connection, P02 performance phase 2, P03 token-selector balances, P04 workflow composition and draft
creation in chat. Evidence levels: **unit/PG** (offline
tests), **local build** (loopback `next start`, unconfigured deployment), **production observation** (read-only, unauthenticated
requests to flofi.xyz). No production data, wallet or funds were touched; no Neon or Vercel log access from this environment.

## Root causes and corrections

| Item | Root cause (demonstrated in code) | Correction |
| --- | --- | --- |
| P01 opted-out chat | An `OPTED_OUT` conversation accepted a code only through Telegram's `/start auto_<code>` payload; the manual fallback `automations CODE` (and a pasted code) was ignored with no reply. A chat that sent STOP — or whose Start button carried nothing — could not reconnect. | Any code the person sends (Start payload, typed command, or the code alone) is their explicit request and reaches the existing one-time subscription path, which reactivates the chat and seals its address under the current secret. Anything else from an opted-out chat stays ignored. |
| P01 WALLET scope | A code is account-scoped only with a verified account session on the request; without one the code silently linked this wallet only. | Codes report their scope; without a session the overview says whether the wallet belongs to an account and the page states that a wallet-only code links this wallet only (never a silent downgrade). Account authority is not inferred from a wallet proof. |
| P01 status | The page re-read the link only on focus/visibility. | While a code is open the persisted link is re-read every 4 s (joining any read in flight), stopping when linked, expired or unmounted; copy, Telegram and Telegram Web links, and an explicit expired state. |
| P02 page load | ~37 server actions on a cold `/app` in production, run serially by Next.js; ~20 were deployment probes asked by separate stores, plus repeated wallet-session reads. | One `deploymentCapabilities` action (probes in parallel server-side, each through its own action and access check) answers each probe's first read on a page; simultaneous mount-time session reads share one in-flight request. The batch is an optimisation only: a probe it did not answer in time, an answer that says "unavailable" or "not ready", and every later read go to the probe's own action, so the batch can neither mark a capability available nor keep it unavailable. `editorWorkflowExecutionAvailability` depends on the wallet session and is not in the batch. |
| P03 selector | No balances in the selector. | Figures from the page's one shared portfolio answer (no request per token, row or opening), for the selector's network only; held tokens first in the single list by USD value; tiles show held tokens; re-read once after a followed run settles. |
| Browser shard 5 | `solana-mainnet-network`: the token selector opens on Base and requests provider logos before the test switches to Solana. With P02 the selector is ready sooner, the request left the page before the test's replay existed, and the network guard failed the test for a non-loopback request. Test-infrastructure defect exposed by P02 timing. | The spec installs the suite's closed logo replay before the page opens. Assertions unchanged. |
| Browser shard 7 | `canvas-automation-ux` "normal Simulate…": the test added a Swap in the mocked Supply harness, which has no simulation provider for it, and asserted the panel during a transient state. With P02 the capabilities answer sooner, the panel settles first and the assertions raced. A separate cause from shard 5, same trigger. | The test waits for the wallet and adds the action the harness simulates (Supply); the same panel assertions run against a settled panel. No timeout raised, no assertion removed. |
| P04 network question | In a multi-step request the planner trusted a step's network only when the person's words named it for that step. The agent's reading "SOL → USDC on Solana" was discarded because the sentence names only Base (for the bridge), so the chat asked "Did you mean Solana?"; the answer "Base" contradicts native SOL, so it asked again until the three-question limit ended the turn ("still cannot prepare"). The model's reading was correct; the layer that rejected it was FloFi's own grounding check. | In an agent turn a step's typed network is kept without being named only when FloFi itself derives it: it is the one network where the step's coin is native (SOL: Solana, from the network registry; ETH is native on several and establishes none), or the network where the earlier step of the same request delivers the asset this step spends. In both cases every network the person wrote must be used by some step of the request. An explicit network still wins, native SOL on Base is still refused or asked about, and any other unnamed network is asked about as before. No handler for the reported sentence. |
| P04 draft | A step without an amount could only become a question; "just build it, I will set the values" had no path, and a dependent amount ("half", "the rest") can never be stated before the earlier step settles. | The agent's tool takes a `draft` flag (set only for that request). Complete steps are committed as before; each step without an amount becomes the Canvas's existing incomplete card (action, assets and networks kept, amount empty), queued in order, at most 8, in one undoable change. A number the model typed that the person never wrote is dropped (the card's amount stays empty). A card's network is the agent's reading and stays editable on the card. Cards persist with the workflow, are filled on the Canvas or by stating the step in chat (which takes that card, never a duplicate), can be discarded one by one, and hold Simulate until none is left. No amount is invented and no placeholder is written to the workflow. |

The production event sequence of 2026-12-17 16:27–16:28 UTC (code created with WALLET scope, an event processed as
`OPTED_OUT` with a reply, the code left unconsumed) could not be replayed from here. The code paths above explain each
observation; which message the person sent was not established.

## P04 behaviour and limits

Request: "Swap my 2 SOL for USDC, bridge it to Base, buy ETH with half and supply the rest to Aave".

- Step 1 (2 SOL → USDC on Solana) is complete and is added to the workflow. Steps 2 to 4 (bridge USDC Solana → Base, USDC → ETH
  on Base, supply USDC to Aave on Base) become editable draft cards with their amount empty. The plan card in chat lists the four.
- Dynamic dependent amounts are **not supported**: FloFi has no "output of step 1", "50%" or "remainder" amount. The order and
  assets are kept; the amounts of steps 2 to 4 are set by the person. At execution a dependent step is funded with at most what the
  earlier step delivered, as before. The reply says so and promises no automatic split.
- A workflow with a draft card cannot be simulated, authorized or executed (existing incomplete-card rule). Filling a card creates
  a new revision, which retires any earlier simulation or authorization as every edit does.
- Evidence: unit and component tests over the real planner, reducer, persistence validator, chat handler and plan card, with the
  model's tool call scripted. No live-model call and no browser journey exercised P04; the model choosing `draft: true` for a given
  phrasing is prompt-guided and not certified by these tests.

## Review findings fixed before delivery

Three read-only specialist reviews (chat, workflow, security) ran on the P04/P02 changes. Fixed and covered by tests: an ungrounded
model amount reaching a later card; the first network rule being request-wide (now per step, as above); Simulate's ready-amount
shortcut ignoring waiting cards; undo after the chat fills a card losing the step; a reload dropping all cards while one was being
typed; a card for one recipient being taken by a step for another; a step stated for a card that was not first being duplicated;
no way to discard a waiting card; English action names in Portuguese replies; the shared capability answer having no age bound
(now 30 s, then each probe's own action). A second pass on the fixes found, and this build fixed: the coin rule also accepting
a bridge's destination (now only a step's own network or a bridge's source); a chat step for a later card inverting the plan (now
refused with "An earlier step of your draft still has no amount…"); a destination typed on a bridge card being lost to a chat
step; a held Delete key discarding the whole draft. A network taken from the coin is said in the reply ("Step 1 is on Solana: SOL
is that network's own coin.").

Known and not changed: when the person names a network that another step of the same request uses, FloFi cannot tell which step
they meant it for; a native-coin step is then read on the coin's network and the reply says so. A new step the chat adds that is
not one of the drafted steps may be placed on a waiting card's Canvas slot (layout only). A draft card whose asset the owner
cleared reopens with the card's default asset after a reload.

## Test changes for owner review

- `e2e/canvas-automation-ux.spec.ts`: the Simulate-panel test adds Supply instead of Swap and waits for the wallet (see shard 7).
- `e2e/solana-mainnet-network.spec.ts`: closed logo replay installed (see shard 5).
- `capability-snapshot.test.ts`, `capability-action.test.ts`: rewritten for the reworked batch (first read only, fallback to the
  probe's own action, execution availability outside the batch).

## Measurements

| Metric or area | Before | After | Conditions |
| --- | --- | --- | --- |
| Server actions opening `/app` | 36 | 18 | local build (loopback `next start`), unconfigured, no wallet, each action held 130 ms, median of 3; re-measured on the final code (`main` 4e727d1 vs this branch) |
| Last page-load action finished | 5.9 s | 3.3 s | same |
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
