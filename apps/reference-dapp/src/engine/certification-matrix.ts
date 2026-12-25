// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-E2E-001: the network × action × protocol × channel certification matrix, generated from code, never kept by hand.
 *
 * Rows: every canonical capability example (`codeCapabilities`, the registry resolved on the composed IR), plus the implemented operations
 * the strategy grammar does not express (Orca position management, the Solana Devnet bound composition, sequences, delegated runs). For
 * each row: the deployment flow that executes it, the web runtime that serves it in the Canvas and on `/approve` (`selectOwnerRuntime`, the
 * same decision AppShell makes), which channels may author and hand it off, and its certification status:
 *
 * - LIVE_CERTIFIED: an owner-signed public execution in the execution ledger whose receipts were re-verified read-only;
 * - IMPLEMENTED_UNCERTIFIED: an owner-wallet implementation exists and a web runtime serves it, but no verified public execution;
 * - BROKEN: an implemented path that fails (e.g. no web runtime serves an implemented, handed-off action);
 * - NOT_IMPLEMENTED: the repository has no implementation for it.
 *
 * Documentation, unit tests, mocked browser tests and deployments never raise a row above IMPLEMENTED_UNCERTIFIED.
 */
import { isBitcoinOriginBridge, isBitcoinPayment, type StrategySpec } from './strategy-spec';
import { codeCapabilities } from './capability-catalog';
import { composeStrategy } from './strategy-engine';
import { STRATEGY_EXAMPLES } from './strategy-examples';
import { strategyFlow } from '../mcp/simulation';
import { selectOwnerRuntime, type HeldRun } from '../domain/runtime-selection';
import { agentRolloutAllows, pendingAgentCapability } from '../domain/agent-rollout';
import type { Workflow } from '../domain/initial-workflow';

export type CertificationStatus = 'LIVE_CERTIFIED' | 'IMPLEMENTED_UNCERTIFIED' | 'BROKEN' | 'NOT_IMPLEMENTED';
export type LedgerEntry = { readonly id: string; readonly action: string; readonly network: string; readonly adapter: string; readonly recordedClass: string;
  readonly codeRef: string; readonly alsoCovers?: readonly string[] };
export type Ledger = { readonly entries: readonly LedgerEntry[] };
export type LiveVerification = { readonly checkedAt: string; readonly results: readonly { readonly id: string; readonly status: string }[] };
export type CertificationRow = {
  readonly id: string; readonly action: string; readonly network: string; readonly destinationNetwork: string | null; readonly funds: 'REAL_FUNDS' | 'TEST_FUNDS';
  readonly protocols: readonly string[]; readonly flow: string | null;
  /** The owner-wallet runtime the Canvas and `/approve` use for it (null: none serves it). */
  readonly webRuntime: string | null;
  readonly ownerWalletExecutionImplemented: boolean;
  /** Who may author it and hand it to its owner. Execution is always the owner's own wallet in FloFi (Canvas or `/approve`). */
  readonly channels: { readonly canvas: boolean; readonly approve: boolean; readonly copilot: boolean; readonly mcp: boolean; readonly telegram: boolean;
    readonly whatsapp: 'POLICY_BLOCKED'; readonly developerApi: boolean };
  readonly agentRollout: string | null;
  readonly registryEvidence: string | null;
  readonly liveEvidence: readonly string[];
  readonly status: CertificationStatus;
  readonly reason: string;
};

const none: HeldRun = { recovered: false, workflow: null };
/** Production routing: no browser recovery, the Base catalog swap served (no local fork runtime on a deployment). */
const PRODUCTION_ROUTING = { recoveryShell: false, solanaTransfer: none, transfer: none, lending: none, uniswapLiquidity: none, router: none, solanaComposition: none,
  solanaLiquidity: none, jupiter: none, supply: { ...none, operation: null }, publicSwap: { recoveryOnly: false, workflow: null, continuedApproval: false },
  baseReferenceServed: true } as const;
const strategyNetwork = (spec: StrategySpec) => 'network' in spec ? spec.network : spec.sourceNetwork;

function verifiedEntries(ledger: Ledger, verification: LiveVerification, key: string, adapters: readonly string[]): string[] {
  const verified = new Set(verification.results.filter(result => result.status === 'VERIFIED').map(result => result.id));
  return ledger.entries.filter(entry => verified.has(entry.id) &&
    (`${entry.action}:${entry.network}` === key && adapters.includes(entry.adapter) || entry.alsoCovers?.includes(key))).map(entry => entry.id);
}

