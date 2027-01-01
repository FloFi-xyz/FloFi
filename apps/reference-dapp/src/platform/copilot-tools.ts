// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-INTELLIGENCE-001: the Copilot's read-only tools (shared platform: FloFi's chat and Channel Core run the same contracts) — the only platform functions a model may ask FloFi to run, each over FloFi's own
 * production registries, catalogs, engine and read-only route discovery:
 *
 *   get_capabilities    the Capability API profile of a network (or all), in this deployment's network scope
 *   resolve_asset       a written token on one network → canonical identity, ambiguity, currency (FIAT) or a closed failure
 *   find_routes         the universal router's read-only discovery for a pair and amount (every provider classified) + certified-route facts
 *   get_quote           the recommended executable route of that discovery, with provider provenance and observation time
 *   get_workflow_context / get_wallet_context  FloFi's sanitized context card the client sent (steps, pending proposal, public network context)
 *   validate_strategy   the deterministic validation of a typed strategy (the MCP contract), with its workflow hash
 *   plan_goal           FloFi's goal planner (registry-driven steps, reasons and alternatives) composed by the engine
 *   explain_failure     FloFi's own explanation of a closed failure code
 *   compare_lending_markets  BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the deterministic Kamino Lend / Jupiter Lend comparison (shared server read)
 *
 * Every name is allowlisted, every argument object is validated strictly here (exact keys, closed vocabularies, bounded strings) whatever the
 * model sent, every output is bounded and carries no secret, no wallet address and no executable data. Nothing here can author, simulate,
 * sign, submit or reach an arbitrary endpoint: route discovery is the platform's own fixed, read-only pipeline with public quote subjects.
 */
import { UNIVERSAL_NETWORKS, UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS, type UniversalNetworkKey } from '@defi-workflow-engine/workflow-contracts';
import { parseTokenAmount, formatTokenAmount } from '../domain/jupiter-authoring';
import { NETWORKS, networkIdentity } from '../domain/network-registry';
import { networkAllowed, type NetworkScope } from '../domain/network-scope';
import { bridgeOffers } from '../domain/authoring-capabilities';
import { copilotRejection } from '../domain/copilot-authoring';
import { failureText } from '../domain/copilot-conversation';
import { STRATEGY_ACTIONS, type NetworkId, type StrategyAction } from '../engine/strategy-spec';
import { supportedAssets } from '../engine/capability-catalog';
import { composeWorkflow, composeStrategy } from '../engine/strategy-engine';
import type { BuildEstimateResult } from '../domain/build-estimate';
import { actionAssetList, capabilityGap, networkCapabilityProfiles, networkCapabilityProfile, type NetworkCapabilityProfile } from '../domain/intelligence/capability-api';
import { lookupAsset } from '../domain/intelligence/asset-resolution';
import { GOAL_PREFERENCES, GOAL_USES, planGoal, type Goal } from '../domain/intelligence/goal-planner';
import { goalStrategy } from '../domain/intelligence/goal-strategy';
import { COPILOT_V1_PARTS, type CopilotLiquidityAction } from '../domain/copilot-intent';
import type { CopilotContextCard } from '../domain/intelligence/operational-state';
import { validateStrategy } from './strategy';
import { TOOL_CATALOGUE } from './tool-catalogue';
import { SOLANA_LENDING_ASSETS } from '@defi-workflow-engine/action-registry';

/** The fields of the platform's universal discovery result the tools read (`server/universal-router/discovery.ts` produces it). */
export type RouteDiscovery = { readonly observedAt: string; readonly status: string; readonly quoteSubjects: string; readonly recommended: number | null;
  readonly candidates: readonly { readonly provider: string; readonly bridge: string; readonly status: string; readonly executableBy: string | null;
    readonly expectedOutput: string | null; readonly minimumOutput: string | null; readonly estimatedDurationSeconds: number | null; readonly reason: string | null;
    readonly fees: readonly { readonly label: string; readonly amount: string; readonly symbol: string; readonly decimals: number; readonly included: boolean }[] }[];
  /** BUILD-FLOFI-EXECUTION-PERFORMANCE-001: PARTIAL when the discovery window closed before every provider answered. */
  readonly completeness?: 'COMPLETE' | 'PARTIAL'; readonly pendingProviders?: readonly string[] };

export const COPILOT_TOOL_NAMES = ['get_capabilities', 'resolve_asset', 'find_routes', 'get_quote', 'get_workflow_context', 'get_wallet_context', 'validate_strategy',
  'plan_goal', 'explain_failure', 'compare_lending_markets'] as const;
export type CopilotToolName = (typeof COPILOT_TOOL_NAMES)[number];
export type ToolCategory = 'CAPABILITY' | 'ASSET' | 'ROUTE' | 'QUOTE' | 'WORKFLOW' | 'WALLET' | 'VALIDATION' | 'PLANNING' | 'EXPLANATION' | 'MARKET';
/** The telemetry category of each tool, from its row of the catalogue (`tool-catalogue.ts`). */
export const TOOL_CATEGORY = Object.freeze(Object.fromEntries(COPILOT_TOOL_NAMES.map(name => [name, TOOL_CATALOGUE[name].category]))) as Readonly<Record<CopilotToolName, ToolCategory>>;
export const COPILOT_TOOL_LIMITS = Object.freeze({ maxArgumentBytes: 4_096, maxOutputBytes: 8_192, timeoutMs: 8_000, maxCandidates: 6 });

