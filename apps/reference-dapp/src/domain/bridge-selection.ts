// SPDX-License-Identifier: AGPL-3.0-only
import { isUniversalQuoteSubject, createRouterBridgeNode, routerPair, validateUniversalBridgeWorkflow, type SemanticWorkflow,
  type RoutingProvider, type UniversalRoutingProvider } from '@defi-workflow-engine/workflow-contracts';

const fail = (code: string): never => { throw new Error(code); };

/** Project only a registered, exact mainnet token pair into the existing Across execution adapter.
 * Each candidate is restricted to one provider, including every refresh after Review. */
export function certifiedBridgeCandidates(workflow: SemanticWorkflow) {
  const f = validateUniversalBridgeWorkflow(workflow);
  if (isUniversalQuoteSubject(f.recipient)) return fail('UNIVERSAL_RECIPIENT_INVALID');
  if (f.inputAsset.kind !== 'TOKEN' || f.outputAsset.kind !== 'TOKEN' || f.recipient === 'CONNECTED_DESTINATION_WALLET') return [];
  const pair = routerPair(f.sourceChain, f.inputAsset.address, f.destinationChain, f.outputAsset.address);
  if (!pair || pair.source.decimals !== f.inputAsset.decimals || pair.destination.decimals !== f.outputAsset.decimals) return [];
  return f.providers.filter((id): id is RoutingProvider => id === 'lifi' || id === 'across').flatMap(provider => {
    try {
      const node = createRouterBridgeNode(f.nodeId, { sourceChain: f.sourceChain, inputToken: pair.source.address,
        destinationChain: f.destinationChain, outputToken: pair.destination.address, recipient: f.recipient,
        slippageBps: f.slippageBps, amount: f.amount, providers: [provider] });
      return [{ provider, workflow: { ...workflow, nodes: [node] } }];
    } catch { return []; } // An unsupported slippage bound must never be clamped.
  });
}

/** Responses are already transaction-simulated by the respective adapters. Both minima are in
 * destination base units after provider fees. The source fee obligation is not a second output debit. */
export function bestPreparedBridge<T extends { review: { expiresAt: string; route: { minimumOutput: string };
  selection: { selected: UniversalRoutingProvider } } }>(workflow: SemanticWorkflow, prepared: readonly T[], now: number): T | null {
  const fields = validateUniversalBridgeWorkflow(workflow);
  let best: T | null = null;
  for (const id of fields.providers) {
    const candidate = prepared.find(r => r.review.selection.selected === id && Date.parse(r.review.expiresAt) > now &&
      /^[1-9][0-9]{0,77}$/.test(r.review.route.minimumOutput));
    if (!candidate) continue;
    if (fields.selection === 'PREFERENCE_ORDER') return candidate;
    if (!best || BigInt(candidate.review.route.minimumOutput) > BigInt(best.review.route.minimumOutput)) best = candidate;
  }
  return best;
}

/** Only a provider projection of this exact bound step can reattach its durable owner run. */
export function matchesCertifiedBridge(authored: SemanticWorkflow, prepared: SemanticWorkflow): boolean {
  try {
    return certifiedBridgeCandidates(authored).some(candidate => JSON.stringify(candidate.workflow) === JSON.stringify(prepared));
  } catch { return false; }
}

/** Provider choice cannot recover an authority, admission or cancellation failure. */
export function stopsBridgeSelection(code: string): boolean {
  return /OWNER|SESSION|AUTHORIZ|HANDOFF|SUBMISSION|REVIEW_CHANGED|CANCELLED/.test(code) ||
    ['SIMULATION_BUSY', 'SIMULATION_RATE_LIMITED', 'MCP_REQUEST_TIMEOUT'].includes(code);
}
