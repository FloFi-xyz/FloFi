# BUILD-FLOFI-PRODUCT-FIX-005

Scope locked to P01–P06. Base: `main` at `ecb13a7` (PR #326 merged).

## P01 — Execution status animation

`executionProcessing()` (`domain/execution-lifecycle.ts`) is true only while an execution is `active`, an operation is in flight
(preparing, submitting, submitted, pending, signed, posted, settling, partial) and no wallet prompt is open. The status dot beside
Check status (Execute footer), the Execute status, Workflow progress (a run waiting for reconciliation with nothing asked of the owner)
and the Canvas header pill carry `data-processing="true"` then, and reuse the Canvas `canvas-exec-pulse` keyframes inside
`prefers-reduced-motion: no-preference`. Box-shadow only: text, size and position are unchanged.

## P02 — Bridge reconciliation performance

Reported state: Solana → Base bridge at "Provider reports delivery · awaiting independent verification" (provider hint `FILLED`, no
destination recorded yet).

Path investigated:

| Stage | Before | Finding |
| --- | --- | --- |
| Worker cadence | 15 s while settling (`backend/reconcile-pacing.ts`, outcome `CONFIRMED`/`DESTINATION_OBSERVED`) | Not the bottleneck. |
| Page refresh | Durable record re-read every 15 s while settling (`useSettlementSync`), no click needed | Not the bottleneck. |
| Next step | The sequence hands over automatically once the step reconciles and its delivery is proven (`app-shell` `completeSequenceStep`); the next step still needs its own simulation, Review and wallet signature | Unchanged. |
| Independent verification | `verifyMayanBaseSettlement` accepted the Base redemption only at the destination's **`finalized`** head | **Bottleneck.** Every other settlement path (universal and router settlement, Mayan Swift) treats the **`safe`** head as final. |

Measured on public RPC on 2026-12-17 (read-only `eth_getBlockByNumber`, no transactions):

| Chain | latest − safe | latest − finalized |
| --- | --- | --- |
| Base | ~40–60 s | ~1,100 s (~18 min) |
| Arbitrum One | ~14 min | ~20 min |
| Ethereum | ~12 min | ~19 min |

Correction: the CCTP destination check uses the `safe` head. Every proof is unchanged (canonical receipt, chain id, FastMCTP target,
exactly this CCTP message and nonce, mint, the recipient's net credit, refund payload), the block hash is read again before the run
reconciles, and the nonce/delivery claims still bind one run each. As on the other safe-head paths, a reorganization after the run
reconciled is not detected. Expected effect on a Solana → Base transfer: the delivery is reconciled about one minute after the Base
redemption instead of about 18 minutes.

Evidence level: the bottleneck and the chain-head lags are measured; the production run itself was not observed (no production
database or log access from the build environment, and Mayan quotes carry no referrer to look the transfer up by). No artificial
transaction was made.

## P03 — Language and theme toggle

My account → General (`Segmented`, two options) and the wallet menu pairs: clicking either side, the selected one included, switches
to the other value; focus follows the checked side; arrow keys and roving tabindex unchanged. Both read and write the same
HeaderSettings preferences (cookie/storage persisted).

## P04 — Direct Telegram connection in My account

The Automations Telegram logic became one hook (`useTelegramLink`) used by Automations and by `AccountTelegram` (My account →
Notifications, through the existing `page('automations', …)` presentation): same server actions, single-use code, deep link, Telegram
Web and manual command, same owner-scoped overview read and wallet proof. The My account surface is keyed by wallet and FloFi account,
so an open code never carries over. A `flofi:telegram-link-changed` window event makes the other surface re-read after a connect or
disconnect. No bot, secret, migration or configuration change.

## P05 — Network labels

Presentation only: the Ethereum wallet label is `Ethereum (1)` (shown as "Ethereum"), Solana is "Solana" in Credentials and the
header title, portfolio balances, perps market and Bitcoin send/receive name the network without "Mainnet". Chain ids, aliases (old
labels still resolve), RPC and mainnet enforcement are unchanged. Kept on purpose: environment badges ("Mainnet · Real funds"),
operator configuration errors, Bitcoin address-format validation, and the engineering-only Orca panel.

## P06 — Notification text

Removed in Automations and My account: the Telegram linked/not-linked sentences and "A notification never authorizes anything…".
"Unlink" reads "Disconnect Telegram". Kept: the Telegram label, the buttons, code instructions, errors and action feedback.

## Test changes for owner review

Expectation updates for the changed wording and labels (automations, product shell, credentials, perps, portfolio, EVM networks,
acceptance-workflows browser label); two automations tests now render the section with a fresh hook harness. Mayan replay mocks answer
`safe` instead of `finalized`; a new case proves a redemption above the safe head is not final. New test: the My account Telegram
surface is keyed by wallet and account. No test skipped or deleted.

## Reviews

flofi-bridge: no findings. flofi-security: one medium (code kept across a wallet/account switch) and two low (shared in-flight read,
comment wording), all fixed. flofi-frontend-ux: five low; fixed except the existing lowercase "your FloFi account has a linked chat…"
sentence and the "Telegram unlinked." feedback wording, kept as existing catalog text.