/** Read-only platform ports. Absent: that tool answers with a closed `*_UNAVAILABLE` code (never a substitute). */
export type CopilotToolPorts = {
  /** Exact-input catalog swaps only. The same read-only projection used in Build, never a Review. */
  readonly estimateSwap?: (input: { workflow: unknown; nodeId: string }, signal: AbortSignal) => Promise<BuildEstimateResult>;
  /** The platform's read-only universal route discovery (`readBridgeDiscovery`): public quote subjects, no owner, nothing persisted. */
  readonly discover?: (request: unknown) => Promise<{ readonly ok: true; readonly value: RouteDiscovery } | { readonly ok: false; readonly code: string }>;
  /** Registers the validated official catalogs a request names (`authoringCatalogPreparer`); never throws. */
  readonly prepareCatalogs?: (text: string, intent?: unknown) => Promise<void>;
  /**
   * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the shared, read-only lending comparison (`solanaLendingComparisonRead`: each protocol through its own flow
   * and mode, bounded, cached). Absent: `compare_lending_markets` answers LENDING_MARKETS_UNAVAILABLE.
   */
  readonly lendingMarkets?: (query: { readonly operation: 'supply' | 'borrow'; readonly mint: string; readonly collateralMint?: string }) =>
    Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly code: string }>;
  /**
   * Tools a deployment adds after FloFi's own: on the web, CoinGecko Market Intelligence (`server/copilot-market-tools.ts`, BUILD-FLOFI-COPILOT-PRESENTATION-001) and the yield markets
   * (`server/copilot-yield-tools.ts`); in Telegram, the yield markets. Absent (WhatsApp, the interpreter): they are not offered at all, and their names are unknown tools.
   */
  readonly market?: CopilotExtraTools;
};
/** Read-only tools a deployment adds to the toolkit: their definitions and their runner (bounded, never throwing, closed codes). */
export type CopilotExtraTools = { readonly definitions: readonly Record<string, unknown>[];
  readonly run: (name: string, rawArguments: string, context: { readonly language: 'EN' | 'PT'; /** Whose limits the read is charged to (a chat channel's). */ readonly conversationId?: string; /** What the conversation keeps for a backtest. */ readonly desk?: BacktestDesk | undefined }) => Promise<CopilotToolResult> };
type BacktestDesk = import('../domain/backtest-scenario.ts').BacktestDesk;
type DiscoveryAnswer = Awaited<ReturnType<NonNullable<CopilotToolPorts['discover']>>>;
/**
 * BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002: the route discoveries of ONE model turn, by their exact request. `find_routes` and
 * `get_quote` of the same pair and amount in the same turn read the same live discovery, so the second asks for the first's answer instead of
 * a second discovery. Created per turn (`CopilotToolkit.forTurn`), never module-level, and dropped with the turn; only an answered discovery
 * stays (a failure, a refusal, a timeout, a PARTIAL comparison or one with a provider that failed for now is forgotten, so the next ask
 * discovers again). The answer is indicative and carries its own
 * observation time; nothing here reaches a Review, a simulation or an execution, which always quote again.
 */
export type CopilotTurn = Map<string, Promise<DiscoveryAnswer>>;
export type CopilotToolContext = { readonly scope: NetworkScope; readonly card: CopilotContextCard | null; readonly ports: CopilotToolPorts; readonly language: 'EN' | 'PT';
  /** The turn's discoveries; absent: every ask discovers again. */ readonly turn?: CopilotTurn };
export type ToolRun = { readonly name: CopilotToolName | null; readonly category: ToolCategory | null; readonly outcome: string; readonly output: Record<string, unknown> };

const SCHEMA_STRING = (description: string, maxLength = 160) => ({ type: 'string', description, maxLength });
const NULLABLE = (description: string) => ({ type: ['string', 'null'], description });
const NETWORK_TEXT = 'A FloFi network key or name exactly as FloFi lists it (for example "base", "arbitrum-one", "solana", "Arbitrum One").';
const object = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
/** The Responses API function tools, strict: every property is required, nullable where optional. */
export const COPILOT_TOOL_DEFINITIONS: readonly Record<string, unknown>[] = Object.freeze([
  { type: 'function', name: 'get_capabilities', strict: true, description: 'What FloFi can author on a network (or on every network of this deployment): actions, assets, routes, ' +
    'Pass network and action=swap for the dynamic token list. Listing does not verify a route.',
    parameters: object({ network: NULLABLE(`${NETWORK_TEXT} Null for every network.`), action: { anyOf: [{ type: 'string', enum: [...STRATEGY_ACTIONS] }, { type: 'null' }], description: 'Filter by action, or null.' } }) },
  { type: 'function', name: 'resolve_asset', strict: true, description: 'Resolve a token exactly as the user wrote it on one network: its canonical symbol and whether it is native, ' +
    'several candidates, a currency (not a token) with that network\'s stablecoins, or a closed failure.',
    parameters: object({ network: SCHEMA_STRING(NETWORK_TEXT, 60), reference: SCHEMA_STRING('The token name, symbol or contract exactly as written.') }) },
  { type: 'function', name: 'find_routes', strict: true, description: 'Read-only live route discovery between two networks for an amount: every provider\'s status, expected and ' +
    'guaranteed amounts, fees and durations, observed now. Also says whether a certified Cross-chain Router route exists. Nothing is reserved or executed. ' +
    'comparison PROVISIONAL means the providers in notCompared had not answered in time: the comparison is incomplete, not a "no route".',
    parameters: object({ sourceNetwork: SCHEMA_STRING(NETWORK_TEXT, 60), destinationNetwork: SCHEMA_STRING(NETWORK_TEXT, 60), inputAsset: SCHEMA_STRING('Asset spent, as written.'),
      outputAsset: NULLABLE('Asset received, as written; null for the same asset.'), amount: SCHEMA_STRING('Decimal amount the user wrote ("." separator).', 40) }) },
  { type: 'function', name: 'get_quote', strict: true, description: 'The recommended executable route of a live read-only discovery (the one FloFi would pick by guaranteed amount; beside a LayerZero route, by ' +
    'total cost, fees included; UNIVERSAL_ROUTES_NOT_COMPARABLE when that cannot be compared and the person chooses the provider), ' +
    'with provider, fees, expected and guaranteed amount and observation time. For a same-network catalog swap, supply the same network twice and both assets. A live estimate still needs a fresh simulation and Review. ' +
    'comparison PROVISIONAL means the providers in notCompared had not answered in time, so no route was compared against them.',
    parameters: object({ sourceNetwork: SCHEMA_STRING(NETWORK_TEXT, 60), destinationNetwork: SCHEMA_STRING(NETWORK_TEXT, 60), inputAsset: SCHEMA_STRING('Asset spent, as written.'),
      outputAsset: NULLABLE('Asset received, as written; null for the same asset.'), amount: SCHEMA_STRING('Decimal amount the user wrote ("." separator).', 40) }) },
  { type: 'function', name: 'get_workflow_context', strict: true, description: 'The user\'s current FloFi workflow (steps in order with FloFi\'s own summaries, revision), the pending ' +
    'proposal, the open request\'s validated, carried, corrected and missing fields, and the current revision\'s simulation as FloFi verified it (status; ' +
    'while CURRENT its quote expiry, expected and minimum outputs, cost lines and FloFi\'s fee, charged only when that Review says so: then it is collected inside the same transaction). No addresses or identifiers.',
    parameters: object({}) },
  { type: 'function', name: 'get_wallet_context', strict: true, description: 'Whether an EVM and/or Solana wallet is connected and the EVM wallet\'s network. Never an address, a balance or ' +
    'what a wallet holds: FloFi shows those to the user itself, in its portfolio report.',
    parameters: object({}) },
  { type: 'function', name: 'validate_strategy', strict: true, description: 'Validate a FloFi strategy (the MCP strategy contract, version 1 or 2) deterministically: valid with its ' +
    'workflow hash and review counts, or a closed refusal code with paths. Use only values the user gave; never invent an address.',
    parameters: object({ strategy: SCHEMA_STRING('The strategy as one JSON object text.', 3_000) }) },
  { type: 'function', name: 'plan_goal', strict: true, description: 'FloFi\'s goal planner: the ordered steps (from FloFi\'s registries) that reach an outcome, why, and alternatives; ' +
    'or the one missing field, or why it is not reachable. Only plans; never authors.',
    parameters: object({ sourceNetwork: NULLABLE(NETWORK_TEXT), sourceAsset: NULLABLE('Asset the user holds, as written.'), amount: NULLABLE('Amount the user wrote, or null.'),
      targetNetwork: NULLABLE(NETWORK_TEXT), targetAsset: NULLABLE('Asset the user wants, as written, or null.'), use: { type: 'string', enum: [...GOAL_USES], description: 'What the asset is for.' },
      preference: { anyOf: [{ type: 'string', enum: [...GOAL_PREFERENCES] }, { type: 'null' }], description: 'Only if the user stated one.' },
      cap: NULLABLE('User-stated maximum for the funded destination action, or null.'),
      liquidity: { anyOf: [SCHEMA_STRING('The user-stated LIQUIDITY action as JSON (deposits, range and fee tier).', 3_000), { type: 'null' }],
        description: 'The user-stated LIQUIDITY action as JSON, or null for other goals.' } }) },
  { type: 'function', name: 'explain_failure', strict: true, description: 'FloFi\'s own explanation of a closed failure code returned by FloFi (for example NO_ROUTE, ASSET_UNKNOWN).',
    parameters: object({ code: SCHEMA_STRING('The code exactly as FloFi returned it.', 80) }) },
  { type: 'function', name: 'compare_lending_markets', strict: true, description: 'Read-only, deterministic comparison of Kamino Lend and Jupiter Lend markets on Solana for one ' +
    'operation and asset, read from chain now: one stated rule (supply: highest base supply APR; borrow: lowest base borrow APR), ranked eligible markets, base APR and ' +
    'derived APY, incentives listed separately (never ranked), utilization, liquidity, LTV limits, slot and age, and the markets or protocols that could not be ranked with ' +
    'why. A snapshot, never a promise; never call a market safe. It never chooses for the person, and its numbers never fill an amount.',
    parameters: object({ operation: { type: 'string', enum: ['supply', 'borrow'], description: 'supply (deposit to earn) or borrow.' },
      asset: { type: 'string', enum: ['SOL', 'USDC', 'USDT'], description: 'The asset supplied or borrowed.' },
      collateralAsset: { anyOf: [{ type: 'string', enum: ['SOL', 'USDC', 'USDT'] }, { type: 'null' }], description: 'Borrow only: the collateral the person named (SOL for a Jupiter Lend vault); null otherwise.' } }) },
]);

