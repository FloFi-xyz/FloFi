// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-E2E-001: which owner-wallet runtime serves the current workflow. One pure decision shared by the Canvas and the
 * `/approve` signing surface (AppShell), so the simulation, Review, authorization, execution and recovery of a workflow always come from the
 * runtime of that workflow's own action and network.
 *
 * Each owner-wallet store restores the last run of this browser (a `localStorage` pointer) on every visit. Such a recovered run may claim the
 * routing only for the visit's untouched draft (where its run is shown again), or for exactly its own reviewed workflow. Before this rule, a
 * recovered Solana Mainnet Jupiter run claimed a Base Sepolia swap opened on `/approve`, and its Strategy Manifest was presented for the
 * Base Sepolia workflow; a recovered Aave run claimed every workflow below it in the order (Solana included).
 */
import { isBoundComposition, uniswapCatalogDeployment, uniswapLiquidityProfile } from '@defi-workflow-engine/action-registry';
import { isBitcoinOriginBridgeNode, isBitcoinTransferNode, isJupiterPerpsNode, isLendingComposition, isSolanaTransferNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { isPristineDraft, type Workflow } from './initial-workflow';
import { ownerWalletSwapServes } from './public-testnet-swap';
import { routerDetails } from './router-authoring';
import { universalBridgeDetails } from './universal-bridge-authoring';
import { lendingProtocolOf } from './solana-lending-authoring';

/** A run a store holds: `recovered` when it came from the browser's recovery pointer; `workflow` is the run's reviewed workflow (null: no run). */
export type HeldRun = { readonly recovered: boolean; readonly workflow: unknown };
export type OwnerRuntimeSignals = {
  /** False once the owner created a new workflow in this visit: a persisted run is recovered only into the visit's initial draft. */
  readonly recoveryShell: boolean;
  readonly solanaTransfer: HeldRun; readonly transfer: HeldRun; readonly lending: HeldRun; readonly uniswapLiquidity: HeldRun; readonly router: HeldRun;
  /** BUILD-CROSSCHAIN-UNIVERSAL-001: the universal Cross-chain Router run. */ readonly universal?: HeldRun;
  readonly solanaComposition: HeldRun; readonly solanaLiquidity: HeldRun; readonly jupiter: HeldRun;
  /** The Aave run, with the operation its Review is for. */
  readonly supply: HeldRun & { readonly operation: 'supply' | 'borrow' | 'repay' | 'withdraw' | null };
  /** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Kamino Lend / Jupiter Lend run (absent: no such store, e.g. older harnesses). */
  readonly solanaLending?: HeldRun;
  /** BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: the Jupiter Perps run (absent: no such store, e.g. older harnesses). */
  readonly solanaPerps?: HeldRun;
  /** The public owner-wallet swap: a run recovered for observation only, or a confirmed approval that continues into its swap. */
  readonly publicSwap: { readonly recoveryOnly: boolean; readonly workflow: unknown; readonly continuedApproval: boolean };
  /** Base USDC ⇄ WETH joins the owner-wallet swap only where Base mainnet swaps are served and no local fork runtime is available. */
  readonly baseReferenceServed: boolean;
};
export type OwnerRuntimeKind = 'bitcoin-bridge' | 'universal' | 'router' | 'solana-transfer' | 'transfer' | 'lending' | 'solana-lending' | 'solana-perps' | 'supply' | 'uniswap-pool' | 'solana-composition' | 'solana-pool' | 'solana-swap' | 'public';
export type OwnerRuntime = {
  readonly kind: OwnerRuntimeKind | null;
  /**
   * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P02): a universal bridge node funded in native BTC (a Bitcoin-origin bridge). It runs on the native BTC
   * transfer flow (`btcx-` runs, the owner's UniSat wallet signs), never on the account-wallet universal router, whose path is then always false.
   */
  readonly bitcoinBridgePath: boolean;
  readonly universalPath: boolean; readonly routerPath: boolean; readonly solanaTransferPath: boolean; readonly transferPath: boolean; readonly lendingPath: boolean;
  readonly withdrawPath: boolean; readonly repayPath: boolean; readonly borrowPath: boolean; readonly supplyPath: boolean;
  /** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend step (its own runtime; never the Aave EVM supply runtime). */
  readonly solanaLendingPath: boolean;
  /** BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: a Jupiter Perps step (its own runtime; never a swap, transfer or lending runtime). */
  readonly solanaPerpsPath: boolean;
  readonly uniswapLiquidityPath: boolean; readonly solanaCompositionPath: boolean; readonly solanaLiquidityPath: boolean; readonly solanaPath: boolean;
  readonly publicPath: boolean;
};

/** The visit's initial draft before any edit: only mock template cards, revision 0. */
export const untouchedDraft = (workflow: Workflow) => isPristineDraft(workflow);
/** A recovered run attaches to the untouched draft, or to exactly its own reviewed workflow; never to another workflow. */
export function recoveredRunAttaches(workflow: Workflow, run: HeldRun): boolean {
  if (!run.recovered || run.workflow === null || run.workflow === undefined) return false;
  if (untouchedDraft(workflow)) return true;
  try { return JSON.stringify(run.workflow) === JSON.stringify(workflow); } catch { return false; }
}

/**
 * The owner-wallet Uniswap position networks, from the registries: the public testnet profiles (Base Sepolia, Ethereum Sepolia) and every
 * catalog deployment (Robinhood Chain, Base, Arbitrum One, Ethereum). A hand-kept list here once missed Arbitrum One and Ethereum, whose
 * position runs (`arlp-`, `etlp-`) exist, so their workflows fell through to the local fork liquidity runtime.
 */
export const ownerPositionNetwork = (chain: string) => uniswapLiquidityProfile(chain) !== null || uniswapCatalogDeployment(chain) !== null;
export function selectOwnerRuntime(workflow: Workflow, signals: OwnerRuntimeSignals): OwnerRuntime {
  const nodes = workflow.nodes, recovers = (run: HeldRun) => signals.recoveryShell && recoveredRunAttaches(workflow, run);
  // BUILD-SOLANA-TRANSFER-UX-001: a Solana transfer has its own runtime; the EVM transfer runtime never receives it.
  const solanaTransferPath = nodes.some(isSolanaTransferNode) || recovers(signals.solanaTransfer);
  const transferPath = !nodes.some(isBitcoinTransferNode) && !solanaTransferPath && (nodes.some(n => n.actionType === 'asset.transfer') || recovers(signals.transfer));
  const lendingPath = isLendingComposition(workflow) || recovers(signals.lending);
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Supply / Borrow / Repay / Withdraw on Solana (Kamino Lend, Jupiter Lend) have their own runtime; the
  // Aave paths below take only Aave V3 nodes (Ethereum, Base, Arbitrum One), exactly as before for those, and never a Solana lending node.
  const solanaLendingPath = nodes.some(n => { const protocol = lendingProtocolOf(n); return protocol === 'kamino-lend' || protocol === 'jupiter-lend'; }) ||
    (signals.solanaLending ? recovers(signals.solanaLending) : false);
  const aave = (n: Workflow['nodes'][number], action: string) => n.actionType === action && lendingProtocolOf(n) === 'aave-v3';
  const supplyRecovered = recovers(signals.supply), operation = supplyRecovered ? signals.supply.operation : null;
  const withdrawPath = nodes.some(n => aave(n, 'withdraw')) || operation === 'withdraw';
  const repayPath = nodes.some(n => aave(n, 'repay')) || operation === 'repay';
  const borrowPath = nodes.some(n => aave(n, 'borrow')) || operation === 'borrow';
  const supplyPath = nodes.some(n => aave(n, 'supply')) || supplyRecovered;
  const uniswapLiquidityPath = !supplyPath && (nodes.some(n => n.actionType === 'asset.liquidity.concentrated' && ownerPositionNetwork(n.chainId)) || recovers(signals.uniswapLiquidity));
  const bitcoinBridgePath = nodes.some(n => isBitcoinOriginBridgeNode(n as SemanticWorkflow['nodes'][number]));
  const universalPath = !bitcoinBridgePath && (nodes.some(n => universalBridgeDetails(n as SemanticWorkflow['nodes'][number])) || (signals.universal ? recovers(signals.universal) : false));
  const routerPath = !bitcoinBridgePath && !universalPath && (nodes.some(n => routerDetails(n as SemanticWorkflow['nodes'][number])) || recovers(signals.router));
  // Solana Devnet Swap → Orca liquidity (a registered bound composition) is checked before the isolated Solana paths.
  const solanaCompositionPath = !supplyPath && (isBoundComposition(workflow) || recovers(signals.solanaComposition));
  const solanaLiquidityPath = !supplyPath && !solanaCompositionPath && !uniswapLiquidityPath &&
    (nodes.some(n => n.actionType === 'asset.liquidity.concentrated' && n.chainId.startsWith('solana:')) || recovers(signals.solanaLiquidity));
  const solanaPath = !supplyPath && !solanaCompositionPath && !solanaLiquidityPath &&
    (nodes.some(n => n.actionType === 'asset.swap.exact-input' && n.chainId.startsWith('solana:')) || recovers(signals.jupiter));
  // The engineering compositions own their full graph: their destination swap is never routed as an isolated owner-wallet run.
  const legacyComposition = nodes.some(n => n.nodeId === 'build009-bridge' || n.actionType === 'asset.liquidity.prepare');
  const testnetWorkflow = !legacyComposition && nodes.some(n => ownerWalletSwapServes(n, signals.baseReferenceServed));
  const publicRecovery = recovers({ recovered: signals.publicSwap.recoveryOnly, workflow: signals.publicSwap.workflow });
  const publicPath = testnetWorkflow || publicRecovery || signals.publicSwap.continuedApproval;
  // BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: a workflow that holds a Jupiter Perps step is served only by the perps runtime (the step is its only
  // financial step). A recovered perps run claims the untouched draft only when no other runtime does, so every earlier recovery keeps its order.
  const perpsAuthored = nodes.some(n => isJupiterPerpsNode(n as SemanticWorkflow['nodes'][number]));
  const others = bitcoinBridgePath || universalPath || routerPath || solanaTransferPath || transferPath || lendingPath || solanaLendingPath || supplyPath || borrowPath || repayPath || withdrawPath ||
    uniswapLiquidityPath || solanaCompositionPath || solanaLiquidityPath || solanaPath || publicPath;
  const solanaPerpsPath = perpsAuthored || (!others && (signals.solanaPerps ? recovers(signals.solanaPerps) : false));
  const kind: OwnerRuntimeKind | null = perpsAuthored ? 'solana-perps' : bitcoinBridgePath ? 'bitcoin-bridge' : universalPath ? 'universal' : routerPath ? 'router' : solanaTransferPath ? 'solana-transfer' : transferPath ? 'transfer' : lendingPath ? 'lending'
    : solanaLendingPath ? 'solana-lending' : supplyPath || borrowPath || repayPath || withdrawPath ? 'supply' : uniswapLiquidityPath ? 'uniswap-pool' : solanaCompositionPath ? 'solana-composition'
    : solanaLiquidityPath ? 'solana-pool' : solanaPath ? 'solana-swap' : publicPath ? 'public' : solanaPerpsPath ? 'solana-perps' : null;
  return { kind, bitcoinBridgePath, universalPath, routerPath, solanaTransferPath, transferPath, lendingPath, withdrawPath, repayPath, borrowPath, supplyPath, solanaLendingPath, solanaPerpsPath, uniswapLiquidityPath,
    solanaCompositionPath, solanaLiquidityPath, solanaPath, publicPath };
}
