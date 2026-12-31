// SPDX-License-Identifier: AGPL-3.0-only
/**
 * APPV2 (owner request of 2026-12-06): V2's shorter wording of long operational statuses (catalog key → V2 key), given to the V2 workspace by
 * `TextReplacements`. Each replacement says the same thing — what is blocked and what to do — in one short line; no condition, validation or
 * rule changes, and every other message reads as in the existing app. The Portuguese of each replacement is in `pt-appv2.ts`.
 */
export const CONCISE_TEXT: Readonly<Record<string, string>> = Object.freeze({
  'The simulation provider is temporarily unavailable. Try checking again shortly.': 'Simulation provider unavailable. Try again shortly.',
  'Simulation is not available for this workflow on the current network.': 'Simulation unavailable on this network.',
  'Wallet changed. Simulate and review this workflow again with the connected wallet.': 'Wallet changed. Simulate again.',
  'Required: a wallet that can receive on {0} ({1} address). Connect one or enter its public address.': 'Required: a wallet on {0}. Connect one or enter an address.',
  'Live reserve status is unavailable right now; Simulate checks it on chain.': 'Live reserve status unavailable.',
  'The previous quote expired. Simulate again to check a fresh quote before Review.': 'Quote expired. Simulate again for a new quote before Review.',
  'Destination amount observed · awaiting reconciliation': 'Amount seen at destination · verification pending',
  'Destination observed · awaiting reconciliation': 'Seen at destination · verification pending',
  'Reconciliation confirmed this step’s execution effects.': 'Step results verified.',
  '{0} lending is not enabled on this deployment.': 'Lending unavailable on {0}.',
  'Bridging from Bitcoin is not enabled on this deployment.': 'Cross-network transfers from Bitcoin unavailable.',
  'Automations are unavailable on this deployment right now.': 'Automations are currently unavailable.',
  'The wallet response did not establish whether this transaction was sent. Check its status; no transaction is repeated.': 'Your wallet didn’t confirm submission. Check the status. FloFi won’t resend the transaction.',
  'FloFi has not confirmed whether this step completed. No transaction is repeated.': 'Step outcome unconfirmed. FloFi won’t repeat any transaction.',
  'Batch Payment cannot run on this FloFi deployment yet. Nothing was signed or sent.': 'Batch payments unavailable here. Nothing was signed or sent.',
  'Grouped authorization is not enabled for this network on this FloFi deployment.': 'Grouped authorization unavailable on this network.',
  '{0} markets are not enabled on this deployment.': 'Markets unavailable on {0}.',
  'Private messages are not available on this deployment yet. Remove the message to send this transfer. Nothing was sent.': 'Private messages unavailable. Nothing was sent. Remove the message to continue.',
  'Private messages are not available on this deployment yet. A transfer with a message is not sent.': 'Private messages unavailable. Transfers with messages won’t be sent.',
  'The network is still confirming the delivery. The status updates on its own; nothing to sign.': 'Confirming delivery. Status updates automatically. No signature needed.',
});
