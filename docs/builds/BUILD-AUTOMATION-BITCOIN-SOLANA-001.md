# BUILD-AUTOMATION-BITCOIN-SOLANA-001

Bitcoin and Solana in the existing automation engine. Base: `main` at `fe908a8` (PR #327 merged). No migration, no new scheduler, no new
provider, no new environment switch, no fee or treasury change.

## P01 — "Not executable on this deployment" on a Solana Daily Watch row

Cause (code, not configuration): `capabilities(owner)` resolved every route for the **watch owner's wallet namespace only**. A Daily Watch
owned by an EVM wallet therefore got `AUTOMATION_WALLET_NAMESPACE_MISMATCH` for the Solana Mainnet USDC/SOL Jupiter route whatever
`FLOFI_AUTOMATION_HANDOFF_MAINNET_NETWORKS` said, and the card printed the generic "Not executable on this deployment" for every
non-executable reason. ETH worked because the watch owner was the EVM wallet.

Correction:

- The overview reports `accountHeld` (this wallet belongs to the signed-in FloFi account). When both of the person's wallets are held by
  the same account, the watch card uses the other wallet's route capability for a route of the other namespace.
- `prepareWatchAction` accepts `wallet` for a route of the other namespace only if both the watch owner and that wallet are held by the
  same verified account session (`accountOfWallet`); otherwise `AUTOMATION_WALLET_NAMESPACE_MISMATCH`. Nothing is proposed or signed.
- A non-executable row shows its real reason (`text.error(reason)`), not a generic message. Unavailable actions never render as buttons.

Configuration: no change is needed for SOL beyond the documented value that already lists `solana`
(`base,ethereum,solana,arbitrum-one,robinhood`). If production's list lacks `solana`, the row now says "Real-funds automations are disabled
on this deployment." and the operator adds `solana` (Railway `flofi-api`, production) without removing any listed network.

## P02 / P03 — Native BTC purchase and sale routes

`EXECUTION_ROUTES.BTC` is derived from the existing Relay registry (`BITCOIN_ORIGIN_RELAY_OUTPUTS` over `UNIVERSAL_SOURCE_NETWORK_KEYS`):
Base USDC, Ethereum USDC, Arbitrum One USDC and USDT, Solana USDC and USDT, Robinhood Chain USDG. A route action carries `quote` and an
explicit `recipient` and binds to a canonical `bridge` StrategySpec with `routing: 'relay'`:

| Side | Strategy | Executes through |
| --- | --- | --- |
| BUY | `sourceNetwork: <network>`, `asset: <stable address@decimals>` → `destinationNetwork: 'bitcoin'`, `outputAsset: 'BTC'`, recipient = Bitcoin address | existing universal Relay flow (`crosschain-universal`), owner's EVM or Solana wallet |
| SELL | `sourceNetwork: 'bitcoin'`, `asset: 'BTC'` → `destinationNetwork: <network>`, `outputAsset: <stable>`, recipient on that network | existing `btcx-` coordinator (`bitcoin-transfer`), verified UniSat wallet, PSBT, single broadcast |

No WBTC/cbBTC/tBTC substitute exists anywhere; `tradedAssetOf` and the swap route pairs exclude BTC. A recipient is never inferred: the
form offers saved Bitcoin recipients and the account's verified UniSat address as explicit choices, and the chat asks for it
(`missing: ['recipient']`) unless exactly one address is stated. A sale requires the account's linked UniSat wallet
(`BITCOIN_WALLET_PROOF_REQUIRED`); the rule stores `bitcoinSource` and `bitcoinAccount`, and `open` re-checks both against the current
session and link. The Bitcoin approval page reuses the locked UniSat card with the handoff id; `handoffBridge` refuses a run whose UniSat
owner or account differs from the rule's.

## P04 / P05 — Scheduled DCA and price triggers

No scheduler change. Bitcoin and SOL rules use the existing schedules, time zones, crossings, percentage triggers, cooldowns, re-arm,
expiry and notification deduplication. `observedAssetOf` maps a BTC bridge to BTC; price observation and execution capability stay
separate (a BTC price never makes a route executable). `spendOf` reports the stablecoin (BUY) or BTC (SELL) for limits and accounting.
Each occurrence opens a fresh handoff; Review re-quotes; an expired simulation is not reused.

## P06 — Daily Watch Buy/Sell

BTC and SOL rows get the same Buy/Sell pattern as ETH when a route is executable for one of the person's wallets. Bitcoin asks for the
network + stablecoin and the recipient (purchase) or shows the verified UniSat source (sale); SOL prepares USDC⇄SOL through Jupiter. The
watch stays observational: Buy/Sell writes an ordinary authoring command to the owner's Editor.

## P07 — Product surfaces

Chat (EN/PT grounding and prompt), Canvas (a Relay Bitcoin bridge node maps back to its route action), the Automations page (same form
and cards), MCP `automation_types` (lists the Relay and Jupiter routes; MCP still creates nothing), Telegram (existing outbox). Delegated
(unattended) execution refuses BTC (`DELEGATION_NOT_APPLICABLE`). Existing saved rules are unchanged (bindings are stored by value).

## P08 — Authorization, notifications and reconciliation

Mainnet SOL and native Bitcoin occurrences are marked `tracksSettlement` in the handoff's requester context:

- Applying the proposal no longer completes the occurrence. The reviewed run is bound to the handoff exactly once
  (`bindAutomationRun` for Jupiter/universal at Begin; `bitcoinBridgeBegin` before UniSat receives a PSBT), under a row lock, and one run
  can never be bound to two handoffs, so recurring identical proposals cannot share a receipt.
- The sweep reads that run's durable record: `RECONCILED` (evidence bundle, no observation pending) → `COMPLETED` with
  `EXECUTION_RECONCILED`; verified refund or failure → `DISMISSED`; otherwise it stays open. Telegram messages for awaiting signature,
  settlement under verification, refund, failure and reconciliation go through the existing outbox with key
  `automation:<occurrence>:<event>`.
- Unbound owner activity is never scanned to guess which run belongs to which occurrence.

Existing ETH/WETH and devnet swap approvals keep their previous status semantics. No scheduler, worker, notification or AI path gains
signing authority; Bitcoin is never signed unattended.

## Operator configuration

Additive, owner decision, Railway project `enthusiastic-illumination`, service `flofi-api`, environment `production`:

```
FLOFI_AUTOMATION_HANDOFF_MAINNET_NETWORKS=<current list>,bitcoin
```

Keep every listed network. Purchases additionally need the funding network listed; sales need the destination network listed,
`GRYLOO_BITCOIN_ORIGIN_BRIDGE=enabled` (already set) and `FLOFI_HANDOFF_BITCOIN` unset or `enabled`. The worker reads no handoff policy.
Without `bitcoin`, BTC routes report `BTC_EXECUTION_ROUTE_UNAVAILABLE` and nothing else changes.

## Evidence

Unit: `automations/domain.test.ts` (all 14 BTC route bindings verify and reproduce), `config.test.ts` (Bitcoin admission and switch),
`domain/copilot-automation.test.ts` (EN/PT recipient grounding). Postgres (CI): `account-notifications.pg.test.ts` (SOL Buy/Sell from an
EVM-owned watch only with the account's verified Solana wallet; BTC BUY/SELL applied but unsettled, no reopen, UniSat proof). Browser:
`e2e/automations.spec.ts` (BTC refused without admission). Real Mainnet settlement was not executed; it remains an operator acceptance.