/** `field` and `detail`: which argument does not fit and what it takes, in FloFi's words. What the model wrote is not repeated. */
class ToolInputError extends Error { constructor(readonly field?: string, readonly detail?: string) { super('TOOL_ARGUMENTS_INVALID'); } }
const bad = (field?: string, detail?: string): never => { throw new ToolInputError(field, detail); };
/**
 * The nullable properties of each tool. A model may leave one out, which says the same as null: only a missing required value is a wrong call. The lending
 * comparison is the exception: which collateral a borrow is ranked for changes the answer, so it is said even when it is null.
 */
const NULLABLE_FIELDS: Readonly<Record<string, readonly string[]>> = Object.freeze(Object.fromEntries(COPILOT_TOOL_DEFINITIONS.map(tool => {
  const { properties } = tool.parameters as { readonly properties: Readonly<Record<string, { readonly type?: unknown; readonly anyOf?: readonly { readonly type?: unknown }[] }>> };
  const nullable = (key: string) => [properties[key]!, ...properties[key]!.anyOf ?? []].some(({ type }) => type === 'null' || (Array.isArray(type) && type.includes('null')));
  return [String(tool.name), tool.name === 'compare_lending_markets' ? [] : Object.keys(properties).filter(nullable)];
})));
function exactArgs(tool: CopilotToolName, raw: string, keys: readonly string[]): Record<string, unknown> {
  const whole = (detail: string): never => bad('arguments', detail);
  if (typeof raw !== 'string' || raw.length > COPILOT_TOOL_LIMITS.maxArgumentBytes) return whole('too long');
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return whole('not valid JSON'); }
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return whole('expected an object');
  const args = { ...Object.fromEntries(NULLABLE_FIELDS[tool]!.map(key => [key, null])), ...value as Record<string, unknown> }, own = Object.keys(args), missing = keys.find(key => !own.includes(key));
  if (missing) return bad(missing, 'missing');
  if (own.length !== keys.length) return whole(keys.length ? `takes only ${keys.join(', ')}` : 'takes no fields');
  return args;
}
/** Plain text of a name, a symbol or an amount. Any currency sign is one: "USD₮0" and "R$" are names people and providers write. */
const SAFE = /^[\p{L}\p{N}\p{Sc} .,&'@_+:()/-]{1,160}$/u;
const text = (args: Record<string, unknown>, field: string, max = 160): string => { const value = args[field]; return typeof value === 'string' && value.trim().length > 0 && value.length <= max && SAFE.test(value.trim()) ? value.trim() : bad(field, `plain text of 1 to ${max} characters`); };
const optionalText = (args: Record<string, unknown>, field: string, max = 160): string | null => args[field] === null ? null : text(args, field, max);
const choice = <T extends string>(values: readonly T[], args: Record<string, unknown>, field: string): T => (values as readonly unknown[]).includes(args[field]) ? args[field] as T : bad(field, `one of ${values.join(', ')}`);
const LIQUIDITY_TEXT = 'the LIQUIDITY action as JSON text, at most 3000 characters, or null';
const AMOUNT = /^(0|[1-9][0-9]{0,30})(\.[0-9]{1,18})?$/;

/** A network key, name or alias the scope offers, or a closed refusal. */
function scopedNetwork(value: string, scope: NetworkScope): { ok: true; key: string; name: string } | { ok: false; code: string } {
  const wanted = value.trim().toLowerCase();
  const identity = networkIdentity(value) ?? networkIdentity(wanted.replace(/\s+/g, '-')) ??
    NETWORKS.find(network => network.name.toLowerCase() === wanted || network.aliases.some(alias => alias.toLowerCase() === wanted)) ?? null;
  if (!identity) return { ok: false, code: 'NETWORK_UNKNOWN' };
  if (!networkAllowed(identity.key, scope)) return { ok: false, code: 'TEST_NETWORK_NOT_AVAILABLE' };
  return { ok: true, key: identity.key, name: identity.name };
}
/** A profile trimmed for the model: no addresses; bounded lists. */
const profileView = (profile: NetworkCapabilityProfile, action: StrategyAction | null) => ({ network: profile.key, name: profile.name, availability: profile.availability,
  realFunds: profile.realFunds, universalBridge: profile.universalBridge, actions: profile.actions.filter(item => !action || item.action === action).map(item => ({
    action: item.action, assets: item.assets.kind === 'OFFICIAL_CATALOG' ? { source: 'OFFICIAL_CATALOG', loaded: item.assets.loaded, examples: item.assets.examples }
      : { source: 'REGISTRY', symbols: item.assets.symbols.slice(0, 12) }, certifiedRoutes: item.routes.slice(0, 8), requiredParameters: item.requiredParameters,
    supportedByCode: { simulate: item.eligibility.simulate, review: item.eligibility.review, execute: item.eligibility.execute, demonstratedEvidence: item.eligibility.demonstratedEvidence },
    deployment: item.eligibility.deployment, limitations: item.limitations })) });

/** A swap quote is evidence only for this exact input, output and amount, never an alternative payment asset. */
async function catalogSwapQuote(args: Record<string, unknown>, network: string, ctx: CopilotToolContext) {
  const identity = networkIdentity(network)!;
  const amount = text(args, 'amount', 40), from = text(args, 'inputAsset'), to = text(args, 'outputAsset');
  if (!AMOUNT.test(amount)) return { ok: false, code: 'AMOUNT_INVALID' };
  const gap = capabilityGap(ctx.scope, 'swap', network);
  if (gap) return { ok: false, code: gap };
  await ctx.ports.prepareCatalogs?.(identity.name, { network: identity.copilot });
  const input = lookupAsset(network, from), output = lookupAsset(network, to);
  if (input.kind !== 'FOUND') return { ok: false, code: `INPUT_ASSET_${input.kind}` };
  if (output.kind !== 'FOUND') return { ok: false, code: `OUTPUT_ASSET_${output.kind}` };
  const assets = supportedAssets(ctx.scope, network as NetworkId);
  if (![input, output].every(({ identity: token }) => assets.some(a => a.address === token.address && a.decimals === token.decimals && a.actions.includes('swap'))))
    return { ok: false, code: 'ASSET_SWAP_UNSUPPORTED' };
  const pair = { network, inputAsset: input.identity.symbol, outputAsset: output.identity.symbol, amount };
  const plan = composeStrategy({ action: 'swap', ...pair });
  if (!plan.ok) return { ok: false, code: plan.code };
  if (!ctx.ports.estimateSwap) return { ok: false, code: 'SWAP_QUOTE_UNAVAILABLE' };
  const { workflow } = plan, nodeId = workflow.nodes[0]!.nodeId;
  const result = await withTimeout(ctx.ports.estimateSwap({ workflow, nodeId }, AbortSignal.timeout(COPILOT_TOOL_LIMITS.timeoutMs)), COPILOT_TOOL_LIMITS.timeoutMs);
  if (result === 'TIMEOUT') return { ok: false, code: 'SWAP_QUOTE_TIMEOUT' };
  if (!result.ok) return { ok: false, code: KNOWN_CODE.test(result.code) ? result.code : 'SWAP_QUOTE_UNAVAILABLE' };
  const { chain, provider, symbol, expected, minimum, expiresAt, slippageBps } = result.estimate;
  if (result.estimate.workflowHash !== plan.workflowHash || result.estimate.nodeId !== nodeId ||
    chain !== identity.chain || symbol !== pair.outputAsset || !(Date.parse(expiresAt) > Date.now()))
    return { ok: false, code: 'SWAP_QUOTE_UNAVAILABLE' };
  return { ok: true, ...pair, provenance: 'FLOFI_BUILD_ESTIMATE', route: 'QUOTED_SIMULATION_REQUIRED', provider, expected, minimum, expiresAt, slippageBps };
}

/** The discovery request for a pair (public quote subjects: no owner), or a closed code. */
async function discoveryRequest(args: Record<string, unknown>, ctx: CopilotToolContext): Promise<{ ok: true; request: Record<string, unknown>; source: string; destination: string;
  outputSymbol: string; decimals: number } | { ok: false; code: string }> {
  const source = scopedNetwork(text(args, 'sourceNetwork', 60), ctx.scope), destination = scopedNetwork(text(args, 'destinationNetwork', 60), ctx.scope);
  if (!source.ok) return source;
  if (!destination.ok) return destination;
  if (source.key === destination.key) return { ok: false, code: 'SAME_NETWORK' };
  const keys = Object.keys(UNIVERSAL_NETWORKS);
  if (!keys.includes(source.key) || !keys.includes(destination.key)) return { ok: false, code: 'NO_UNIVERSAL_ROUTE_FOR_NETWORK' };
  const amount = text(args, 'amount', 40);
  if (!AMOUNT.test(amount)) return { ok: false, code: 'AMOUNT_INVALID' };
  const inputRef = text(args, 'inputAsset'), outputRef = optionalText(args, 'outputAsset') ?? inputRef;
  await ctx.ports.prepareCatalogs?.(`${source.name} ${destination.name}`, { sourceNetwork: networkIdentity(source.key)?.copilot, destinationNetwork: networkIdentity(destination.key)?.copilot });
  const input = lookupAsset(source.key, inputRef), output = lookupAsset(destination.key, outputRef);
  if (input.kind !== 'FOUND') return { ok: false, code: `INPUT_ASSET_${input.kind}` };
  if (output.kind !== 'FOUND') return { ok: false, code: `OUTPUT_ASSET_${output.kind}` };
  const token = (identity: typeof input.identity) => identity.native ? { kind: 'NATIVE' } : { kind: 'TOKEN', address: identity.address!, decimals: identity.decimals, symbol: identity.symbol };
  let units: string;
  try { units = parseTokenAmount(amount, input.identity.decimals); } catch { return { ok: false, code: 'AMOUNT_INVALID' }; }
  if (!/^[1-9]/.test(units)) return { ok: false, code: 'AMOUNT_INVALID' };
  return { ok: true, source: source.key, destination: destination.key, outputSymbol: output.identity.symbol, decimals: output.identity.decimals,
    request: { source: source.key as UniversalNetworkKey, destination: destination.key as UniversalNetworkKey, inputToken: token(input.identity), outputToken: token(output.identity),
      amount: units, slippageBps: Math.min(100, UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS) } };
}
const display = (units: string | null, decimals: number) => units === null ? null : (() => { try { return formatTokenAmount(units, decimals); } catch { return null; } })();
function routeView(result: RouteDiscovery, symbol: string, decimals: number) {
  // A provider still pending when the window closed was not compared: it is never shown as unavailable (its availability is unknown).
  const pending = new Set(result.completeness === 'PARTIAL' ? result.pendingProviders ?? [] : []);
  return { provenance: 'FLOFI_UNIVERSAL_DISCOVERY', observedAt: result.observedAt, freshness: 'LIVE_AT_OBSERVATION_RE_QUOTED_AT_REVIEW', status: result.status,
    // PROVISIONAL: some providers had not answered when the discovery window closed (named in notCompared); COMPARED: every provider answered.
    // Either way the quote is re-made for the owner at Review: neither is "ready for Review".
    comparison: result.completeness === 'PARTIAL' ? 'PROVISIONAL' : 'COMPARED', notCompared: (result.pendingProviders ?? []).slice(0, 4),
    quoteSubjects: result.quoteSubjects, receive: symbol,
    candidates: result.candidates.slice(0, COPILOT_TOOL_LIMITS.maxCandidates).map((candidate, index) => ({ provider: candidate.provider, bridge: candidate.bridge.slice(0, 40),
      status: pending.has(candidate.provider) ? 'NOT_COMPARED_IN_TIME' : candidate.status, executable: candidate.executableBy !== null, recommended: index === result.recommended,
      expectedOutput: display(candidate.expectedOutput, decimals), guaranteedOutput: display(candidate.minimumOutput, decimals),
      estimatedDurationSeconds: candidate.estimatedDurationSeconds, reason: candidate.reason,
      fees: candidate.fees.slice(0, 6).map(fee => ({ label: fee.label.slice(0, 40), amount: display(fee.amount, fee.decimals), symbol: fee.symbol, includedInAmount: fee.included })) })) };
}
async function withTimeout<T>(run: Promise<T>, ms: number): Promise<T | 'TIMEOUT'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([run, new Promise<'TIMEOUT'>(resolve => { timer = setTimeout(() => resolve('TIMEOUT'), ms); })]); }
  finally { if (timer) clearTimeout(timer); }
}
/** Every asked provider gave its own answer: none is pending and none failed for a reason that a second ask could cure. */
const fullyCompared = (discovery: RouteDiscovery) => discovery.completeness !== 'PARTIAL'
  && !discovery.candidates.some(candidate => candidate.status === 'TEMPORARILY_UNAVAILABLE' || candidate.status === 'INTERNAL_ERROR');
