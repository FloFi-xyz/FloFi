// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: what an automation proposes, and why it can never change silently.
 *
 * An automation's action is BOUND BY VALUE to one canonical StrategySpec and its workflow hash (the same composition, IR and hash
 * as FloFi's app, MCP, the Developer API and Channels), together with the engine version that composed it. When it was created from
 * a saved workflow (migration 0008), the binding also records that document's id, hash and version — as provenance and as a tripwire,
 * never as a live reference:
 *
 *   saved workflow edited (hash or version differs) or gone   →  WORKFLOW_CHANGED: no proposal until the owner rebinds explicitly
 *   the engine no longer reproduces the bound hash             →  STRATEGY_STALE: no proposal until the owner rebinds
 *
 * So "weekly buy 50" can never become "weekly buy 500" because somebody edited the saved workflow: the automation keeps proposing 50
 * (or nothing, while flagged), and only the owner's rebind — re-checked against the limits — changes the binding.
 *
 * A saved workflow can be bound when it is exactly one EVM swap FloFi's engine reproduces node for node (`strategyOfSavedWorkflow`);
 * anything else is `AUTOMATION_WORKFLOW_NOT_REPRESENTABLE` and nothing nearby is substituted.
 *
 * KAN-114: beside a swap and a native Bitcoin route, exactly one more action binds: a deposit in an Aave V3 mainnet market (`supply.ts`). Borrow, repay, withdraw, Solana lending and a saved
 * workflow with a deposit stay refused.
 *
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001: any other operation or workflow FloFi prepares by hand binds whole, as the engine composes it (`plan.ts`), with every step's own network, asset, amount and
 * recipient. A saved workflow binds the same way when the engine reproduces every step of it (`editor/workflow-strategy.ts`).
 */
import { catalogAsset, ROBINHOOD_BASE_ASSETS, tokenListNetwork, type AssetCatalog } from '@defi-workflow-engine/action-registry';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { reviewContextForChain } from '@defi-workflow-engine/reference-linter';
import { savedWorkflowHash } from '../domain/saved-workflow.ts';
import { bitcoinRoute } from './assets.ts';
import { SWAP_ACTION, swapDetails } from '../domain/swap-authoring';
import { catalogSwapDetails } from '../domain/catalog-swap-authoring';
import { composeWorkflowBound, dappReviewContext } from '../engine/strategy-engine';
import { isStrategyWorkflow, type StrategyInput, type StrategySpec } from '../engine/strategy-spec';
import { ENGINE_VERSION } from '../platform/index.ts';
import { strategyTestNetworks } from '../platform/strategy.ts';
import { TEST_NETWORK_NOT_AVAILABLE } from '../domain/network-scope';
import { networkScope } from '../server/network-scope.ts';
import { registerNetworkCatalog } from '../domain/asset-catalogs.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import { prepareNetworkCatalogs, type CatalogNetworkId } from '../platform/catalogs.ts';
import { CATALOG_NETWORKS } from '../server/catalog-networks.ts';
import type { MarketToken } from './trigger.ts';
import { EXECUTION_ROUTES } from './assets.ts';
import { supplyOf } from './supply.ts';
import { readPlan } from './plan.ts';

/** An API instance or worker can start with only the pinned catalog. Prepare the same verified official
 * catalog used at authoring before binding or reproducing an exact token swap. Never load for an alert or watch. */
export async function prepareTokenCatalog(token: MarketToken): Promise<boolean> {
  if (token.network === 'solana') return true;
  const pinned = pinnedCatalog(token.network);
  return pinned && catalogAsset(pinned, { address: token.mint }) ? true : registerOfficialCatalog(token.network);
}
/** The code-pinned base assets of a catalog network: always resolvable, without a load. */
function pinnedCatalog(network: CatalogNetworkId): AssetCatalog | null {
  const chain = networkIdentity(network)?.chain;
  return network === 'robinhood' ? ROBINHOOD_BASE_ASSETS : chain ? tokenListNetwork(chain)?.pinned ?? null : null;
}
/** Only the official loader can reuse an unexpired catalog. A prior registration alone may be stale. */
async function registerOfficialCatalog(network: CatalogNetworkId): Promise<boolean> {
  try {
    registerNetworkCatalog(await officialCatalog(network));
    return true;
  } catch { return false; }
}
/** The catalog networks a bound swap can name (Solana assets are bound by mint and need no catalog). */
const CATALOG_SWAPS: readonly string[] = ['robinhood', 'base', 'arbitrum-one', 'ethereum'] satisfies CatalogNetworkId[];
/**
 * The same preparation for a bound action, whatever its rule observes (a recurring buy observes nothing). An EVM swap is bound by the symbol its official
 * catalog gives the exact contract, so an instance that holds only the pinned assets could not reproduce it and would call a valid rule stale. False
 * is a temporary catalog failure, never drift; the bound workflow hash still decides whether the action is the same one.
 */
