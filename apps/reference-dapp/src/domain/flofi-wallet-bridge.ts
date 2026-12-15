// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001 (incident 9, observed in production on 2026-11-25): FloFi Wallet signs only the flows it can bind
 * (`SIGNING_FLOWS` in `wallet/flofi-signing.ts`: transfers, single swaps, Jupiter, Circle-paid workflow groups and, since
 * BUILD-FLOFI-MULTICHAIN-COVERAGE-001, the universal router's Solana-source bridges). A Router or universal
 * bridge on its own flow reached FloFi Wallet's request and was refused there (`FLOFI_WALLET_FLOW_NOT_SUPPORTED`), after Simulate and
 * Review. This says so first, in the stage's existing "this wallet cannot authorize it" state.
 *
 * Never on a grouped workflow run (a Circle-paid group is signed by FloFi Wallet through its own path), never while that bridge is
 * already executing (its progress is never replaced), and only when FloFi Wallet is the wallet that would sign.
 */
export const FLOFI_WALLET_BRIDGE_ISSUE = Object.freeze({
  evm: 'FloFi Wallet can’t sign bridges yet. Use MetaMask or another EVM wallet for this bridge.',
  solana: 'FloFi Wallet can’t sign bridges yet. Use Phantom, Solflare or another Solana wallet for this bridge.',
  /** Wallet-execution review: a later bridge spends what earlier steps deliver to the same wallet, so the choice is made before step 1. */
  laterEvm: 'This workflow includes a bridge, and FloFi Wallet can’t sign bridges yet. Use MetaMask or another EVM wallet for this workflow.',
  laterSolana: 'This workflow includes a bridge, and FloFi Wallet can’t sign bridges yet. Use Phantom, Solflare or another Solana wallet for this workflow.',
  /** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Kamino Lend / Jupiter Lend are not FloFi Wallet signing flows either (workflow review). */
  lending: 'FloFi Wallet can’t sign Kamino Lend or Jupiter Lend yet. Use Phantom, Solflare or another Solana wallet for this step.',
  /** BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: Jupiter Perps is not a FloFi Wallet signing flow. */
  perps: 'FloFi Wallet can’t sign Jupiter Perps yet. Use Phantom, Solflare or another Solana wallet for this position.',
  laterLending: 'This workflow includes a Kamino Lend or Jupiter Lend step, and FloFi Wallet can’t sign it yet. Use Phantom, Solflare or another Solana wallet for this workflow.',
} as const);
const BRIDGE_KINDS: ReadonlySet<string> = new Set(['router', 'universal']);
/**
 * BUILD-FLOFI-MULTICHAIN-COVERAGE-001 (P03): FloFi Wallet signs the universal router's Solana-source bridges (Relay and Mayan:
 * `universal-solana-bridge`). EVM-source bridges (the universal router's EVM deposits and the certified Router) stay unsupported for FloFi Wallet.
 */
const signsBridge = (kind: string, solana: boolean) => solana && kind === 'universal';
const LENDING_KIND = 'solana-lending';

/** `laterSteps`: the step-by-step sequence's steps after the current one (their runtime kind and chain); empty outside a sequence. */
export function floFiWalletBridgeIssue(input: { readonly kind: string; readonly signerIsFloFiWallet: boolean; readonly groupedRun: boolean;
  readonly executing: boolean; readonly ecosystem: 'evm' | 'solana' | null | undefined;
  readonly laterSteps?: readonly { readonly kind: string | null; readonly chainId: string }[] }): string | null {
  if (input.groupedRun || input.executing || !input.signerIsFloFiWallet) return null;
  const solana = input.ecosystem === 'solana';
  if (BRIDGE_KINDS.has(input.kind) && !signsBridge(input.kind, solana)) return solana ? FLOFI_WALLET_BRIDGE_ISSUE.solana : FLOFI_WALLET_BRIDGE_ISSUE.evm;
  if (input.kind === LENDING_KIND) return FLOFI_WALLET_BRIDGE_ISSUE.lending;
  if (input.kind === 'solana-perps') return FLOFI_WALLET_BRIDGE_ISSUE.perps;
  // A later Solana lending step would be signed by the same Solana FloFi Wallet that receives what the earlier steps deliver: named before step 1.
  if (solana && (input.laterSteps ?? []).some(step => step.kind === LENDING_KIND && step.chainId.startsWith('solana:'))) return FLOFI_WALLET_BRIDGE_ISSUE.laterLending;
  // A later bridge signed from the same ecosystem (its source chain) would be signed by the same FloFi Wallet.
  const later = (input.laterSteps ?? []).some(step => step.kind !== null && BRIDGE_KINDS.has(step.kind) && !signsBridge(step.kind, solana) &&
    step.chainId.startsWith(solana ? 'solana:' : 'eip155:'));
  return later ? solana ? FLOFI_WALLET_BRIDGE_ISSUE.laterSolana : FLOFI_WALLET_BRIDGE_ISSUE.laterEvm : null;
}