/** The discovery for `request`: the turn's own for the same request when it has one in flight or answered, otherwise a new one. */
function turnDiscovery(discover: NonNullable<CopilotToolPorts['discover']>, request: Record<string, unknown>, turn: CopilotTurn | undefined):
  { readonly read: Promise<DiscoveryAnswer>; readonly forget: () => void } {
  if (!turn) return { read: discover(request), forget: () => undefined };
  // The request is built field by field in one fixed order (`discoveryRequest`), so its JSON is its identity: pair, tokens, amount, slippage.
  const key = JSON.stringify(request), held = turn.get(key);
  const read = held ?? discover(request), forget = () => { if (turn.get(key) === read) turn.delete(key); };
  if (!held) {
    turn.set(key, read);
    // Only a full comparison is kept. A PARTIAL answer (the window closed before every provider answered) or one in which a provider failed
    // for now (unreachable, rate-limited, invalid response) is forgotten: the next ask of the turn asks every provider again, as before.
    read.then(answer => { if (!answer.ok || !fullyCompared(answer.value)) forget(); }, forget);
  }
  return { read, forget };
}
const certifiedOn = (source: string, destination: string) => bridgeOffers().filter(route => route.source.key === source && route.destination.key === destination).map(route => route.asset);
const KNOWN_CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
/**
 * P0 hotfix (locale contract): FloFi's own sentences inside a tool's facts, in the language of the person's interface (the turn's reply
 * language), so a model that quotes them never puts English into a Portuguese reply. Codes, symbols, numbers and names are never translated.
 */
