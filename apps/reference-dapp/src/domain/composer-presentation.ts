// SPDX-License-Identifier: AGPL-3.0-only
import { batchPaymentDetails } from './batch-payment-authoring';
import type { ReviewContext, ReviewResult } from '@defi-workflow-engine/reference-linter';
import { liquidityDetails } from '@defi-workflow-engine/reference-linter';
import { workflowDependencyOrder } from '@defi-workflow-engine/workflow-contracts';
import type { Workflow } from './initial-workflow';
import type { Command } from './commands';
import { shellChainLabel } from './product-shell';
import { swapDetails, formatHumanAmount } from './swap-authoring';
import { supplyDetails, borrowDetails, repayDetails, withdrawDetails } from './supply-authoring';
import { lendingDetails, lendingCanvasEdges } from './lending-authoring';
import { bridgeDetails } from './bridge-authoring';
import { routerDetails } from './router-authoring';
import { universalBridgeDetails } from './universal-bridge-authoring';
import { solanaSwapDetails, solanaSwapLabels, solanaSideShown } from './jupiter-authoring';
import { solanaLiquidityDetails } from './solana-liquidity-authoring';
import { uniswapLiquidityDetails } from './uniswap-liquidity-authoring';
import { robinhoodLiquidityDetails } from './robinhood-liquidity-authoring';
import { transferDetails } from './robinhood-transfer-authoring';
import { catalogSwapDetails } from './catalog-swap-authoring';
import { liquidityPositionSummaryOf, type LiquidityPositionSummary } from './liquidity-position-summary';
import { solanaLendingDetails } from './solana-lending-authoring';
import { jupiterPerpsDetails, jupiterPerpsTitle } from './jupiter-perps-authoring';
import { canonicalContent } from './step-content';

/** Display projections only. No editable values, validation rules or execution states live here. */
export function composerActions(workflow: Workflow) {
  return workflowDependencyOrder(workflow.nodes).filter(node => !node.actionType.startsWith('mock-'));
}
/** Identify the card for an existing Supply edit without changing proposal acceptance. */
export function supplyProposalTarget(workflow: Workflow, command: Command): string | null {
  if (command.type === 'SET_SUPPLY') return workflow.nodes.find(node => node.nodeId === command.nodeId && node.actionType === 'supply')?.nodeId ?? null;
  const lending = command.type === 'AUTHOR_LENDING' ? lendingDetails(workflow) : null;
  if (command.type === 'AUTHOR_LENDING' && lending && command.input.borrow === lending.borrow
    && command.input.slippage === lending.slippage && command.input.owner === lending.owner) return 'lending-supply';
  return null;
}
/** Match single-amount card proposals while retaining the original commands and linkage. */
export function singleAmountProposalTarget(workflow: Workflow, command: Command, preferredId?: string): string | null {
  const composition = command.type === 'AUTHOR_LENDING' ? lendingDetails(workflow) : null;
  if (preferredId === 'lending-borrow' && command.type === 'AUTHOR_LENDING' && composition
    && command.input.supply === composition.supply && command.input.slippage === composition.slippage
    && command.input.owner === composition.owner) return 'lending-borrow';
  const supply = supplyProposalTarget(workflow, command);
  if (supply) return supply;
  if (command.type === 'SET_BORROW' || command.type === 'SET_REPAY' || command.type === 'SET_WITHDRAW') {
    const action = command.type === 'SET_BORROW' ? 'borrow' : command.type === 'SET_REPAY' ? 'repay' : 'withdraw';
    return workflow.nodes.find(node => node.nodeId === command.nodeId && node.actionType === action)?.nodeId ?? null;
  }
  const lending = command.type === 'AUTHOR_LENDING' ? lendingDetails(workflow) : null;
  return command.type === 'AUTHOR_LENDING' && lending && command.input.supply === lending.supply
    && command.input.slippage === lending.slippage && command.input.owner === lending.owner ? 'lending-borrow' : null;
}
const actionLabels: Record<string, string> = {
  'asset.swap.exact-input': 'Swap', 'asset.bridge': 'Bridge',
  'asset.liquidity.concentrated': 'Pool / Liquidity', 'asset.liquidity.uniswap-v3': 'Pool / Liquidity',
  'asset.liquidity.prepare': 'Prepare liquidity', 'asset.transfer': 'Send', 'asset.transfer.batch': 'Batch Payment',
  supply: 'Supply', borrow: 'Borrow', repay: 'Repay', withdraw: 'Withdraw',
};
const providerLabels: Record<string, string> = {
  'aave-v3': 'Aave V3', uniswap: 'Uniswap', 'uniswap-v3': 'Uniswap V3', weth9: 'WETH9',
  'lifi.rest': 'LI.FI', lifi: 'LI.FI', 'across.direct': 'Across',
  'flofi.router': 'Cross-chain Router', 'flofi.router.universal': 'Universal Router', 'cow-protocol': 'CoW Protocol',
  'solana.system-transfer': 'System Program', 'solana.spl-transfer': 'SPL Token',
  'evm.native-transfer': 'Wallet send', 'evm.token-transfer': 'Token transfer', 'evm.batch-payment': 'Wallet batch',
  // KAN-20: the Solana Batch Payment is the same card: one wallet, one atomic transaction.
  'solana.batch-payment': 'Wallet batch',
  // BUILD-BITCOIN-WALLET-005 (P04): and the Bitcoin one: one wallet, one transaction with an output per payment.
  'bitcoin.batch-payment': 'Wallet batch',
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the two Solana lending adapters (never "Jupiter" alone: that is the swap aggregator).
  'kamino.klend': 'Kamino Lend', 'kamino-lend': 'Kamino Lend', 'jupiter.lend': 'Jupiter Lend', 'jupiter-lend': 'Jupiter Lend',
};
/** MASTER-003 P10: a routing provider by its id, as FloFi names it; null for any other id (never shown raw). */
const ROUTE_PROVIDERS: ReadonlyMap<string, string> = new Map([['relay', 'Relay'], ['mayan', 'Mayan'], ['across', 'Across'], ['lifi', 'LI.FI'], ['layerzero', 'LayerZero']]);
export const routeProviderName = (id: string | null | undefined): string | null => ROUTE_PROVIDERS.get(id ?? '') ?? null;
type Step = Workflow['nodes'][number];
type RouteRecord = { readonly workflow: { readonly workflowId: string; readonly nodes: readonly { readonly nodeId: string }[] };
  readonly review: { readonly nodeId: string; readonly route: { readonly provider?: string; readonly routingProvider?: string } } };