/** Operations the repository implements outside the strategy grammar, and capabilities it does not implement, with their code facts. */
const OTHER_ROWS: readonly (Omit<CertificationRow, 'liveEvidence' | 'status' | 'reason'> & { readonly implemented: boolean; readonly why: string })[] = [
  { id: 'remove-liquidity-solana-devnet', action: 'remove_liquidity', network: 'solana-devnet', destinationNetwork: null, funds: 'TEST_FUNDS',
    protocols: ['orca.whirlpools-devnet-liquidity'], flow: 'orca-liquidity', webRuntime: 'solana-pool', ownerWalletExecutionImplemented: true,
    channels: { canvas: true, approve: false, copilot: false, mcp: false, telegram: false, whatsapp: 'POLICY_BLOCKED', developerApi: false }, agentRollout: null,
    registryEvidence: null, implemented: true, why: 'Orca decrease/exit (MANAGE_SOLANA_POSITION) in the Canvas only; the strategy grammar has no remove action.' },
  // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: managing an existing position (collect fees, partial withdrawal, exit [and close]) through the canonical
  // pipeline: the Editor stages (Canvas) and Web Chat author MANAGE_LIQUIDITY_POSITION, whose canonical node names the operation; one owner-signed
  // transaction per operation. MCP, Telegram and the Developer API have no position-management tool or schema in this build (not offered).
  ...([['remove_liquidity', 'remove-liquidity', 'Partial withdrawal (any share the owner chooses) or full exit'],
    ['collect_liquidity_fees', 'collect-liquidity-fees', 'Collect owed tokens and fees (liquidity unchanged)']] as const).flatMap(([action, slug, what]) => [
    { id: `${slug}-solana`, action, network: 'solana', destinationNetwork: null, funds: 'REAL_FUNDS' as const,
      protocols: ['orca.whirlpools-mainnet-liquidity'], flow: 'orca-liquidity-mainnet', webRuntime: 'solana-pool', ownerWalletExecutionImplemented: true,
      channels: { canvas: true, approve: false, copilot: true, mcp: false, telegram: false, whatsapp: 'POLICY_BLOCKED' as const, developerApi: false }, agentRollout: null,
      registryEvidence: null, implemented: true,
      why: `${what} on the verified Orca SOL/USDC pool (an Orca exit always closes the position), for positions FloFi opened or the chain verifies as the owner's own; Canvas (Editor stages) and Web Chat, behind GRYLOO_ORCA_MAINNET and the owner-execution gate. MCP, Telegram and the Developer API cannot manage positions.` },
    ...(['base', 'arbitrum-one', 'ethereum', 'robinhood'] as const).map(network => ({
      id: `${slug}-${network}`, action, network, destinationNetwork: null, funds: 'REAL_FUNDS' as const,
      protocols: ['uniswap.v3'], flow: `${network === 'arbitrum-one' ? 'arbitrum' : network}-liquidity`, webRuntime: 'uniswap-pool', ownerWalletExecutionImplemented: true,
      channels: { canvas: true, approve: false, copilot: true, mcp: false, telegram: false, whatsapp: 'POLICY_BLOCKED' as const, developerApi: false }, agentRollout: null,
      registryEvidence: null, implemented: true,
      why: `${what} of the owner's Uniswap v3 position NFT on the network's verified catalog pool: one atomic NonfungiblePositionManager request (decrease + collect [+ burn only when the owner asks to close]); Canvas (Editor stages) and Web Chat, behind the network's liquidity runtime and owner-execution gate. MCP, Telegram and the Developer API cannot manage positions.` })),
  ]),
  ...(['base-sepolia', 'ethereum-sepolia'] as const).map(network => ({
    id: `remove-liquidity-${network}`, action: 'remove_liquidity', network, destinationNetwork: null, funds: 'TEST_FUNDS' as const,
    protocols: ['uniswap.v3'], flow: null, webRuntime: null, ownerWalletExecutionImplemented: false,
    channels: { canvas: false, approve: false, copilot: false, mcp: false, telegram: false, whatsapp: 'POLICY_BLOCKED' as const, developerApi: false }, agentRollout: null,
    registryEvidence: null, implemented: false, why: 'Position management runs on the catalog mainnets only (UNISWAP_POSITION_NETWORK_UNSUPPORTED); the testnet engines mint initialized-pool positions only.' })),
  { id: 'swap-then-add-liquidity-solana-devnet', action: 'swap_then_add_liquidity', network: 'solana-devnet', destinationNetwork: null, funds: 'TEST_FUNDS',
    protocols: ['orca.whirlpools-devnet', 'orca.whirlpools-devnet-liquidity'], flow: 'solana-composition', webRuntime: 'solana-composition', ownerWalletExecutionImplemented: true,
    channels: { canvas: true, approve: false, copilot: false, mcp: false, telegram: false, whatsapp: 'POLICY_BLOCKED', developerApi: false }, agentRollout: null,
    registryEvidence: null, implemented: true, why: 'The registered bound composition (swap output bound into the position), Canvas only.' },
  { id: 'sequence-confirm-each-step', action: 'sequence', network: 'any (per step)', destinationNetwork: null, funds: 'TEST_FUNDS',
    protocols: ['per step'], flow: 'workflow-run', webRuntime: 'per step', ownerWalletExecutionImplemented: true,
    channels: { canvas: false, approve: true, copilot: false, mcp: true, telegram: true, whatsapp: 'POLICY_BLOCKED', developerApi: true }, agentRollout: null,
    registryEvidence: null, implemented: true, why: 'Durable workflow runs (migration 0015), one approval, one wallet confirmation per step; off unless FLOFI_WORKFLOW_RUNS=enabled.' },
  { id: 'sequence-bound-amounts-confirm-mode', action: 'sequence_bound_amounts', network: 'any (per step)', destinationNetwork: null, funds: 'TEST_FUNDS',
    protocols: ['per step'], flow: 'workflow-run', webRuntime: 'per step', ownerWalletExecutionImplemented: true,
    channels: { canvas: false, approve: true, copilot: false, mcp: true, telegram: true, whatsapp: 'POLICY_BLOCKED', developerApi: true }, agentRollout: null,
    registryEvidence: null, implemented: true, why: 'Confirm-each-step steps and later user-funded groups resolve min(cap, reconciled received) from the producer step (BUILD-CROSSCHAIN-UNIVERSAL-001); a same-group dependent step spends the producer\'s signed guaranteed minimum (BUILD-FLOFI-UNIVERSAL-WORKFLOW-002).' },
  { id: 'sequence-delegated-single-authorization', action: 'sequence_delegated', network: 'base-sepolia, ethereum-sepolia (Uniswap swaps only)', destinationNetwork: null, funds: 'TEST_FUNDS',
    protocols: ['uniswap.v3'], flow: null, webRuntime: null, ownerWalletExecutionImplemented: false,
    channels: { canvas: false, approve: false, copilot: false, mcp: false, telegram: false, whatsapp: 'POLICY_BLOCKED', developerApi: false }, agentRollout: null,
    registryEvidence: 'MOCKED', implemented: false, why: 'EXECUTOR_FUNDED_GAS_RETIRED: the delegated executor (a FloFi-controlled KMS address) sent and paid for every step; retired by BUILD-FLOFI-UNIVERSAL-WORKFLOW-002 (invariant S1, FloFi never funds user gas) and never offered.' },
  // BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: execution groups the owner's own wallet authorizes and pays for (migration 0023).
  { id: 'sequence-user-funded-groups', action: 'sequence_user_funded', network: 'ethereum, base, arbitrum-one (EIP-5792 batches: USDC⇄WETH Uniswap v3, Aave V3 supply/borrow, transfers); robinhood (transfers); solana (sign-all: transfers, Jupiter swaps); any other step through its own flow',
    destinationNetwork: null, funds: 'REAL_FUNDS', protocols: ['eip-5792', 'erc-4337 v0.7 (owner account, no paymaster)', 'wallet-standard solana:signTransaction'], flow: 'workflow-run',
    webRuntime: 'per group', ownerWalletExecutionImplemented: true,
    channels: { canvas: false, approve: true, copilot: false, mcp: true, telegram: true, whatsapp: 'POLICY_BLOCKED', developerApi: false }, agentRollout: null,
    registryEvidence: 'MOCKED', implemented: true, why: 'User-funded execution groups: one wallet interaction per group, the owner\'s wallet pays every fee (S1); off unless FLOFI_USER_FUNDED_EXECUTION=enabled; MOCKED end-to-end only — no owner-signed mainnet execution recorded.' },
  // P0 catalog reliability: the former aggregate `bridge-evm-solana` row is superseded by the eight per-direction Solana ⇄ EVM catalog rows
  // (strategy-examples.ts), each classified from the registries and the ledger like every other row.
];

