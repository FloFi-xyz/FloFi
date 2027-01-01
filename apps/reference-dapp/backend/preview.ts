// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-MCP-001: read-only previews of a flow's simulation, for callers that may not create runs (the MCP gateway).
 *
 * A preview runs the flow's UNCHANGED `simulate` (the EVM swap's `prepare`) — the same validators, provider routing, chain
 * reads, transaction simulation, artifact compilation and Manifest as the DApp — on an observe-only transport and on a run
 * log that exists only for that one call. Nothing is persisted: there is no durable run, so nothing is bound to the account
 * argument, no wallet session principal is involved, and the Review commitment it computes can never be authorized (the
 * flow's `review` needs a durable run). The owner re-simulates in the DApp under their wallet session before any Review.
 */
import { assertLogName, reentrantLeases, utf8, type ExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { ETHEREUM_ROUTER_NETWORKS } from '@defi-workflow-engine/action-registry';
import type { FlowDeps, FlowName } from './flows.ts';
import { jupiterBuildQuery, jupiterIntent, parseJupiterBuild, readJupiterSlippageRecommendation } from '@defi-workflow-engine/reference-compiler';
import { hashArtifactBytes, UNIVERSAL_QUOTE_SUBJECTS, whereAvalanche } from '@defi-workflow-engine/workflow-contracts';
import { createBaseSepoliaReviewContext, validateAuthoringWorkflow } from '@defi-workflow-engine/reference-linter';

export type PreviewPurpose = 'SIMULATION' | 'QUOTE' | 'SLIPPAGE';
export type JupiterQuotePreview = { readonly format: 'flofi.jupiter-quote-preview.v1'; readonly workflowHash: string; readonly nodeId: string;
  readonly chain: string; readonly input: { readonly mint: string; readonly decimals: number; readonly symbol: string };
  readonly output: { readonly mint: string; readonly decimals: number; readonly symbol: string }; readonly amount: string;
  readonly expectedOut: string; readonly minimumOut: string; readonly slippageBps: number; readonly expiresAt: string;
  readonly observedAt: string; readonly provenance: 'PUBLIC_MAINNET' | 'MOCKED' };
/** Economic quote validation only: no wallet balances, transaction simulation, run, Review or unsigned bytes. */
export async function jupiterQuotePreview(input: unknown, deps: FlowDeps, now = Date.now()): Promise<JupiterQuotePreview> {
  if (!deps.http) throw new Error('JUPITER_CONFIGURATION_INVALID');
  const workflow = validateAuthoringWorkflow(input, createBaseSepoliaReviewContext());
  const intent = jupiterIntent(workflow, UNIVERSAL_QUOTE_SUBJECTS.SOLANA);
  const { quote } = parseJupiterBuild(await deps.http(jupiterBuildQuery(intent)), intent, new Date(now).toISOString());
  return { format: 'flofi.jupiter-quote-preview.v1', workflowHash: hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(workflow))),
    nodeId: intent.nodeId, chain: workflow.nodes.find(n => n.nodeId === intent.nodeId)!.chainId,
    input: { mint: intent.input.mint, decimals: intent.input.decimals, symbol: intent.input.symbol },
    output: { mint: intent.output.mint, decimals: intent.output.decimals, symbol: intent.output.symbol }, amount: intent.amount,
    expectedOut: quote.outAmount, minimumOut: quote.otherAmountThreshold, slippageBps: intent.slippageBps, expiresAt: new Date(now + 30_000).toISOString(),
    observedAt: quote.fetchedAt, provenance: deps.mode === 'live' ? 'PUBLIC_MAINNET' : 'MOCKED' };
}

export type JupiterSlippagePreview = { readonly format: 'flofi.jupiter-rtse.v1'; readonly workflowHash: string;
  readonly slippageBps: number; readonly expiresAt: string };
export async function jupiterSlippagePreview(input: unknown, http: FlowDeps['http'], now = Date.now()): Promise<JupiterSlippagePreview> {
  if (!http) throw new Error('JUPITER_CONFIGURATION_INVALID');
  const workflow = validateAuthoringWorkflow(input, createBaseSepoliaReviewContext());
  const intent = jupiterIntent(workflow, UNIVERSAL_QUOTE_SUBJECTS.SOLANA);
  const quote = await readJupiterSlippageRecommendation(intent, http, new Date(now).toISOString());
  return { format: 'flofi.jupiter-rtse.v1', workflowHash: hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(workflow))),
    slippageBps: quote.slippageBps, expiresAt: new Date(now + 30_000).toISOString() };
}


