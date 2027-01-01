// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001 (incident 9, observed in production on 2026-11-25): FloFi Wallet signs only the flows it can bind
 * (`SIGNING_FLOWS` in `wallet/flofi-signing.ts`). A step it cannot bind would be refused at its request (`FLOFI_WALLET_FLOW_NOT_SUPPORTED`), after
 * Simulate and Review. This says so first, in the stage's existing "this wallet cannot authorize it" state. Since P05 FloFi Wallet binds the certified
 * Router, the universal router from every EVM network and from Solana, Aave, Uniswap, Orca, Kamino Lend and Jupiter Lend, and since
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 Jupiter Perps: what remains is a Solana step on the EVM-only certified Router (no such step is served; it
 * stays refused if one ever appears).
 *
 * Never on a grouped workflow run (a Circle-paid group is signed by FloFi Wallet through its own path), never while that step is
 * already executing (its progress is never replaced), and only when FloFi Wallet is the wallet that would sign.
 */
import { EVM_NETWORKS } from '@defi-workflow-engine/action-registry';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { FLOFI_WALLET_EVM_CHAIN_IDS } from '../wallet/flofi-signing';

export const FLOFI_WALLET_BRIDGE_ISSUE = Object.freeze({
  solana: 'FloFi Wallet can’t sign this Solana bridge yet. Use Phantom, Solflare or another Solana wallet for this bridge.',
  /** Wallet-execution review: a later bridge spends what earlier steps deliver to the same wallet, so the choice is made before step 1. */
  laterSolana: 'This workflow includes a Solana bridge that FloFi Wallet can’t sign yet. Use Phantom, Solflare or another Solana wallet for this workflow.',
  /** BUILD-FLOFI-AVALANCHE-001: a step runs, or leaves money, where this wallet cannot sign. Said before the first step, whichever step it is. */
  network: 'FloFi Wallet doesn’t work on Avalanche yet. Use another wallet for this workflow.',
} as const);
const BRIDGE_KINDS: ReadonlySet<string> = new Set(['router', 'universal']);
/** The certified Router serves EVM networks only; the universal router's deposits are signed from every source FloFi serves. */
const signsBridge = (kind: string, solana: boolean) => !solana || kind === 'universal';

/** `laterSteps`: the step-by-step sequence's steps after the current one (their runtime kind and chain); empty outside a sequence. */
export function floFiWalletBridgeIssue(input: { readonly kind: string; readonly signerIsFloFiWallet: boolean; readonly groupedRun: boolean;
  readonly executing: boolean; readonly ecosystem: 'evm' | 'solana' | null | undefined;
  /** Every chain the workflow runs on or delivers to (`workflowChains`). */ readonly chains?: readonly string[];
  readonly laterSteps?: readonly { readonly kind: string | null; readonly chainId: string }[] }): string | null {
  if (input.signerIsFloFiWallet && !input.executing && (input.chains ?? []).some(chain => EVM_NETWORKS.of(chain) !== null && !FLOFI_WALLET_EVM_CHAIN_IDS.has(EVM_NETWORKS.of(chain)!.chainId))) return FLOFI_WALLET_BRIDGE_ISSUE.network;
  if (input.groupedRun || input.executing || !input.signerIsFloFiWallet) return null;
  const solana = input.ecosystem === 'solana';
  if (BRIDGE_KINDS.has(input.kind) && !signsBridge(input.kind, solana)) return FLOFI_WALLET_BRIDGE_ISSUE.solana;
  // A later bridge signed from the same ecosystem (its source chain) would be signed by the same FloFi Wallet.
  const later = solana && (input.laterSteps ?? []).some(step => step.kind !== null && BRIDGE_KINDS.has(step.kind) && !signsBridge(step.kind, solana) &&
    step.chainId.startsWith('solana:'));
  return later ? FLOFI_WALLET_BRIDGE_ISSUE.laterSolana : null;
}
/** The chains of a workflow's steps and of what they deliver. */
export const workflowChains = (nodes: SemanticWorkflow['nodes']): readonly string[] => [...new Set(nodes.flatMap(node => [node.chainId, ...node.expectedOutputs.map(output => output.asset.chainId)]))];
