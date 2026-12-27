# FloFi Automations — operator guide (BUILD-AUTOMATION-001)

The default mode is **automated evaluation and owner-confirmed execution** (`CONFIRM_EACH_TIME`). FloFi evaluates the schedules and
deterministic price conditions an owner configures; when one holds, it records one occurrence and asks the owner. The owner then uses
FloFi's existing path: `/approve` → wallet proof → re-composed strategy (same workflow hash) → fresh simulation → Strategy Manifest
Review → explicit approval → the owner's own wallet signature → execution → reconciliation → evidence.

The scheduler, price source and notifications carry no signing authority. Section 8 covers the optional automation wallet. Only its executor may request a signature under the policy the owner granted. See [the plan](../builds/BUILD-AUTOMATION-001-PLAN.md) and
[the report](../builds/BUILD-AUTOMATION-001-REPORT.md).

## 1. What runs where

**Standard production — FloFi's existing topology, unchanged:** Vercel frontend/BFF → Railway API → Neon PostgreSQL, plus the Railway
worker. Automations need no embedded web runtime, no cron, no Vercel Pro and no new service. Since PR #71 (BUILD-PLATFORM-STATE-001)
Vercel may also hold the pooled Neon `DATABASE_URL` for durable platform state (MCP, Developer, Channels, the shared approval store);
`API_BASE_URL` still selects the remote runtime, and automations stay on the API: Vercel holds no automation variable and reads no
automation state itself.

| Piece | Where (production) | Notes |
| --- | --- | --- |
| Workspace `/app/automations` and its server actions | Vercel (BFF) | every action re-verifies the owner's HttpOnly wallet session, then forwards the operation to the API with the API bearer and the verified owner in the server-to-server `x-flofi-workflow-owner` header — the saved-workflow convention |
| Automation CRUD/state: `POST /v1/automations/:method` | Railway API (`main.ts api`) | overview, create, pause/resume/archive, rebind, replace (schedule change, §4), history, open, dismiss, watch Buy/Sell, Telegram link/unlink — every query scoped to the owner header; another owner's id answers NOT FOUND; `create` and `replace` are idempotency-keyed |
| `/approve` for automation links: `POST /v1/approvals/:method` | Vercel `/approve` → Railway API | view / claim / apply / share on the SHARED approval model (same platform functions, same handoff store), with the wallets the browser proved in `x-flofi-wallet-principals`; other link kinds are unchanged. PR #72's recovery of an APPLIED proposal by its id (`resume`) is tried on Vercel's own surface first and, on the remote runtime, then on the API — for its proven claimant only, reissuing nothing |
| Scheduler | Railway worker (`main.ts worker`) | its sweep (every 60 s) discovers due rules, expires, syncs approvals and applies retention; its claim loop runs `automation.evaluate` (the same handlers, work items and leases as the dispatch) |
| State | Neon/PostgreSQL, migration `0010_automations` | rules, occurrences, history, Telegram links; approvals in the shared `mcp_handoffs` |
| Telegram notifications | Channel Core | enabled in production (§5): the API decides availability and mints link codes, the worker delivers, the bot's webhook on Vercel consumes `automations <CODE>`; one bot (`@FloFiAppBot`), one Channel Core |

