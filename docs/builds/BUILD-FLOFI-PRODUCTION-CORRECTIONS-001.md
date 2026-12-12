# BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: four production corrections

Scope: the four issues the FloFi team found in production testing. No new feature, automation type, network, protocol, price provider, fee,
interface redesign, Batch Payment execution change or production configuration change.

## 1. Automation: native ETH and WETH are different assets

**Root cause.** `automations/assets.ts` keyed the route catalog by the observed price asset (`ETH`), and every ETH route traded WETH. A request
to buy ETH became "Comprar ETH" with the operation `1 USDC → WETH on Base`; "sell ETH" sold WETH.

**Correction.** A route names the asset it trades, and the observed price follows from it:

| Traded asset | Networks (quote) | Observes |
| --- | --- | --- |
| ETH (native) | Base, Ethereum, Arbitrum One (USDC); Robinhood Chain (USDG) | ETH/USD |
| WETH | Base Sepolia, Ethereum Sepolia, Base, Ethereum, Arbitrum One (USDC); Robinhood Chain (USDG) | ETH/USD |
| SOL | Solana Devnet (devUSDC), Solana (USDC) | SOL/USD |
| BTC | none (`BTC_EXECUTION_ROUTE_UNAVAILABLE`) | BTC/USD |

- Native ETH routes use each network's existing owner-wallet catalog swap flow, which already wraps a native input and unwraps a native output
  (`public-testnet-service.ts`, BUILD-FLOFI-BRIDGE-LIVE-FIX-003). No new protocol or flow.
- The test networks have no native ETH swap: native ETH there is refused (`AUTOMATION_ROUTE_NETWORK_UNSUPPORTED`; the chat says the network
  trades WETH), never traded as WETH.
- An automation's bound swap is stored by value, so a rule created before this build keeps exactly its swap. A schedule change rebuilds the
  action from the stored swap's own traded asset (`tradedAssetOf`): a WETH rule stays WETH.
- The chat draft has WETH as its own asset. A purchase spends the network's stablecoin; a sale spends exactly the asset named. "Sell ETH,
  0.1 WETH" is refused. A WETH price trigger or watch observes ETH/USD.
- The manual form lists ETH and WETH as separate choices, and the chat's proposal card no longer says that ETH trades use WETH. A daily watch's
  Buy/Sell on ETH offers its executable native ETH and WETH routes, each named. "Automate this workflow" maps a native ETH node to an ETH step
  and a WETH node to a WETH step. The delegated step schema accepts WETH; its own networks are unchanged.

## 2. Manual automation creation: the wallet a Solana route needs

