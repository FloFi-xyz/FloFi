// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001 (incident 9, observed in production on 2026-11-25): FloFi Wallet signs only the flows it can bind
 * (`SIGNING_FLOWS` in `wallet/flofi-signing.ts`). A step it cannot bind would be refused at its request (`FLOFI_WALLET_FLOW_NOT_SUPPORTED`), after
 * Simulate and Review. This says so first, in the stage's existing "this wallet cannot authorize it" state. Since P05 FloFi Wallet binds the certified
 * Router, the universal router from every EVM network and from Solana, Aave, Uniswap, Orca, Kamino Lend and Jupiter Lend: what remains is Jupiter
 * Perps, and a Solana step on the EVM-only certified Router (no such step is served; it stays refused if one ever appears).
 *
 * Never on a grouped workflow run (a Circle-paid group is signed by FloFi Wallet through its own path), never while that step is
 * already executing (its progress is never replaced), and only when FloFi Wallet is the wallet that would sign.
 */
export const FLOFI_WALLET_BRIDGE_ISSUE = Object.freeze({
  solana: 'FloFi Wallet can’t sign this Solana bridge yet. Use Phantom, Solflare or another Solana wallet for this bridge.',
  /** Wallet-execution review: a later bridge spends what earlier steps deliver to the same wallet, so the choice is made before step 1. */
  laterSolana: 'This workflow includes a Solana bridge that FloFi Wallet can’t sign yet. Use Phantom, Solflare or another Solana wallet for this workflow.',
  /** BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: Jupiter Perps is not a FloFi Wallet signing flow. */
  perps: 'FloFi Wallet can’t sign Jupiter Perps yet. Use Phantom, Solflare or another Solana wallet for this position.',
} as const);
const BRIDGE_KINDS: ReadonlySet<string> = new Set(['router', 'universal']);
/** The certified Router serves EVM networks only; the universal router's deposits are signed from every source FloFi serves. */
const signsBridge = (kind: string, solana: boolean) => !solana || kind === 'universal';

/** `laterSteps`: the step-by-step sequence's steps after the current one (their runtime kind and chain); empty outside a sequence. */
export function floFiWalletBridgeIssue(input: { readonly kind: string; readonly signerIsFloFiWallet: boolean; readonly groupedRun: boolean;
  readonly executing: boolean; readonly ecosystem: 'evm' | 'solana' | null | undefined;
  readonly laterSteps?: readonly { readonly kind: string | null; readonly chainId: string }[] }): string | null {
  if (input.groupedRun || input.executing || !input.signerIsFloFiWallet) return null;
  const solana = input.ecosystem === 'solana';
  if (BRIDGE_KINDS.has(input.kind) && !signsBridge(input.kind, solana)) return FLOFI_WALLET_BRIDGE_ISSUE.solana;
  if (input.kind === 'solana-perps') return FLOFI_WALLET_BRIDGE_ISSUE.perps;
  // A later bridge signed from the same ecosystem (its source chain) would be signed by the same FloFi Wallet.
  const later = solana && (input.laterSteps ?? []).some(step => step.kind !== null && BRIDGE_KINDS.has(step.kind) && !signsBridge(step.kind, solana) &&
    step.chainId.startsWith('solana:'));
  return later ? FLOFI_WALLET_BRIDGE_ISSUE.laterSolana : null;
}