Authority does not move: the API does CRUD/state and mints no-authority approval links on the shared model; the worker only
evaluates; neither can sign, submit, run a flow or skip the owner's fresh simulation, Strategy Manifest Review or wallet signature
(the worker's flow services stay observe-only, `WORKER_SUBMISSION_FORBIDDEN`). The routes and the worker's automation handlers load
only where `FLOFI_AUTOMATIONS=enabled` is set; otherwise the API and the worker are unchanged.

### Scheduler topology (choose by deployment)

| Deployment | Scheduler | Needs |
| --- | --- | --- |
| **Standard production** (Vercel BFF → Railway API → Neon + Railway worker) | the worker's 60 s sweep | `FLOFI_AUTOMATIONS=enabled` on the API and the worker (§2); **no cron, no Vercel Pro, no external scheduler** |
| An embedded web runtime with a Railway worker on the same `DATABASE_URL` and `TENANT_ID` | the worker's 60 s sweep | as above, with the web deployment holding the automation configuration instead of the API |
| An embedded web runtime without a worker (every Preview — no worker serves a Preview's `pv-…` tenant, except a declared Railway Staging worker for its own branch's tenant (§2), and Vercel Cron never runs for Previews) | optional: an external scheduler calling `GET /api/automations/dispatch` each minute with the bearer | `FLOFI_AUTOMATION_DISPATCH_TOKEN_SHA256` on the web deployment |

`/api/automations/dispatch` (embedded web runtime only) stays an **optional alternative trigger** — Previews, a deployment without a
worker, recovery or a manual pass — never the production scheduler. The worker and the dispatch may run at once: every step is
idempotent and they still produce exactly one occurrence per trigger event. Without any scheduler nothing is evaluated or proposed (fail
closed).

## 2. Setup (standard production)

1. Migrate: the deploy step (`node apps/reference-dapp/backend/main.ts migrate`) applies `0010_automations`. Nothing serves
   automations until it is applied (`AUTOMATION_SCHEMA_NOT_INSTALLED`).
2. **Railway API** (all server-only; see [ENVIRONMENT.md §5f](ENVIRONMENT.md)):
   - `FLOFI_AUTOMATIONS=enabled`, `FLOFI_AUTOMATION_SECRET` (`openssl rand -hex 32`, dedicated; keys the approval links and Telegram
     link codes), `FLOFI_PUBLIC_ORIGIN` = the Vercel origin (approval and notification links point there).
   - Prices (optional): `FLOFI_AUTOMATION_PRICE_SOURCE=chainlink`, `FLOFI_AUTOMATION_CHAINLINK_FEEDS=ETH=0x…,BTC=0x…,SOL=0x…` with the
     **Base mainnet** USD proxy addresses copied from [data.chain.link](https://data.chain.link) (FloFi verifies chain 8453, the
     feed's `description()` and `decimals()` before trusting any answer, so a wrong address fails closed with `PRICE_FEED_MISMATCH`),
     and a keyed `FLOFI_AUTOMATION_CHAINLINK_RPC_URL` (or `GRYLOO_BASE_RPC_URL`). The API only reads which assets are observable (it
     reads a price only when a token rule is created: a token CoinGecko has no price for is refused, `PRICE_NOT_STATED`; 30 checks an hour per owner); without a price source, price triggers and daily watches cannot be created (`PRICE_ASSET_NOT_OBSERVABLE`)
     and scheduled DCAs still work.
   - `FLOFI_AUTOMATION_HANDOFF_MAINNET_NETWORKS` lists the mainnet networks whose proposals FloFi may hand to their owner; it is empty by
     default (`MAINNET_HANDOFF_DISABLED_BY_POLICY`), and listing a network is an owner decision (§7). The swap flows an automation proposes
     must also be enabled on the API as for any proposal. BUILD-AUTOMATION-BITCOIN-SOLANA-001: adding `bitcoin` to the list admits native
     BTC automations through Relay. A purchase needs its funding network and `bitcoin`; a sale needs `bitcoin`, its destination network,
     `GRYLOO_BITCOIN_ORIGIN_BRIDGE` and the seller's verified Bitcoin wallet linked to the same FloFi account. `FLOFI_HANDOFF_BITCOIN=disabled`
     still closes both.
   - Its log says `automation.api_enabled` at start only when the configuration is valid. Registered routes with an invalid configuration
     log `automation.api_unavailable` (`error_code`, `reason` = the variable) and answer `availability` and every operation with the closed
     code; a load failure logs `automation.api_disabled`. Every other route keeps serving.
   - **Railway Staging** (V2-QA-017): a Railway environment is production unless it says otherwise, and production accepts only
     `https://flofi.xyz`. A Staging API and worker set `FLOFI_DEPLOYMENT_ENVIRONMENT=staging`, `TENANT_ID` = the tenant of the Vercel branch
     they serve (`pv-staging-e919a753` for `staging`) and `FLOFI_PUBLIC_ORIGIN` = that branch's exact `https://` origin (never `flofi.xyz` or
     a subdomain). Keep the tenant the Staging already runs under (changing it would strand that tenant's open runs); its `tenants` row is
     created by the Vercel side. Nothing else changes: see [ENVIRONMENT.md §1](ENVIRONMENT.md).
3. **Railway worker** (same `DATABASE_URL` and `TENANT_ID` as the API, and on Staging the same `FLOFI_DEPLOYMENT_ENVIRONMENT`):
   `FLOFI_AUTOMATIONS=enabled`, `FLOFI_PUBLIC_ORIGIN` and the same price variables. It needs **no** `FLOFI_AUTOMATION_SECRET` and no dispatch token (it mints no approval and serves no route).
   Its log says `automation.worker_enabled` (kinds, `telegram`); an invalid value logs `automation.worker_disabled` with a closed code
   and leaves reconciliation running. Resolution: about a minute.
4. **Vercel**: nothing new — the existing `API_BASE_URL` and `API_AUTH_TOKEN` carry the workspace and automation approval links to the
   API. No automation variable, database URL or cron is needed on Vercel in this topology.
5. Check: the workspace shows the Automations form for a proven wallet (`/v1/automations/availability` answers `enabled: true`), and
   the worker logs `automation.evaluated` as rules come due.

(For an embedded web runtime, the web deployment holds the API's variables above and, if it has no worker, the optional dispatch:
`FLOFI_AUTOMATION_DISPATCH_TOKEN_SHA256` = `sha256(CRON_SECRET)` and a scheduler calling `GET /api/automations/dispatch` with
`Authorization: Bearer $CRON_SECRET`; `GET /api/automations/health` with the bearer answers its readiness.)

## 3. What an owner can create

| Kind | Example | Action |
| --- | --- | --- |
| Recurring buy | Every Monday 09:00 Europe/Lisbon | a bound swap (USDC → ETH on Base, USDC → any token with a route, …) proposed each time, or from a saved single-swap workflow |
| Price trigger | If ETH falls below $3,000 / BTC falls 5 % from $100,000 / any token by its exact address | a bound swap of the observed asset, or "notify me only" |
| Several conditions | If ETH is below $3,000 AND the Aave USDC rate on Base stays above 5 % for 2 hours, or NOT (health factor below 1.5) | a bound swap, or "notify me only" |
| Repeated operation or workflow | Every 5th of the month: 25 USDC to a payee; every two weeks: supply on Kamino, then swap | the whole plan, one step at a time, each signed by the owner. On a schedule or on a condition |
| Daily watch | Every day 09:00, check BTC / ETH / SOL or other tokens (3 in all) | a report only; Ignore, or Buy / Sell of a listed asset (below) |

**Daily watch Buy / Sell is the owner's own new trade, not automation execution.** A watch has no action and no limits. Buy / Sell
puts FloFi's ordinary authoring proposal for the amount the owner types into the owner's Build draft — exactly as if they had composed
it in Build — and closes the report (*You started your own buy/sell in Build*). It is not an automation proposal, no `AUTOMATION_RULE`
approval is created, and automation limits do not apply to it; the owner applies it, simulates, reviews and signs it like any other
workflow. Likewise, after the owner adds an automation proposal to their workflow, any edit they make there is their own workflow:
automation limits bound what FloFi proposes, not what the owner later chooses to sign.

**A repeated operation or workflow** (BUILD-FLOFI-AUTOMATION-COMPLETE-001) is a plan FloFi already makes by hand: transfer, batch payment, bridge, swap, supply, withdraw, borrow and repay on Aave V3,
Kamino Lend and Jupiter Lend, adding liquidity, or up to eight of these in one sequence. It is written with the ordinary cards or in the chat, bound by value, and repeated whole with the same market, asset,
amount, network and recipient. Each occurrence is one approval and one workflow run, with its own identity: two alike months are never taken for one another. A step that ran is never offered again.
Refused before anything is saved, with the step it is about: a native Bitcoin payment, a transfer without a recipient, a deposit or loan for another wallet, a lending composition, and an operation this
deployment does not run. Removing liquidity and collecting fees need the position as it is then, so they stay with the Position Guardian. It needs what approvals of several steps already need:
`FLOFI_WORKFLOW_RUNS=enabled`, the network in `FLOFI_AUTOMATION_HANDOFF_MAINNET_NETWORKS` and, for a plan of one step, migrations 0032 and 0033 (`WORKFLOW_RUN_SINGLE_STEP_NOT_ENABLED` without them).

**Any token.** Besides ETH, BTC and SOL (Chainlink), a rule may name any token with CoinGecko market data on Solana, Base, Ethereum,
Arbitrum One or Robinhood Chain, found by name, symbol, contract address or mint on the Automations page, in the chat and in the Canvas
card. The rule stores its network, address and decimals; a name or symbol that several tokens share is asked about, never guessed. Watching
needs `COINGECKO_API_KEY` on the API and the worker, and no wallet of the token's network. A recurring purchase or a price-triggered swap
also needs a route: on EVM the network's official swap catalog lists that exact contract, on Solana Jupiter swaps that classic SPL mint
(Token-2022 mints are refused). The web asks for a live quote before it offers creation and offers the price alert when there is none; each
proposal is quoted again. Recurring rules only buy. The API and the worker read a network's catalog when a rule needs it; while it cannot be
read, a due rule is retried every 5 minutes within its 6-hour grace and proposes nothing.

**Assets, honestly.** Observation: ETH, BTC, SOL and the tokens above. With `chainlink`, a coin without a feed in
`FLOFI_AUTOMATION_CHAINLINK_FEEDS` is read from CoinGecko's own coin price (`COINGECKO_API_KEY`), dated by CoinGecko; a configured feed that fails is
reported, never replaced. `off` reads nothing. Execution: FloFi is a Mainnet-only product
(BUILD-FLOFI-MAINNET-PRODUCT-001), so the workspace offers mainnet routes only — USDC ⇄ ETH and USDC ⇄ WETH on Base, Ethereum and
Arbitrum One, USDG ⇄ ETH and USDG ⇄ WETH on Robinhood Chain (BUILD-FLOFI-AUTOMATION-MULTICHAIN-001; each through its network's existing
catalog swap flow), USDC ⇄ SOL on Solana (a Solana route needs a Solana wallet session). A route trades exactly the asset the owner named:
native ETH and WETH are distinct choices, never substituted for each other (BUILD-FLOFI-PRODUCTION-CORRECTIONS-001); an automation bound
before that keeps the swap it was bound to. ETH and WETH triggers and watches read the same ETH/USD price whichever network trades them. A route is executable only when this deployment's flow gates allow it and its network is
listed in `FLOFI_AUTOMATION_HANDOFF_MAINNET_NETWORKS`; by default none is (`MAINNET_HANDOFF_DISABLED_BY_POLICY`), so trade proposals are
unavailable and daily watches and notify-only price triggers still work. The test-network routes (Base Sepolia, Ethereum Sepolia, Solana
Devnet) are offered only to a local engineering server (`FLOFI_NETWORK_SCOPE=ENGINEERING_TESTNETS`, ignored on every hosted deployment);
the test networks trade WETH only (no native ETH swap there: an ETH route is refused, `AUTOMATION_ROUTE_NETWORK_UNSUPPORTED`). In the public
product an older test-network proposal is never opened for review (`TEST_NETWORK_NOT_AVAILABLE`). **BTC has no swap route**
(`BTC_EXECUTION_ROUTE_UNAVAILABLE`): BTC can be watched and alerted on, never bought through a substitute.

## 4. Semantics the owner can rely on

- **Schedules** use IANA zones and follow daylight saving (a missing local time runs one gap later; a repeated one runs once, the first
  time). One slot per local date and time.
- **Calendars**: every day, every week, every two weeks from a first date, every month on one day, or chosen weekdays or days of the month with up to six times a day, at least 30 minutes apart. A month without the day (30, 31, 29 in
  February) runs on its last day, once, and the page, the chat and the Canvas say so beside the schedule. The next date is computed in the rule's own zone and shown with it.
- **Missed runs (`LATEST_WITHIN_GRACE`)**: after downtime only the latest due slot can propose, and only within 6 hours of its time;
  earlier ones are recorded as missed. Ten missed weeks never become ten purchases.
- **Price triggers** fire once on the crossing into the condition; staying in it never proposes again; the rule re-arms when the
  condition clears. A crossing during the cooldown, or one refused by a limit, is consumed without a proposal. A condition already met
  when the rule is created (or resumed) waits for a new crossing. Stale or failed observations change nothing.
- **Several conditions** (BUILD-FLOFI-DEFI-INTELLIGENCE-001) are one price rule whose definition holds an expression of AND, OR, NOT, a daily
  window and "for at least N minutes" over prices, yields, the owner's own wallet and positions
  ([model and metrics](../engineering/DEFI-INTELLIGENCE.md)). Each comparison is true, false or unknown. **Unknown** (not read, too old, partial,
  missing) changes no state and proposes nothing; the history says `CONDITION_UNKNOWN` and why. A metric this deployment cannot read is
  refused at creation (`CONDITION_METRIC_UNAVAILABLE`); a stored rule that lost its source reads unknown; one saved by a newer version of FloFi
  is not evaluated (`CONDITION_UNSUPPORTED`). The rule fires on the crossing, once, like any price trigger. Opening its proposal evaluates the expression again: `CONDITION_NO_LONGER_MET` and
  `CONDITION_UNKNOWN` refuse it, and no approval link stays usable. Rules with one price condition behave exactly as before.
- **Limits** (per execution, per day/week/month amount and count, cooldown, slippage, expiry) bound what FloFi proposes; they are
  checked when the rule is created or rebound, when an occurrence is created and when the owner opens it. They are not on-chain limits.
  A rule's definition and limits never change after creation (enforced by the database, `AUTOMATION_RULE_IMMUTABLE`); only its bound
  action can be rebound.
- **Changing a schedule replaces the rule** (`replace`, server action `replaceAutomationSchedule`). After the owner's explicit
  confirmation, FloFi creates a new rule — the old definition with only the day, frequency or time changed (the time zone stays), the same
  bound action by value, limits, expiry and `CONFIRM_EACH_TIME` mode, re-checked like a creation — and archives the old rule, in one
  transaction with a compare-and-set on the old rule's version (`AUTOMATION_VERSION_CONFLICT`). The old rule's open proposals are
  withdrawn (`AUTOMATION_REPLACED`) and its approval links revoked; both histories record the link (`AUTOMATION_REPLACED` /
  `AUTOMATION_REPLACEMENT`). It works at the 25-rule cap because the old rule leaves in the same transaction. A paused rule's replacement
  stays paused. **The limits carry over**: the new rule's period amount and count and its cooldown include the occurrences of every rule it
  replaced (its lineage, followed through the `AUTOMATION_REPLACEMENT` links to the same owner's rules), so moving a schedule within a
  period never resets them. Refused: another owner's id (NOT FOUND), an archived or expired rule, a price trigger (no schedule:
  `AUTOMATION_REPLACE_UNSUPPORTED`), an unchanged schedule (`AUTOMATION_SCHEDULE_UNCHANGED`), a rule waiting for a rebind (re-checked under the
  old rule's lock: `AUTOMATION_WORKFLOW_CHANGED` / `AUTOMATION_STRATEGY_STALE`), and a delegated rule (`DELEGATED_REAUTHORIZATION_REQUIRED`).
  Saving the replacement authorizes no spending. **In the Copilot with the agent on**, the model names the change in closed fields
  (`change_automation`), FloFi computes it on the saved rule and the card shows before and after (`domain/automation-changes.ts`).
  **Without the agent**, the new schedule is read from the owner's words deterministically, with
  no model (`automations/explain.ts` `parseScheduleChange`, EN/PT): a weekday, an exact time and a daily or weekly frequency, surrounded only
  by filler words such as "muda para" or "change it to", each reading in a position where it can only mean the new schedule (a time after
  "às" / "at" / "to" / "para" or its weekday, a weekday after "para" / "on" / "toda" / "na"). It fails closed: **anything FloFi cannot read
  exactly is refused and the owner is asked for the day and time** — any other word, number, symbol or emoji, for example "every other",
  "last Friday of the month", "next Friday", "for 4 weeks", "before 9am", a time zone, an approximate time ("around 10"), a bare number, an
  amount naming the automation, a duration or offset ("in 2h", "em 2h30", "+1h"), an interval ("every 2h", "de 2h em 2h"), a bound ("from
  9am", "a partir das 10h"), a range ("de segunda a segunda"), a negation ("no Friday", "❌ friday") or "this time". An explicit "from X to
  Y" ("muda de segunda para sexta") is read only when X is the current day or time; a source alone ("muda de sexta") is refused. For a saved
  automation the change card then asks for the new day and time and offers no change to confirm. A part the owner did not mention (the time
  in "muda para sexta") keeps its current value; nothing else is filled in, and a saved automation changes only after the owner's explicit
  confirmation.
- **One occurrence, one proposal.** Opening a proposal again withdraws the previous approval first; once the owner has added it to their
  workflow it is completed and cannot be proposed or dismissed again (`AUTOMATION_OCCURRENCE_COMPLETED`).
- **An occurrence that was started** (its approval was consumed: a step loaded for the wallet, or several signed at once) ends as its workflow run does. An outcome nobody knows keeps it open, counted against the
  limits, and a later occurrence of the same operation waits for it (`AUTOMATION_PREVIOUS_UNSETTLED`). Its first wallet request is refused once the occurrence closed or the rule is not active; one that already moved
  something goes on to its end. Never signed, it ends an hour after its own time and counts against nothing. Archiving a rule does not close an occurrence whose payment may be onchain.
- **One wallet request at a time.** The same approval open in two browsers reaches the chain once: `workflow_run_events` keeps which run asked last and which one was let through (`STEP_REQUEST_CLAIMED`,
  `STEP_REQUEST_ISSUED`), and the other one is refused `AUTOMATION_OPEN_ELSEWHERE`.
- **Use again**: an archived or expired rule can start a new one from its settings. The owner reviews every field, the new rule has an id of its own, the old one is never reactivated, and what both did in a period
  counts together.
- **Workflow edits** never change an automation: a saved workflow it came from is recorded by id, hash and version; an edit marks the
  automation "rebind required" and nothing is proposed until the owner rebinds (re-checked against the limits).
- **Expiry**: a DCA proposal waits until the next slot (≤ 24 h), a price proposal 6 h, a watch report until the next slot.

## 5. Notifications

- **In FloFi**: always — the Automations workspace lists what is waiting, and the product stages show a notice while anything is.
- **Telegram**: in the workspace, *Connect Telegram* shows a one-time code (10 minutes); the owner sends `automations <CODE>` to the
  FloFi bot (the sender must be on the Telegram allowlist, §5e). The chat then receives one message per occurrence with a button to
  `/app/automations?occurrence=…` — never an approval secret; the owner's FloFi session is still required. STOP in the chat or *Unlink*
  in FloFi ends it; a link lasts 90 days. A failed delivery changes nothing about the proposal. WhatsApp is never used (policy, D1).
- **Who delivers, by topology.** Telegram runs only through the existing Channel Core (webhook, link codes, outbox, retries) — there is
  no second bot stack. Automations use it in the processes that serve them: availability and link codes where the owner operations run,
  delivery where evaluation runs, link-code consumption in the bot's webhook only where automations are enabled. Since PR #71 Channel
  Core runs on Vercel in the remote topology as well. Since BUILD-FLOFI-COINGECKO-NOTIFICATIONS-PORTFOLIO-001 (owner-authorized) **production**
  carries both halves: the Railway API and worker hold the Channels Telegram configuration of the Vercel deployment (`FLOFI_TELEGRAM`,
  `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `FLOFI_TELEGRAM_ACCESS_MODE`, `FLOFI_CHANNEL_*`, same tenant and origin), so the API reports
  Telegram available and mints link codes and the worker delivers; Vercel holds `FLOFI_AUTOMATIONS=enabled` and the API's
  `FLOFI_AUTOMATION_SECRET`, so the bot's webhook consumes `automations <CODE>`. Owner operations still run on the API (remote runtime); the
  webhook stays on Vercel (set only through the channels admin CLI); the same `@FloFiAppBot` and Channel Core outbox serve both. Where Channel Core and automations share a process (an embedded web runtime with Telegram), the occurrence's
  notification item is queued only for an owner with a live linked chat and is delivered by a process that has the Channels Telegram
  configuration: the web deployment's optional dispatch, or the worker if that configuration is also set on it. In every topology the
  occurrence is created first, in its own transaction; delivery can never block or change it.

## 6. Logs and codes

Content-free JSON lines (`service: flofi-automations`): `automation.evaluated`, `automation.trigger_matched`,
`automation.condition_not_met` (on changes only), `automation.occurrence_created`, `automation.approval_requested`,
`automation.notification_attempted`, `automation.open_refused` (a proposal whose conditions no longer hold or cannot be read), `automation.paused` / `resumed` / `archived` / `replaced` / `expired`, `automation.dispatch`. Fields are ids,
closed codes and counts only — never an owner address, a channel address, a link, a token or a signature.

## 7. What not to do

- Never set `FLOFI_AUTOMATION_PRICE_SOURCE=fixture` or `FLOFI_AUTOMATION_TEST_CLOCK=enabled` on a hosted deployment (both are refused).
- Never list mainnet networks for automations without the owner's explicit decision and the legal review Channels and MCP require.
- There is no "run this automation now" endpoint and none should be added: evaluation only ever produces proposals for the owner.

## 8. "Automatic within limits"

Since BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001 it runs from the owner's **automation wallet** ([ADR-0012](../adr/ADR-0012-automation-wallets.md); turning it
on: [AUTOMATION-WALLETS.md](AUTOMATION-WALLETS.md)). Off by default. The owner chooses it in the same form or proposal card, writes every limit, creates the
wallet, signs with the passkey and deposits. A due occurrence is `DELEGATED`: it goes to the worker in the transaction that creates it, never to the owner as a
proposal, and never from one to the other. The owner is told how it ended. A rule that asks every time is never changed into this mode: it is created anew.

- **Pause** stops a run that is queued, being signed or signed and not sent. **Resume** (Automations page only) needs the authorization and the wallet's permission
  to be active still.
- **Edit, rebind, replace** are refused (`DELEGATED_REAUTHORIZATION_REQUIRED`): another amount, payee, fee or last day is another authorization.
- **Swaps and Solana** (BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-002) are turned on apart; Solana is blocked in code (build 003). A swap carries the FloFi fee in its own transaction where it is collected, and stops if that fee changes. It also needs the least the owner accepts per run, and each run takes a fresh quote. Under that
  minimum it does not run, and the next due date tries again. On Solana a transaction that did not get in ends by itself with its blockhash and needs nothing from the owner.
- **Uncertain**: a signed run without a confirmed result holds the next ones (`PREVIOUS_EXECUTION_UNSETTLED`). Nothing is signed again for it. If the network dropped it,
  the owner can replace it by returning funds from that wallet. For a partially completed Aave deposit, return the token first and then ETH. A finalized nonce and a second receipt check establish replacement. A replaced action did not execute. An earlier approval or a replacement can still have cost gas.

### The first mechanism (BUILD-AUTOMATION-002) — retired

**Status: retired on every deployment (`EXECUTOR_FUNDED_GAS_RETIRED`; [ADR-0008](../adr/ADR-0008-user-funded-execution.md), invariant S1,
BUILD-FLOFI-UNIVERSAL-WORKFLOW-002).** The delegated executor sent and paid for every redemption from FloFi's own session address, and
FloFi never pays an owner's network fees. The product boundary (`delegation/operations.ts` `EXECUTOR_FUNDED_OPERATIONS`, embedded BFF and
Railway API alike) therefore refuses every operation that would create new delegated authority — creating a delegated automation,
preparing or completing a Credential, reviewing, signing or re-authorizing an authorization, resuming an execution — with
`EXECUTOR_FUNDED_GAS_RETIRED`, and the delegation overview reports the executor and enrollment as retired. A delegated rule cannot be
resumed (`EXECUTOR_FUNDED_GAS_RETIRED`), rebound or replaced (`DELEGATED_REAUTHORIZATION_REQUIRED`); it can still be paused or archived.
Reading, revoking and ending existing authority stay available, so nothing already signed is stranded. The Automations form and the
Copilot offer "Automatic within limits" only from an automation wallet. Owner-confirmed (`CONFIRM_EACH_TIME`) automations are unaffected.

What follows is the design as built, kept for the existing records it explains. `DELEGATED_WITH_LIMITS` was a second, explicit execution
mode alongside the default `CONFIRM_EACH_TIME`. Rules of both modes live in the same `automation_rules` table and use the same scheduler
and evaluator. The owner:

1. registers a passkey (Passkeys) after a fresh wallet sign-in;
2. enrolls each wallet once in Credentials → Automatic execution. Each enrollment is one wallet signature per chain, granting a bounded
   on-chain delegation to a session signer dedicated to that grant: an ERC-7710 delegation for EVM, an SPL token delegation for Solana;
3. creates a workflow in "Automatic within limits". FloFi resolves every step's Credential **before** anything is created and names any
   missing or under-scoped Credential;
4. reviews the human-readable authorization (steps, limits, expiry, what is enforced on-chain versus by FloFi) and signs it **once** with
   the passkey. That is not a blockchain signature.

Each occurrence then ran without asking the owner again: FloFi re-verified the authority graph, atomically reserved the budget, ran a fresh
simulation, checked the step against the signed limits, had the session signer submit it, reconciled and settled, and recorded evidence
naming the Credential and grant of each step. An uncertain outcome never released its reservation and was never re-signed. Today the
executor refuses every step before simulation (`EXECUTOR_GAS_PAYER_REFUSED`, ADR-0008), so no delegated occurrence executes. "Revoke
authorization" still stops a workflow at once, and revoking a Credential still needs the owner's wallet to disable the on-chain grant.

Operationally: see [ENVIRONMENT.md §5g](ENVIRONMENT.md). Logs keep the same content-free conventions (`delegation.*`): ids, closed codes
and counts only, never a key, a signature or an address.