export const COPILOT_TOOL_NOTES: Readonly<Record<'EN' | 'PT', { readonly native: string; readonly token: string; readonly authority: string; readonly authoring: string }>> = Object.freeze({
  EN: { native: 'The network’s native coin.', token: 'Token contract in the official registry.', authority: 'NONE: validation authorizes nothing.',
    authoring: 'FloFi authors each step through its own grammar after your request; nothing is created by this tool.' },
  PT: { native: 'A moeda nativa da rede.', token: 'Contrato de token do registro oficial.', authority: 'NENHUMA: a validação não autoriza nada.',
    authoring: 'A FloFi monta cada passo com a própria gramática depois do seu pedido; esta ferramenta não cria nada.' },
});

const pctOf = (bps: unknown) => typeof bps === 'number' && Number.isFinite(bps) ? Number((bps / 100).toFixed(2)) : null;
/** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a comparison for the model — labels and figures only (no account address), bounded. */
function lendingView(value: unknown, asset: { readonly symbol: string; readonly decimals: number }): Record<string, unknown> {
  const c = (value ?? {}) as { rule?: unknown; candidates?: unknown; notes?: unknown };
  const candidates = Array.isArray(c.candidates) ? c.candidates.slice(0, 8) as Record<string, unknown>[] : [];
  return { provenance: 'FLOFI_SOLANA_LENDING_READS', rule: typeof c.rule === 'string' ? c.rule : null, asset: asset.symbol,
    candidates: candidates.map(item => ({ protocol: item.providerLabel, market: item.label, marketId: item.marketId, product: item.product, rank: item.rank ?? null, eligible: item.eligible === true,
      reasons: Array.isArray(item.reasons) ? item.reasons.slice(0, 6) : [], baseAprPercent: pctOf(item.aprBps), derivedApyPercent: pctOf(item.apyBps),
      incentivesAprPercent: pctOf(item.rewardsAprBps), incentives: item.incentives, utilizationPercent: pctOf(item.utilizationBps),
      availableLiquidity: typeof item.availableLiquidity === 'string' ? display(item.availableLiquidity, asset.decimals) : null, collateralEligible: item.collateralEligible === true,
      maxLtvPercent: pctOf(item.maxLtvBps), liquidationThresholdPercent: pctOf(item.liquidationThresholdBps), slot: item.slot, observedAt: item.observedAt, ageSeconds: item.ageSeconds,
      provenance: item.provenance })), notes: Array.isArray(c.notes) ? c.notes.slice(0, 8) : [],
    guidance: 'APR is the base rate read on chain; APY is derived. Incentives never change the order. Rates are variable. FloFi never chooses the protocol for the person.' };
}
/** Runs one tool call. Never throws; every failure is a closed code in `outcome` and `output`. */
export async function runCopilotTool(name: string, rawArguments: string, ctx: CopilotToolContext): Promise<ToolRun> {
  const known = (COPILOT_TOOL_NAMES as readonly string[]).includes(name) ? name as CopilotToolName : null;
  if (!known) return { name: null, category: null, outcome: 'TOOL_NOT_ALLOWED', output: { ok: false, code: 'TOOL_NOT_ALLOWED' } };
  const done = (output: Record<string, unknown>): ToolRun => {
    const text = JSON.stringify(output);
    const bounded = text.length > COPILOT_TOOL_LIMITS.maxOutputBytes ? { ok: false, code: 'TOOL_OUTPUT_TOO_LARGE' } : output;
    return { name: known, category: TOOL_CATEGORY[known], outcome: bounded.ok === false ? String(bounded.code ?? 'TOOL_FAILED') : 'OK', output: bounded };
  };
  try {
    switch (known) {
      case 'get_capabilities': {
        const args = exactArgs(known, rawArguments, ['network', 'action']), network = optionalText(args, 'network', 60), action = args.action === null ? null : choice(STRATEGY_ACTIONS, args, 'action');
        if (network) {
          const scoped = scopedNetwork(network, ctx.scope);
          if (!scoped.ok) return done({ ok: false, code: scoped.code });
          const identity = networkIdentity(scoped.key)!;
          if (identity.catalog) await ctx.ports.prepareCatalogs?.(scoped.name, { network: identity.copilot });
          const profile = networkCapabilityProfile(ctx.scope, scoped.key);
          const list = action && identity.catalog ? actionAssetList(ctx.scope, identity, action) : null;
          return done(profile ? { ok: true, scope: ctx.scope, networks: [profileView(profile, action)],
            ...list ? { assets: { ...list, symbols: list.symbols.slice(0, 250), count: list.symbols.length, truncated: list.symbols.length > 250 } } : {} } : { ok: false, code: 'NO_CAPABILITIES_ON_NETWORK' });
        }
        return done({ ok: true, scope: ctx.scope, networks: networkCapabilityProfiles(ctx.scope).map(profile => ({ ...profileView(profile, action),
          actions: profileView(profile, action).actions.map(item => ({ action: item.action, supportedByCode: item.supportedByCode, limitations: item.limitations })) })) });
      }
      case 'resolve_asset': {
        const args = exactArgs(known, rawArguments, ['network', 'reference']), scoped = scopedNetwork(text(args, 'network', 60), ctx.scope);
        if (!scoped.ok) return done({ ok: false, code: scoped.code });
        await ctx.ports.prepareCatalogs?.(scoped.name, { network: networkIdentity(scoped.key)?.copilot });
        const found = lookupAsset(scoped.key, text(args, 'reference'));
        if (found.kind === 'FOUND') {
          const actions = supportedAssets(ctx.scope, scoped.key as NetworkId).find(a => a.address === found.identity.address && a.decimals === found.identity.decimals)?.actions ?? [];
          return done({ ok: true, kind: 'FOUND', network: scoped.name, symbol: found.identity.symbol, native: found.identity.native,
            actions, route: 'NOT_CHECKED', decimals: found.identity.decimals, by: found.by,
            note: found.identity.native ? COPILOT_TOOL_NOTES[ctx.language].native : COPILOT_TOOL_NOTES[ctx.language].token });
        }
        if (found.kind === 'AMBIGUOUS' || found.kind === 'FIAT') return done({ ok: true, ...found, network: scoped.name });
        return done({ ok: false, code: `ASSET_${found.kind}`, network: scoped.name });
      }
      case 'find_routes': case 'get_quote': {
        const args = exactArgs(known, rawArguments, ['sourceNetwork', 'destinationNetwork', 'inputAsset', 'outputAsset', 'amount']);
        const source = scopedNetwork(text(args, 'sourceNetwork', 60), ctx.scope), destination = scopedNetwork(text(args, 'destinationNetwork', 60), ctx.scope);
        if (known === 'get_quote' && source.ok && destination.ok && source.key === destination.key && networkIdentity(source.key)?.catalog)
          return done(await catalogSwapQuote(args, source.key, ctx));
        const prepared = await discoveryRequest(args, ctx);
        if (!prepared.ok) return done({ ok: false, code: prepared.code });
        const certified = certifiedOn(prepared.source, prepared.destination);
        if (!ctx.ports.discover) return done({ ok: false, code: 'ROUTE_DISCOVERY_UNAVAILABLE', certifiedRouteAssets: certified });
        const discovery = turnDiscovery(ctx.ports.discover, prepared.request, ctx.turn);
        const result = await withTimeout(discovery.read, COPILOT_TOOL_LIMITS.timeoutMs);
        // A discovery that outlived the tool's limit is not waited for again: the next ask of this turn starts its own, as before.
        if (result === 'TIMEOUT') { discovery.forget(); return done({ ok: false, code: 'ROUTE_DISCOVERY_TIMEOUT', certifiedRouteAssets: certified }); }
        if (!result.ok) return done({ ok: false, code: KNOWN_CODE.test(result.code) ? result.code : 'ROUTE_DISCOVERY_FAILED', certifiedRouteAssets: certified });
        const view = routeView(result.value, prepared.outputSymbol, prepared.decimals);
        if (known === 'find_routes') return done({ ok: true, ...view, certifiedRouteAssets: certified });
        const recommended = view.candidates.find(candidate => candidate.recommended);
        // BUILD-FLOFI-EXECUTION-PERFORMANCE-001: a PROVISIONAL comparison names the providers that did not answer in time (e.g. Relay), on success
        // too (the recommendation was not compared against them), and an incomplete comparison is its own failure code, never another provider's
        // answer (BELOW_MINIMUM, NO_ROUTE …) standing in for the provider that was still answering.
        const partial = view.comparison === 'PROVISIONAL';
        return done(recommended ? { ok: true, provenance: view.provenance, observedAt: view.observedAt, freshness: view.freshness, receive: view.receive, quote: recommended,
          comparison: view.comparison, notCompared: view.notCompared }
          // BUILD-NORA-002: beside an executable LayerZero route, no recommendation means the routes could not be compared safely on total cost.
          : { ok: false, code: partial ? 'ROUTE_COMPARISON_INCOMPLETE' : view.status === 'EXECUTABLE' ? view.candidates.some(c => c.provider === 'layerzero' && c.executable)
            ? 'UNIVERSAL_ROUTES_NOT_COMPARABLE' : 'NO_RECOMMENDED_ROUTE' : view.status, status: view.status,
            observedAt: view.observedAt, comparison: view.comparison, notCompared: view.notCompared });
      }
      case 'get_workflow_context': {
        exactArgs(known, rawArguments, []);
        if (!ctx.card) return done({ ok: false, code: 'WORKFLOW_CONTEXT_UNAVAILABLE' });
        // A05: the current revision's verified simulation facts, when the client sent them (status always; figures only while CURRENT).
        return done({ ok: true, revision: ctx.card.revision, steps: ctx.card.steps, pending: ctx.card.pending, request: ctx.card.request,
          ...ctx.card.simulation ? { simulation: ctx.card.simulation } : {} });
      }
      case 'get_wallet_context': {
        exactArgs(known, rawArguments, []);
        return done(ctx.card ? { ok: true, wallet: ctx.card.wallet } : { ok: false, code: 'WALLET_CONTEXT_UNAVAILABLE' });
      }
      case 'validate_strategy': {
        const args = exactArgs(known, rawArguments, ['strategy']);
        if (typeof args.strategy !== 'string' || args.strategy.length > 3_000) return bad('strategy', 'one JSON object as text, at most 3000 characters');
        let strategy: unknown;
        try { strategy = JSON.parse(args.strategy); } catch { return done({ ok: false, code: 'STRATEGY_JSON_INVALID' }); }
        await ctx.ports.prepareCatalogs?.(JSON.stringify(strategy).slice(0, 2_000), strategy);
        const checked = validateStrategy(strategy, undefined, ctx.scope);
        return done(checked.valid ? { ok: true, valid: true, workflowHash: checked.workflowHash, fundsClass: checked.fundsClass, stepCount: checked.stepCount, reviewSummary: checked.reviewSummary,
          authority: COPILOT_TOOL_NOTES[ctx.language].authority } : { ok: true, valid: false, code: checked.code, issues: (checked.issues ?? []).slice(0, 8) });
      }
      case 'plan_goal': {
        const args = exactArgs(known, rawArguments, ['sourceNetwork', 'sourceAsset', 'amount', 'targetNetwork', 'targetAsset', 'use', 'preference', 'cap', 'liquidity']);
        const network = (field: string) => { const named = optionalText(args, field, 60); if (!named) return null; const scoped = scopedNetwork(named, ctx.scope); return scoped.ok ? scoped.key : named; };
        const amount = optionalText(args, 'amount', 40);
        if (amount !== null && !AMOUNT.test(amount)) return done({ ok: false, code: 'AMOUNT_INVALID' });
        const cap = optionalText(args, 'cap', 40);
        if (cap !== null && !AMOUNT.test(cap)) return done({ ok: false, code: 'AMOUNT_INVALID' });
        let liquidity: CopilotLiquidityAction | null = null;
        if (args.liquidity !== null) {
          if (typeof args.liquidity !== 'string' || args.liquidity.length > 3_000) return bad('liquidity', LIQUIDITY_TEXT);
          // Text that is not JSON, or not a liquidity action, is the model's to correct: never FloFi's own failure.
          const position = ((written: string) => { try { return COPILOT_V1_PARTS.parseActionV2(JSON.parse(written)); } catch { return bad('liquidity', LIQUIDITY_TEXT); } })(args.liquidity);
          if (position.type !== 'LIQUIDITY') return bad('liquidity', LIQUIDITY_TEXT);
          liquidity = position;
        }
        const goal: Goal = { source: { network: network('sourceNetwork'), asset: optionalText(args, 'sourceAsset'), amount }, target: { network: network('targetNetwork'),
          asset: optionalText(args, 'targetAsset'), use: choice(GOAL_USES, args, 'use') }, preference: args.preference === null ? null : choice(GOAL_PREFERENCES, args, 'preference'), cap, liquidity };
        const plan = planGoal(goal, ctx.scope);
        if (plan.kind !== 'PLAN') return done({ ok: true, ...plan });
        const strategy = goalStrategy(plan.steps, null), composed = strategy.ok ? composeWorkflow(strategy.strategy) : null;
        return done({ ok: true, kind: 'PLAN', steps: plan.steps.map(({ action, network: from, destinationNetwork, inputAsset, outputAsset, amount: value, fundedBy, routing }) =>
          ({ action, network: from, destinationNetwork, inputAsset, outputAsset, amount: value, fundedBy, routing })), reasons: plan.reasons, alternatives: plan.alternatives,
          composition: composed ? composed.ok ? { valid: true, workflowHash: composed.workflowHash } : { valid: false, code: composed.code } : { valid: false, code: 'GOAL_BENEFICIARY_REQUIRED' },
          authoring: COPILOT_TOOL_NOTES[ctx.language].authoring });
      }
      case 'compare_lending_markets': {
        const args = exactArgs(known, rawArguments, ['operation', 'asset', 'collateralAsset']), operation = choice(['supply', 'borrow'] as const, args, 'operation');
        const asset = SOLANA_LENDING_ASSETS.find(item => item.symbol === choice(['SOL', 'USDC', 'USDT'] as const, args, 'asset'))!;
        const collateral = args.collateralAsset === null ? null : SOLANA_LENDING_ASSETS.find(item => item.symbol === choice(['SOL', 'USDC', 'USDT'] as const, args, 'collateralAsset'))!;
        if (collateral && operation !== 'borrow') return done({ ok: false, code: 'LENDING_COLLATERAL_ONLY_FOR_BORROW' });
        if (!networkAllowed('solana', ctx.scope)) return done({ ok: false, code: 'NETWORK_NOT_IN_SCOPE' });
        if (!ctx.ports.lendingMarkets) return done({ ok: false, code: 'LENDING_MARKETS_UNAVAILABLE' });
        const result = await withTimeout(ctx.ports.lendingMarkets({ operation, mint: asset.mint, ...collateral ? { collateralMint: collateral.mint } : {} }), COPILOT_TOOL_LIMITS.timeoutMs + 6_000);
        if (result === 'TIMEOUT') return done({ ok: false, code: 'LENDING_MARKETS_TIMEOUT' });
        if (!result.ok) return done({ ok: false, code: KNOWN_CODE.test(result.code) ? result.code : 'LENDING_MARKETS_FAILED' });
        return done({ ok: true, operation, ...collateral ? { collateral: collateral.symbol } : {}, ...lendingView(result.value, asset) });
      }
      case 'explain_failure': {
        const args = exactArgs(known, rawArguments, ['code']), code = text(args, 'code', 80);
        if (!KNOWN_CODE.test(code)) return done({ ok: false, code: 'CODE_INVALID' });
        const rejection = copilotRejection(code, ctx.language).message, failure = failureText(code, ctx.language);
        return done({ ok: true, code, explanation: /^COPILOT_/.test(code) ? failure : rejection });
      }
    }
  } catch (cause) {
    return done(cause instanceof ToolInputError ? { ok: false, code: cause.message, ...cause.field ? { field: cause.field } : {}, ...cause.detail ? { detail: cause.detail } : {} } : { ok: false, code: 'TOOL_FAILED' });
  }
}