export async function prepareBoundCatalog(strategy: StrategyInput | null): Promise<boolean> {
  const single = singleStrategy(strategy);
  // A plan names its assets anywhere in its steps: the official catalogs it needs are the ones an approval of it would load.
  if (strategy && single?.action !== 'swap') return composeWorkflowBound(strategy, undefined).ok ? true : prepareHandoffCatalogs(strategy);
  if (single?.action !== 'swap' || !CATALOG_SWAPS.includes(single.network)) return true;
  const network = single.network as CatalogNetworkId, pinned = pinnedCatalog(network);
  return pinned && [single.inputAsset, single.outputAsset].every(symbol => catalogAsset(pinned, { symbol })) ? true : registerOfficialCatalog(network);
}
/**
 * The same preparation for a Canvas workflow, before its swap nodes are read as automation steps (`automation-steps.ts`). Only a network whose swap names
 * an asset outside the pinned ones is loaded, each once. False: a catalog could not be read, so a refusal of such a swap says nothing about it.
 */
export async function prepareWorkflowCatalogs(workflow: unknown): Promise<boolean> {
  const nodes = (workflow as { nodes?: unknown } | null)?.nodes, networks = new Set<CatalogNetworkId>();
  if (!Array.isArray(nodes) || nodes.length > 64) return true;
  for (const node of nodes as readonly { actionType?: unknown; chainId?: unknown; inputs?: unknown }[]) {
    const network = node?.actionType === 'asset.swap.exact-input' && typeof node.chainId === 'string' ? networkIdentity(node.chainId)?.key : undefined;
    if (!network || !CATALOG_SWAPS.includes(network) || !Array.isArray(node.inputs)) continue;
    const pinned = pinnedCatalog(network as CatalogNetworkId);
    const addresses = (node.inputs as readonly { value?: { address?: unknown; asset?: { address?: unknown } } }[]).map(input => input?.value?.asset?.address ?? input?.value?.address)
      .filter((address): address is string => typeof address === 'string');
    if (!pinned || !addresses.every(address => catalogAsset(pinned, { address }))) networks.add(network as CatalogNetworkId);
  }
  return (await Promise.all([...networks].map(registerOfficialCatalog))).every(Boolean);
}
/** The official catalog of every network a workflow's cards are on, for a card that names an asset outside the pinned ones. False: one of them could not be read. */
export async function prepareEveryCatalog(workflow: unknown): Promise<boolean> {
  const nodes = (workflow as { nodes?: unknown } | null)?.nodes;
  if (!Array.isArray(nodes) || nodes.length > 64) return true;
  const networks = new Set((nodes as readonly { chainId?: unknown }[]).flatMap(node => { const key = typeof node?.chainId === 'string' ? networkIdentity(node.chainId)?.key : undefined; return key && CATALOG_SWAPS.includes(key) ? [key as CatalogNetworkId] : []; }));
  return (await Promise.all([...networks].map(registerOfficialCatalog))).every(Boolean);
}
/** A catalog network's verified official catalog, through its gated read-only loader only (never the network's RPC or swap runtime). */
function officialCatalog(network: CatalogNetworkId): Promise<AssetCatalog> {
  const { chain, mode, catalogFor } = CATALOG_NETWORKS[network];
  const source = mode(process.env);
  return source === 'off' ? Promise.reject(new Error('ASSET_CATALOG_UNAVAILABLE')) : catalogFor(source)(chain);
}
/**
 * The official catalogs a stored automation proposal names, loaded before `/approve` recomposes it on this API instance (the engine runtime's
 * `prepareCatalogs`): another replica may have opened it. Never throws; an unread catalog is refused there as temporary.
 */