/** The step alone: what it does, without the order it runs in. */
const stepContent = (step: object) => canonicalContent({ ...step, dependencies: [] });
/** MASTER-003 P10: the one provider a bridge step itself asks for ("via Relay"); null while FloFi compares several, and for any other step. */
export const namedRoute = (node: Step): string | null => routeProviderName((universalBridgeDetails(node)?.routing ?? routerDetails(node)?.routing)?.toLowerCase());
/**
 * MASTER-003 P10: the route a bridge step was given: the provider of the Review recorded for exactly this step, as its runtime receives it (`served`, the workflow being
 * run: a later step of a sequence spends what arrived). No Review yet, another step, or a step edited since: null, and the step keeps its router's name. An expired
 * Review keeps its route until a fresh one replaces it. Display only.
 */
export function selectedRoute(served: Pick<Workflow, 'workflowId' | 'nodes'>, node: Step, record: RouteRecord | null | undefined): string | null {
  if (record?.review.nodeId !== node.nodeId || record.workflow.workflowId !== served.workflowId) return null;
  const reviewed = record.workflow.nodes.find(item => item.nodeId === node.nodeId);
  if (!reviewed || stepContent(reviewed) !== stepContent(served.nodes.find(item => item.nodeId === node.nodeId) ?? node)) return null;
  return routeProviderName(record.review.route.provider ?? record.review.route.routingProvider);
}
/** The routes a workflow's steps were given, each with the step's own content it was given for. */
export type StepRoutes = { readonly workflowId: string; readonly steps: Readonly<Record<string, { readonly step: string; readonly route: string }>> };
/**
 * MASTER-003 P10: those routes after another reading of the records. A record belongs to the step running now, so an earlier step of the plan keeps the route it ran with
 * while it is unchanged; an edited or removed step, or another workflow, keeps none. The same object when nothing changed.
 */