export function certificationMatrix(ledger: Ledger, verification: LiveVerification): readonly CertificationRow[] {
  const capabilities = codeCapabilities('ENGINEERING');
  const rows = STRATEGY_EXAMPLES.map(({ id, strategy }, index): CertificationRow => {
    const capability = capabilities[index]!, composed = composeStrategy(strategy);
    if (!composed.ok) throw new Error(`CERTIFICATION_EXAMPLE_INVALID ${id}`);
    const network = strategyNetwork(strategy), destination = strategy.action === 'bridge' ? strategy.destinationNetwork : null;
    // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: a Batch Payment has no per-card browser runtime; it runs only as one atomic user-funded group of the
    // shared workflow run (the Editor's whole-workflow Review and /approve).
    // BitcoinSend handles this one-card flow directly after a fresh wallet proof and review.
    // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: so does a Bitcoin-origin conversion (the Bridge from Bitcoin panel, its `btcx-` run on the same flow).
    // BUILD-BITCOIN-WALLET-005 (P04): and a native BTC Batch Payment (one transaction, on the same card and flow).
    const nativeBitcoin = isBitcoinPayment(strategy) || isBitcoinOriginBridge(strategy);
    const webRuntime = nativeBitcoin ? 'bitcoin-transfer' : strategy.action === 'batch_payment' ? 'per group' : selectOwnerRuntime(composed.workflow as Workflow, PRODUCTION_ROUTING).kind;
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Solana lending row is gated by its own protocol's rollout.
    const protocol = 'protocol' in strategy && typeof strategy.protocol === 'string' ? strategy.protocol : undefined;
    const agents = agentRolloutAllows(strategy.action, network, undefined, protocol), real = capability.funds === 'REAL_FUNDS';
    const key = destination ? `${strategy.action}:${network}→${destination}` : `${strategy.action}:${network}`;
    const liveEvidence = verifiedEntries(ledger, verification, key, capability.adapters);
    const implemented = capability.ownerWalletExecutionImplemented;
    const status: CertificationStatus = !implemented ? 'NOT_IMPLEMENTED' : webRuntime === null ? 'BROKEN' : liveEvidence.length ? 'LIVE_CERTIFIED' : 'IMPLEMENTED_UNCERTIFIED';
    const reason = status === 'NOT_IMPLEMENTED' ? 'No owner-wallet execution in code for this environment.'
      : status === 'BROKEN' ? 'Implemented and handed off, but no web runtime serves it.'
      : status === 'LIVE_CERTIFIED' ? `Owner-signed public execution re-verified read-only at ${verification.checkedAt.slice(0, 10)} (historical; not re-run on this release).`
      : real ? 'Implemented; no owner-signed mainnet execution has ever been recorded.' : 'Implemented; no owner-signed public execution recorded for this exact path.';
    return { id, action: strategy.action, network, destinationNetwork: destination, funds: capability.funds, protocols: capability.adapters,
      flow: strategy.action === 'batch_payment' && !nativeBitcoin ? 'workflow-run' : strategyFlow(strategy),
      webRuntime, ownerWalletExecutionImplemented: implemented,
      channels: { canvas: webRuntime !== null, approve: webRuntime !== null, copilot: agents, mcp: agents, telegram: agents, whatsapp: 'POLICY_BLOCKED', developerApi: (!real || nativeBitcoin) && agents },
      agentRollout: agents ? null : pendingAgentCapability(strategy.action, network, protocol), registryEvidence: capability.demonstratedEvidence, liveEvidence, status, reason };
  });
  const others = OTHER_ROWS.map(({ implemented, why, ...row }): CertificationRow => {
    const liveEvidence = verifiedEntries(ledger, verification, `${row.action}:${row.network}`, row.protocols.length ? [row.protocols.join(' + ')] : []);
    const status: CertificationStatus = !implemented ? 'NOT_IMPLEMENTED' : liveEvidence.length ? 'LIVE_CERTIFIED' : 'IMPLEMENTED_UNCERTIFIED';
    return { ...row, liveEvidence, status, reason: status === 'LIVE_CERTIFIED' ? `${why} Owner-signed public execution re-verified read-only (historical).` : why };
  });
  return [...rows, ...others];
}
