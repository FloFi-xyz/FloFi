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
});