/** One tool run as the orchestrator records it: the output goes back to the model; only name, category and outcome reach telemetry. */
export type CopilotToolResult = { readonly name: string | null; readonly category: string | null; readonly outcome: string; readonly output: Record<string, unknown>;
  /**
   * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03): what FloFi shows the person of this result itself, written from the full result, and the market ids the conversation remembers. It is never part of
   * the model's input: the orchestrator hands it to the surface beside the model's words (`server/copilot-agent.ts`).
   */
  readonly yields?: import('../domain/yield-chat-text.ts').YieldCard;
  /** BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: the same for a backtest: FloFi's own card, and the scenarios the conversation keeps from then on. */ readonly backtest?: import('../domain/backtest-text.ts').BacktestCard;
  /** BUILD-FLOFI-PRODUCT-RELIABILITY-004 (KAN-116): the same for past prices. The conversation keeps what they were of, and no scenario. */ readonly prices?: import('../domain/price-history-text.ts').PriceCard;
  /** BUILD-FLOFI-AGENTIC-RAG-001: the document passages of this result, whole, by which the orchestrator checks what the reply says it took from them (`domain/document-citations.ts`). */
  readonly documents?: readonly import('../domain/document-citations.ts').DocumentPassage[] };
/** The read-only tools of a turn: their definitions and a runner bound to the request's sanitized context. */
export type CopilotToolkit = { readonly definitions: readonly Record<string, unknown>[];
  readonly run: (name: string, args: string, context: { readonly card: CopilotContextCard | null; readonly language: 'EN' | 'PT'; readonly desk?: BacktestDesk }) => Promise<CopilotToolResult>;
  /**
   * The same tools for ONE model turn: identical route discoveries of that turn are read once (`CopilotTurn`), and a call the model makes twice at once, with
   * exactly the same arguments, runs once and answers both. A later round's call always runs again. Each call of `forTurn` starts a new turn, of the conversation
   * named (a chat channel's), whose limits its market reads are charged to.
   */
  readonly forTurn?: (conversationId?: string) => CopilotToolkit };