**Root cause.** The Automations workspace read capabilities for the wallet shown in the header only. The server marks a route of the other
wallet kind `AUTOMATION_WALLET_NAMESPACE_MISMATCH`, so with an EVM wallet shown the form disabled "Solana — not available here" and Continue.
The chat (BUILD-FLOFI-UX-AUTOMATION-001, PR #289) already resolves the owner by the route's wallet kind. In addition, connecting a Solana
wallet selects it in the header, and the workspace discarded the draft on every change of wallet.

**Correction.**
- On the Automations page the shell passes the person's connected wallet of the other kind and its proof (`otherWallet`). A route of that kind
  is selectable, and a routine whose only runnable routes are of that kind is offered. The form reads that wallet's capabilities and creates
  the automation for it, exactly as the chat does, naming the owning wallet before Create. Until the wallet is connected, and proven or held
  by the signed-in account, the form shows the existing wallet proof in place, at any step, and keeps Continue and Create disabled.
- The server still re-verifies the owner of every operation (`historyPrincipals`). A lost session of the route's wallet is asked for again in
  the form and never marks the shown wallet unverified.
- The typed draft survives a change of wallet. It is discarded when the signed-in FloFi account changes (sign-out included) and when no wallet
  is shown, so 2f58e2b's rule still holds: nothing from another account's session is kept.
- The same resolution serves "Automate this workflow"'s confirmation form.

## 3. Execution progress and receipt card spacing

**Root cause.** The shared workflow run card (`components/editor-workflow-run.tsx`, `.editor-workflow-run.panel`), not a Batch Payment
container. Before execution it is the Review card (`.editor-review-block`, 20px padding). Once a run is shown (live progress, and the receipt
restored after a reload) it had only the global `.panel` style: a 1px border and no padding. Measured in the browser: heading, status, steps,
rows and links sat 1px from the border at 1440px and 390px, in the light and dark themes.

**Correction.** `src/app/editor-workspace.css`: the run card keeps the Review card's inset, 20px at every width. The borderless variant inside
the Simulate context panel keeps no inset. No typography, hierarchy, calculation, receipt evidence or workflow behavior changed.

## 4. Portfolio Received amount

**Investigation.** The History's Received view (`components/wallet-activity.tsx`) shows each incoming movement of the wallet from Alchemy's
Transfers API (`server/wallet-activity.ts`). Each layer was checked:

- provider units: `rawContract.value` (hex base units) is used, never Alchemy's decimal `value`;
- token identity and decimals: only the verified catalog's asset by contract address is named, with the catalog's decimals. A provider decimal
  that disagrees hides the token instead of rescaling it;
- association: each leg is one transfer log (`<hash>:log:<index>`), with its own transaction and counterparty, never merged with another;
- display: `displayTokenAmount` divides base units by 10^decimals once.

`+0,00001 USDC` is exactly 10 base units of a 6-decimal token. The pipeline shows that figure only for an on-chain transfer of 10 base units
involving that wallet. A 0.1 USDC transfer (100,000 units) is shown as `+0,1 USDC`.

**Limitation.** The exact transaction could not be identified in this build. The production screenshots with the transaction reference were
not attached to the session, and scripted reads of the public Arbitrum RPC were refused. So the settled on-chain amount of the reported
transfer, and which wallet's view showed `+0,00001 USDC`, are not verified here. No code was changed for this item, because no defect was
confirmed in FloFi's amount handling. Two on-chain sources fit 10 units next to such a payment, and both would be shown exactly:
- a separate dust transfer to the recipient (for example address poisoning from a look-alike sender);
- a USDC refund to the sender inside the same transaction, if the batch's gas was paid in USDC through Circle's paymaster.

Either one needs the transaction hash to confirm.

## Verification

- `automations/domain.test.ts`, `automations/automation-steps.test.ts`, `automations/multichain.pg.test.ts` (ETH and WETH on Arbitrum One and
  Robinhood Chain through the whole lifecycle; the other ether's workflow is refused at apply; a schedule change keeps the asset; Base and
  Ethereum each offer both), `automations/approval.pg.test.ts` (watch Buy).
- `domain/copilot-automation.test.ts`: "comprar ETH" on the four EVM mainnets proposes native ETH; WETH only when named; test-network refusal;
  exact sale asset.
- `components/automations-workspace.test.tsx`: ETH and WETH choices; EVM and Solana wallets, EVM only, Solana only, an unverified Solana wallet;
  the draft through a wallet change and its discard on an account change.
- `e2e/editor-wallet-batch.spec.ts`: the Batch Payment run card's inset (20px) and no sideways overflow at desktop and mobile, light and dark,
  live and restored.
- `components/copilot-automation-proposal.test.tsx`: an ETH sale card reads ETH and never WETH.
- `server/wallet-activity.test.ts`: Arbitrum One USDC amounts at their exact base units for recipient and sender, and decimal mismatch hiding.

## Deployment order

Automations run on the Railway API in production. Deploy the API together with, or before, the web app: an older API reads a new `WETH` route
as invalid (fails closed) and still binds `ETH` to WETH until it is updated.

## Intentional test changes

Tests that asserted the reported substitution now assert the exact asset:
- `copilot-automation.test.ts`: "reads sell ETH as the route's WETH sale" becomes "sells exactly the asset named"; Base Sepolia requests name WETH.
- Base Sepolia fixtures name WETH: `automation.test-harness.ts`, `delegation.test-harness.ts`, `delegation/automation-source.test.ts`,
  `automation-steps.test.ts`, `domain.test.ts`.
- Browser replays: the recorded AI drafts in `e2e/copilot/replay-v2.json` for Base Sepolia requests name WETH, and
  `e2e/copilot-automations.spec.ts`, `e2e/delegated-execution.spec.ts` and `e2e/automations.spec.ts` use them.