export const prepareHandoffCatalogs = (strategy: unknown): Promise<boolean> => prepareNetworkCatalogs(strategy,
  Object.fromEntries((['robinhood', 'base', 'arbitrum-one', 'ethereum'] as const).map(network => [network, () => officialCatalog(network)])));

export type WorkflowSource = { readonly workflowId: string; readonly workflowHash: string; readonly version: number };
/** `strategy` is a v1 single action, or a v2 step list (a plan, or a delegated rule of BUILD-AUTOMATION-002). */
export type Binding = { readonly strategy: StrategyInput; readonly workflowHash: string; readonly engineVersion: string; readonly source: WorkflowSource | null };
/** The single-action strategy of a binding, or null for a step list. */
export const singleStrategy = (strategy: StrategyInput | null): StrategySpec | null => strategy && !isStrategyWorkflow(strategy) ? strategy : null;
type Refused = { readonly ok: false; readonly code: string };

/** The canonical form and hash of an automatable action (one swap, Bitcoin bridge or Aave deposit, or a plan), or a closed refusal. */
export function bindStrategy(input: unknown, source: WorkflowSource | null = null): { readonly ok: true; readonly binding: Binding } | Refused {
  const composed = composeWorkflowBound(input, undefined);
  if (!composed.ok) return { ok: false, code: composed.code };
  // BUILD-FLOFI-MAINNET-PRODUCT-001: the public product automates mainnet actions only.
  if (networkScope() !== 'ENGINEERING' && strategyTestNetworks(composed).length) return { ok: false, code: TEST_NETWORK_NOT_AVAILABLE };
  const step = composed.steps[0]!;
  // Only a swap has ever been repeated on a test network, by a local engineering server.
  if ((composed.steps.length !== 1 || step.strategy.action !== 'swap') && strategyTestNetworks(composed).length) return { ok: false, code: 'AUTOMATION_ACTION_UNSUPPORTED' };
  if (composed.steps.length !== 1 || step.strategy.action !== 'swap' && !bitcoinRoute(step.strategy) && !supplyOf(step.strategy)) {
    const plan = readPlan(composed.strategy);
    return plan.ok ? { ok: true, binding: { strategy: composed.strategy, workflowHash: composed.workflowHash, engineVersion: ENGINE_VERSION, source } } : { ok: false, code: plan.code };
  }
  return { ok: true, binding: { strategy: step.strategy, workflowHash: step.workflowHash, engineVersion: ENGINE_VERSION, source } };
}
/** The binding still reproduces with the current engine (same hash), or STRATEGY_STALE. */
export function verifyBinding(binding: Pick<Binding, 'strategy' | 'workflowHash'>): { readonly ok: true } | Refused {
  const composed = composeWorkflowBound(binding.strategy, binding.workflowHash);
  if (!composed.ok) return { ok: false, code: 'STRATEGY_STALE' };
  // An automation bound to a test network before FloFi became Mainnet-only proposes nothing more; it is never re-networked.
  return networkScope() !== 'ENGINEERING' && strategyTestNetworks(composed).length ? { ok: false, code: TEST_NETWORK_NOT_AVAILABLE } : { ok: true };
}
/** WORKFLOW_CHANGED when the source saved workflow is gone or no longer the exact document the automation was bound to. */
export function sourceDrift(source: WorkflowSource | null, current: { readonly workflowHash: string; readonly version: number } | null): string | null {
  if (!source) return null;
  return current && current.workflowHash === source.workflowHash && current.version === source.version ? null : 'WORKFLOW_CHANGED';
}

const SWAP_NETWORKS: Readonly<Record<string, Extract<StrategySpec, { action: 'swap' }>['network']>> = Object.freeze({ 'eip155:8453': 'base', 'eip155:84532': 'base-sepolia',
  'eip155:11155111': 'ethereum-sepolia', 'eip155:1': 'ethereum', 'eip155:42161': 'arbitrum-one', 'eip155:4663': 'robinhood' });