/** The one preview method per flow. A flow missing here has no preview (e.g. Orca liquidity needs a browser-generated key). */
export const PREVIEW_METHODS: Readonly<Partial<Record<FlowName, 'simulate' | 'prepare' | 'bridgeSimulate'>>> = Object.freeze({
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P03): a Bitcoin-origin conversion previews on its `btcx-` coordinator's unchanged Simulate (Relay's live quote
  // for the account's own UniSat address, then FloFi's deposit plan and fee) on this per-call storage: nothing is persisted, reserved or signed (the
  // reservations are taken at Authorize, which needs a durable run), and the switch GRYLOO_BITCOIN_ORIGIN_BRIDGE still decides (off: refused).
  'bitcoin-transfer': 'bridgeSimulate',
  'crosschain-router': 'simulate', 'crosschain-router-testnet': 'simulate', 'aave-supply': 'simulate', 'base-sepolia-swap': 'prepare',
  'uniswap-liquidity': 'simulate', 'jupiter-swap': 'simulate', 'solana-devnet-swap': 'simulate', 'lending-composition': 'simulate',
  // BUILD-RH-002: Robinhood Chain (real funds) previews are the same read-only simulations; nothing is authorized, signed or sent.
  'robinhood-swap': 'prepare', 'robinhood-liquidity': 'simulate', 'crosschain-router-base-to-robinhood': 'simulate', 'crosschain-router-robinhood-to-base': 'simulate',
  'crosschain-router-arbitrum-to-robinhood': 'simulate', 'crosschain-router-robinhood-to-arbitrum': 'simulate',
  // BUILD-BASE-001: Base mainnet (real funds) previews, likewise read-only.
  'arbitrum-swap': 'prepare', 'arbitrum-liquidity': 'simulate', 'base-swap': 'prepare', 'base-liquidity': 'simulate', 'base-aave': 'simulate', 'arbitrum-aave': 'simulate', 'crosschain-router-arbitrum-to-base': 'simulate',
  'ethereum-swap': 'prepare', 'ethereum-liquidity': 'simulate', 'ethereum-aave': 'simulate',
  ...whereAvalanche(['avalanche-swap', 'prepare'], ['avalanche-aave', 'simulate']).reduce<Partial<Record<FlowName, 'simulate' | 'prepare'>>>((all, [flow, method]) => ({ ...all, [flow as FlowName]: method }), {}),
  // BUILD-SOLANA-TRANSFER-UX-001: Solana transfer previews are the same read-only simulations.
  'solana-transfer': 'simulate', 'solana-devnet-transfer': 'simulate',
  // BUILD-CROSSCHAIN-UNIVERSAL-001: the universal router's preview is its unchanged read-only simulation (nothing persisted, signed or sent).
  'crosschain-universal': 'simulate',
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Kamino Lend and Jupiter Lend previews are the same read-only simulations against the owner's public
  // accounts (subject SOLANA); the owner re-simulates with the signing wallet before any Review.
  'kamino-lending': 'simulate', 'jupiter-lend': 'simulate',
  ...Object.fromEntries(ETHEREUM_ROUTER_NETWORKS.map(route => [`crosschain-router-${route}`, 'simulate' as const])),
});

/**
 * A run log scoped to one preview call and discarded with it. It keeps the durable store's contract (strict extension, the
 * service's own validator, exclusive create), so the service behaves exactly as it does on PostgreSQL; it is never shared
 * between calls and holds no state anything else reads.
 */
export function previewStorage(): ExecutionStorage {
  const logs = new Map<string, Uint8Array>();
  return {
    log: {
      read: async name => logs.get(assertLogName(name)) ?? null,
      async extend(name, next, validate) {
        const prior = logs.get(assertLogName(name));
        if (prior && (next.length <= prior.length || utf8(next.subarray(0, prior.length)) !== utf8(prior))) throw new Error('JOURNAL_CORRUPT');
        validate(next);
        logs.set(name, next.slice());
      },
      async create(name, bytes) {
        if (logs.has(assertLogName(name))) return false;
        logs.set(name, bytes.slice());
        return true;
      },
      list: async (prefix, limit) => [...logs.keys()].filter(name => name.startsWith(prefix)).sort().slice(0, limit),
    },
    // One call, one store: there is no other holder to exclude.
    leases: reentrantLeases({ hold: (_key, action) => action() }),
  };
}