export function nextStepRoutes(previous: StepRoutes | null, workflow: Workflow, served: Workflow, records: readonly (RouteRecord | null | undefined)[]): StepRoutes | null {
  const kept = previous?.workflowId === workflow.workflowId ? previous.steps : {}, steps: Record<string, { readonly step: string; readonly route: string }> = {};
  for (const node of workflow.nodes) {
    const before = kept[node.nodeId], selected = records.map(record => selectedRoute(served, node, record)).find(Boolean);
    if (!selected && !before) continue;
    const step = stepContent(node), route = selected ?? (before!.step === step ? before!.route : null);
    if (route) steps[node.nodeId] = before?.step === step && before.route === route ? before : { step, route };
  }
  const ids = Object.keys(steps);
  if (!ids.length) return null;
  return previous?.steps === kept && ids.length === Object.keys(kept).length && ids.every(id => steps[id] === kept[id]) ? previous : { workflowId: workflow.workflowId, steps };
}
/** What the chat's plan names a bridge step by: the route it was given, else the one it asks for; null for any other step (its own provider stands). */
export const stepRoute = (routes: StepRoutes | null, node: Step): string | null => routes?.steps[node.nodeId]?.route ?? namedRoute(node);
/** What a Canvas card, the Simulate panel, the Review and the chat say about one step (display only). */
export type ComposerSummary = { action: string; provider: string; chain: string; amount: string; detail: string | undefined; bridgePair: string | undefined; linked: boolean;
  liquidityValues?: { amount: string; token: string }[];
  /** BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the step manages an existing position (its management marker); it never deposits. */
  position?: LiquidityPositionSummary;
  /**
   * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: what `amount` means when it is not the exact amount moved — a FULL repay's spending ceiling
   * (`MAXIMUM`) or a FULL withdrawal's expected amount (`EXPECTED`, the protocol withdraws the whole position). Absent: exact.
   */
  amountKind?: 'MAXIMUM' | 'EXPECTED';
  risk: string | undefined };
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Solana lending step's detail line. An EXACT step names its market; a FULL repay says it repays the
 * whole debt and spends at most its amount (the owner's ceiling, never "the" amount: whether any debt is left is confirmed after it lands); a
 * FULL withdrawal says it withdraws everything and that its amount is only the expected one. `amount` is null while a card's amount is empty.
 */
export function solanaLendingDetailLine(step: { readonly action: string; readonly mode: 'EXACT' | 'FULL' }, amount: string | null, tail: string): string {
  if (step.mode !== 'FULL' || (step.action !== 'repay' && step.action !== 'withdraw')) return tail;
  if (step.action === 'repay') return amount ? `Repay all · spends at most ${amount} · ${tail}` : `Repay all · ${tail}`;
  return amount ? `Withdraw all · expected ${amount} · ${tail}` : `Withdraw all · ${tail}`;
}
export const solanaLendingAmountKind = (step: { readonly action: string; readonly mode: 'EXACT' | 'FULL' }): ComposerSummary['amountKind'] =>
  step.mode !== 'FULL' ? undefined : step.action === 'repay' ? 'MAXIMUM' : step.action === 'withdraw' ? 'EXPECTED' : undefined;
export function composerSummary(workflow: Workflow, node: Workflow['nodes'][number], context: ReviewContext): ComposerSummary {
  // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a position-management step names its operation and its position ("Remove 50% of liquidity · Uniswap v3
  // position #123"), never "Pool / Liquidity" with the node's descriptive maxima as if they were deposited (no deposit inputs, no pool editing).
  const managed = liquidityPositionSummaryOf(node);
  if (managed) return { action: managed.title, provider: managed.provider, chain: shellChainLabel(node.chainId), amount: managed.subject, detail: managed.pair ?? undefined,
    bridgePair: undefined, linked: false, position: managed, risk: undefined };
  // BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: a Jupiter Perps step names its direction, market, input collateral and leverage (an open) or the
  // position it closes in full. Read before the swap and lending readers, which never describe it.
  const perps = jupiterPerpsDetails(node);
  if (perps) return { action: jupiterPerpsTitle(perps), provider: perps.provider, chain: shellChainLabel(node.chainId),
    amount: perps.operation === 'open' ? `${perps.collateral} ${perps.collateralSymbol}` : 'Full position',
    detail: perps.operation === 'open' ? `${perps.marketLabel} · ${perps.leverage}x` : perps.marketLabel, bridgePair: undefined, linked: false,
    risk: perps.operation === 'open' ? 'Liquidation risk' : undefined };
  // A Robinhood Chain catalog swap between USDG and an official Stock Token is a Stocks card in either direction.
  const catalogSwap = catalogSwapDetails(node);
  const action = catalogSwap?.stockSide ? 'Stocks' : actionLabels[node.actionType] ?? 'Action';
  const lending = lendingDetails(workflow);
  const swap = swapDetails(node, context), solana = solanaSwapDetails(node);
  const router = routerDetails(node), bridge = bridgeDetails(node), universal = universalBridgeDetails(node);
  const uni = uniswapLiquidityDetails(node), orca = solanaLiquidityDetails(node), rhPool = robinhoodLiquidityDetails(node);
  const position = liquidityDetails(node, context);
  const supply = lending ? null : supplyDetails(node as Parameters<typeof supplyDetails>[0]);
  const borrow = lending ? null : borrowDetails(node as Parameters<typeof borrowDetails>[0]);
  const repay = lending ? null : repayDetails(node as Parameters<typeof repayDetails>[0]);
  const withdraw = lending ? null : withdrawDetails(node as Parameters<typeof withdrawDetails>[0]);
  const transfer = transferDetails(node as Parameters<typeof transferDetails>[0]);
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: a Batch Payment states its exact total and how many recipients it pays.
  const batch = batchPaymentDetails(node as Parameters<typeof batchPaymentDetails>[0]);
  const money = supply ?? borrow ?? repay ?? withdraw;
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend step names its own asset amount and market (the Aave readers answer null).
  const solanaLending = lending ? null : solanaLendingDetails(node);
  const providers = node.adapterConstraints.adapters.map(adapter => adapter.id);
  const protocols = node.adapterConstraints.protocols;
  const provider = solana ? solanaSwapLabels(solana.network).provider : uni?.provider ?? orca?.provider ?? rhPool?.provider ??
    [...new Set((providers.length ? providers : protocols).map(id => providerLabels[id] ?? id))].join(' / ');
  const destination = node.inputs.find(input => input.name === 'asset-out');
  const destinationChain = destination?.kind === 'ASSET' ? destination.value.chainId : null;
  const chain = universal ? `${universal.sourceLabel} → ${universal.destinationLabel}` : router ? `${router.source} → ${router.destination}` : destinationChain && destinationChain !== node.chainId
    ? `${shellChainLabel(node.chainId)} → ${shellChainLabel(destinationChain)}` : shellChainLabel(node.chainId);
  const linked = node.inputs.some(input => input.kind === 'OUTPUT_REFERENCE');
  const amount = lending ? `${node.actionType === 'supply' ? lending.supply : lending.borrow} USDC` : money ? `${money.amount} ${money.asset}` :
    solanaLending ? `${solanaLending.amount} ${solanaLending.asset.symbol}` : transfer ? `${transfer.amount} ${transfer.asset}` : batch ? `${batch.total} ${batch.asset}` : universal ? `${universal.amount} ${universal.inputSymbol}` : router ? `${router.amount} ${router.token}` : bridge ? `${bridge.amount} USDC` :
    solana ? `${solana.amount} ${solanaSideShown(solana.from)}` : swap ? `${swap.amount} ${swap.from}` : catalogSwap ? `${catalogSwap.amount} ${catalogSwap.from}` :
    uni ? `${uni.maxUsdc} USDC + ${uni.maxWeth} WETH` : rhPool ? `${rhPool.amountA} ${rhPool.tokenA} + ${rhPool.amountB} ${rhPool.tokenB}` : orca ? orcaAmount(orca) :
    position ? `${formatHumanAmount(position.amountWeth, 'WETH', context)} WETH + ${formatHumanAmount(position.amountUsdc, 'USDC', context)} USDC` :
    linked ? 'Amount from linked step' : 'Amount not available';
  const detail = batch ? `${batch.payments.length} recipients` : solanaLending ? solanaLendingDetailLine(solanaLending, `${solanaLending.amount} ${solanaLending.asset.symbol}`, solanaLending.label) : solana ? `${solanaSideShown(solana.from)} → ${solanaSideShown(solana.to)}` : swap ? `${swap.from} → ${swap.to}` : catalogSwap ? `${catalogSwap.from} → ${catalogSwap.to}` :
    lending && node.actionType === 'asset.swap.exact-input' ? 'Borrowed USDC → WETH' :
    uni ? 'USDC / WETH' : rhPool ? `${rhPool.tokenA} / ${rhPool.tokenB}` : orca ? `SOL / ${orca.tokenB}` : position ? 'WETH / USDC' : undefined;
  // The router pair names both assets (BUILD-RH-002: USDC → USDG into Robinhood Chain); legacy bridge readers describe USDC on both ends.
  const bridgePair = universal ? `${universal.inputSymbol} → ${universal.outputSymbol}` : router ? `${router.token} → ${router.destinationToken}` : bridge ? 'USDC → USDC' : undefined;
  const liquidityValues = uni ? [{ amount: uni.maxUsdc, token: 'USDC' }, { amount: uni.maxWeth, token: 'WETH' }]
    : rhPool ? [{ amount: rhPool.amountA, token: rhPool.tokenA }, { amount: rhPool.amountB, token: rhPool.tokenB }]
    : orca ? [{ amount: orca.maxSol, token: 'SOL' }, { amount: orca.maxDevUsdc, token: orca.tokenB }]
    : position ? [{ amount: formatHumanAmount(position.amountWeth, 'WETH', context), token: 'WETH' }, { amount: formatHumanAmount(position.amountUsdc, 'USDC', context), token: 'USDC' }] : undefined;
  // A Jupiter Lend Earn withdrawal changes no collateral (an Earn deposit is never collateral).
  const risk = node.actionType === 'borrow' ? 'Variable debt' : node.actionType === 'withdraw' && (!solanaLending || solanaLending.collateralEligible) ? 'Collateral change' : undefined;
  const amountKind = solanaLending ? solanaLendingAmountKind(solanaLending) : undefined;
  return { action, provider, chain, amount, detail, bridgePair, linked, ...(liquidityValues ? { liquidityValues } : {}), ...(amountKind ? { amountKind } : {}), risk };
}

/** Existing lint findings distinguish authoring problems from later quote/simulation gates. */
export function composerNodeState(review: ReviewResult | null, nodeId: string) {
  const findings = review?.findings.filter(finding => finding.nodeId === nodeId) ?? [];
  const authoring = findings.filter(finding => finding.field !== 'expectedOutputs' && !/SIMULATION_REQUIRED$/.test(finding.code));
  const block = authoring.find(finding => finding.severity === 'BLOCK');
  const warning = authoring.find(finding => finding.severity === 'WARNING');
  return { findings, status: block ? 'Needs attention' : warning ? 'Warning' : review ? 'Configured' : 'Draft',
    tone: block ? 'invalid' : warning ? 'warning' : 'neutral',
    message: (block ?? warning)?.message,
    next: findings.some(finding => finding.field === 'expectedOutputs' || /SIMULATION_REQUIRED$/.test(finding.code)) ? 'Simulation / review required' : undefined };
}

/** Only actual resource edges and dependencies; adjacent independent actions are never connected. */
export function composerConnections(workflow: Workflow) {
  const lending = lendingCanvasEdges(workflow);
  if (lending) return lending;
  const visible = new Set(composerActions(workflow).map(node => node.nodeId));
  const pairs = new Map<string, { id: string; source: string; target: string; label: string }>();
  for (const node of workflow.nodes) for (const source of node.dependencies) {
    if (visible.has(source) && visible.has(node.nodeId)) {
      const id = `${source}-${node.nodeId}`;
      pairs.set(id, { id, source, target: node.nodeId, label: 'After previous step' });
    }
  }
  for (const edge of workflow.resourceEdges) {
    if (!visible.has(edge.fromNodeId) || !visible.has(edge.toNodeId)) continue;
    const id = `${edge.fromNodeId}-${edge.toNodeId}`;
    const label = edge.outputId === 'swap-input' ? 'Swap input' : edge.outputId === 'liquidity-usdc' ? 'Liquidity USDC' :
      edge.outputId === 'liquidity-weth' ? 'Liquidity WETH' : edge.inputName === 'weth-from-swap' ? 'WETH output' : 'Linked output';
    const previous = pairs.get(id);
    pairs.set(id, { id, source: edge.fromNodeId, target: edge.toNodeId,
      label: previous && previous.label !== 'After previous step' ? `${previous.label} · ${label}` : label });
  }
  return [...pairs.values()];
}

/** A bound position names where the swapped token comes from: the swap's reconciled output, capped by the owner's maximum. */
function orcaAmount(orca: NonNullable<ReturnType<typeof solanaLiquidityDetails>>): string {
  const fromSwap = (cap: string, symbol: string) => orca.source!.fullOutput ? `all ${symbol} from the swap` : `up to ${cap} ${symbol} from the swap`;
  if (!orca.source) return `${orca.maxSol} SOL + ${orca.maxDevUsdc} ${orca.tokenB}`;
  return orca.source.token === 1 ? `${orca.maxSol} SOL + ${fromSwap(orca.maxDevUsdc, 'devUSDC')}` : `${fromSwap(orca.maxSol, 'SOL')} + ${orca.maxDevUsdc} devUSDC`;
}