/** Networks whose swap node is the catalog swap (Base keeps its BUILD-002 swap node and the test networks theirs). */
const CATALOG_SWAP_NETWORKS = new Set(['ethereum', 'arbitrum-one', 'robinhood']);
/**
 * BUILD-FLOFI-AUTOMATION-MULTICHAIN-001: on the networks this build added, a saved workflow binds only an automation route's own pair (USDC ⇄ ETH or WETH on
 * Arbitrum One, USDG ⇄ ETH or WETH on Robinhood Chain; native ETH since BUILD-FLOFI-PRODUCTION-CORRECTIONS-001), never another catalog asset (a Stock
 * Token, a token-list asset) or an ETH ⇄ WETH wrap. Ethereum is unchanged.
 */
const ROUTE_PAIR_NETWORKS = new Set(['arbitrum-one', 'robinhood']);
const routePair = (network: string, from: string, to: string) => Object.values(EXECUTION_ROUTES).flat()
  .some(route => route.base !== 'BTC' && route.network === network && ((route.quote === from && route.base === to) || (route.base === from && route.quote === to)));
/** Key-order-independent JSON (a stored document comes back from JSONB with its keys reordered). */
const canonical = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v as object).sort().map(k => [k, (v as Record<string, unknown>)[k]])) : v);
const semantics = (node: Readonly<SemanticWorkflow['nodes'][number]> | Parameters<typeof swapDetails>[0]) => canonical({ actionType: node.actionType, chainId: node.chainId, inputs: node.inputs,
  userConstraints: node.userConstraints, adapterConstraints: node.adapterConstraints, requiredCapabilities: node.requiredCapabilities,
  failurePolicy: node.failurePolicy, requiredAuthorizationClass: node.requiredAuthorizationClass });
/** BUILD-AUTOMATION-002: the same node comparison, for the exact Canvas workflow (`workflow-steps.ts`). */
export const nodeSemantics = (node: { readonly [K in keyof SemanticWorkflow['nodes'][number]]: unknown }): string => semantics(node as Readonly<SemanticWorkflow['nodes'][number]>);
/**
 * The StrategySpec a saved workflow expresses, when it is exactly one EVM swap and FloFi's engine reproduces that node exactly
 * (asset identities, amount, slippage, protocols, failure policy and authorization class), plus the document's own hash.
 */
export function strategyOfSavedWorkflow(workflow: SemanticWorkflow): { readonly ok: true; readonly strategy: StrategySpec; readonly documentHash: string } | Refused {
  const actions = workflow.nodes.filter(n => !n.actionType.startsWith('mock-'));
  const node = actions.length === 1 ? actions[0]! : null;
  if (!node || node.actionType !== SWAP_ACTION) return { ok: false, code: 'AUTOMATION_WORKFLOW_NOT_REPRESENTABLE' };
  const network = SWAP_NETWORKS[node.chainId];
  if (!network) return { ok: false, code: 'AUTOMATION_WORKFLOW_NOT_REPRESENTABLE' };
  const context = network === 'base' ? dappReviewContext() : reviewContextForChain(node.chainId, dappReviewContext());
  const details = CATALOG_SWAP_NETWORKS.has(network) ? catalogSwapDetails(node) : swapDetails(node as Parameters<typeof swapDetails>[0], context);
  if (!details || details.slippage === null) return { ok: false, code: 'AUTOMATION_WORKFLOW_NOT_REPRESENTABLE' };
  if (ROUTE_PAIR_NETWORKS.has(network) && !routePair(network, details.from, details.to)) return { ok: false, code: 'AUTOMATION_WORKFLOW_NOT_REPRESENTABLE' };
  const strategy: StrategySpec = { version: 1, action: 'swap', network, inputAsset: details.from, outputAsset: details.to, amount: details.amount, slippageBps: details.slippage };
  const composed = composeWorkflowBound(strategy, undefined);
  if (!composed.ok || composed.steps.length !== 1) return { ok: false, code: 'AUTOMATION_WORKFLOW_NOT_REPRESENTABLE' };
  const reproduced = composed.steps[0]!.workflow.nodes.filter(n => !n.actionType.startsWith('mock-'));
  if (reproduced.length !== 1 || semantics(reproduced[0]!) !== semantics(node)) return { ok: false, code: 'AUTOMATION_WORKFLOW_NOT_REPRESENTABLE' };
  return { ok: true, strategy: composed.steps[0]!.strategy, documentHash: savedWorkflowHash(workflow) };
}