/** The toolkit as one turn uses it (`forTurn`), or the toolkit itself where it has no turn scope (a test double, tools off). */
export const turnToolkit = <T extends CopilotToolkit | null | undefined>(toolkit: T, conversationId?: string): T | CopilotToolkit => toolkit?.forTurn?.(conversationId) ?? toolkit;
/** `FLOFI_COPILOT_TOOLS=off` is the operator's break-glass: no tools are offered and every turn is the single structured request it was before. */
export const copilotToolsEnabled = (env: Readonly<Record<string, string | undefined>>) => env.FLOFI_COPILOT_TOOLS?.trim() !== 'off';
/** The toolkit over `ports` in `scope`. A port that is absent makes its tools answer with a closed `*_UNAVAILABLE` code. */
export function copilotToolkitOf(scope: NetworkScope, ports: CopilotToolPorts): CopilotToolkit {
  const market = ports.market, marketNames = new Set(market?.definitions.map(tool => String(tool.name)) ?? []);
  const definitions = market ? Object.freeze([...COPILOT_TOOL_DEFINITIONS, ...market.definitions]) : COPILOT_TOOL_DEFINITIONS;
  const run = (turn?: CopilotTurn, conversationId?: string): CopilotToolkit['run'] => (name, args, context) => market && marketNames.has(name) ? market.run(name, args, { language: context.language, ...conversationId ? { conversationId } : {}, ...context.desk ? { desk: context.desk } : {} })
    : runCopilotTool(name, args, { scope, card: context.card, ports, language: context.language, ...turn ? { turn } : {} });
  const forTurn = (conversationId?: string): CopilotToolkit => {
    const once = run(new Map(), conversationId), running = new Map<string, Promise<CopilotToolResult>>();
    return { definitions, run: (name, args, context) => {
      const key = JSON.stringify([name, args, context.language]);
      let call = running.get(key);
      if (!call) { call = once(name, args, context).finally(() => running.delete(key)); running.set(key, call); }
      return call;
    } };
  };
  return { definitions, run: run(), forTurn };
}
