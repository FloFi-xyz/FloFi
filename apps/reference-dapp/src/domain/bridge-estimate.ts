// SPDX-License-Identifier: AGPL-3.0-only
import { ARBITRUM_BASE_ASSETS, BASE_BASE_ASSETS } from '@defi-workflow-engine/action-registry';
import type { Workflow } from './initial-workflow';
import { universalBridgeDetails, universalKeyOfCanvasLabel, universalBridgeFields, universalCanvasInput } from './universal-bridge-authoring';
import { routerDetails, ROUTER_ROUTING } from './router-authoring';
import type { SequenceStep } from './workflow-sequence';
import type { DiscoveryResult } from '../server/universal-router/discovery';
import type { DiscoveryRequestInput } from '../server/universal-router/requests';
import { operationWalletAddress } from './wallet-inventory';

/** One node's declared economics; dependencies stay in the original IR and remain mandatory at execution. */
export function bridgeEstimateRequest(node: Workflow['nodes'][number], owner?: string | null, destinationWallet?: string | null): DiscoveryRequestInput | null {
  const universal = universalBridgeDetails(node), legacy = routerDetails(node);
  const source = legacy ? universalKeyOfCanvasLabel(legacy.source) : null, destination = legacy ? universalKeyOfCanvasLabel(legacy.destination) : null;
  const fields = universal?.fields ?? (legacy && source && destination ? {
    ...universalBridgeFields({ ...universalCanvasInput({ source, destination }, legacy.amount, { inputAsset: legacy.token, outputAsset: legacy.destinationToken }),
      recipient: legacy.recipient, slippage: legacy.slippage }), providers: ROUTER_ROUTING[legacy.routing],
  } : null);
  const src = universal?.source ?? source, dst = universal?.destination ?? destination;
  if (!fields || !src || !dst) return null;
  const display = (symbol: string | undefined) => symbol && !symbol.includes('@') ? { symbol } : {};
  const inputToken = fields.inputAsset.kind === 'NATIVE' ? { kind: 'NATIVE' as const } : { ...fields.inputAsset, ...display(universal?.inputSymbol ?? legacy?.token) };
  const outputToken = fields.outputAsset.kind === 'NATIVE' ? { kind: 'NATIVE' as const } : { ...fields.outputAsset, ...display(universal?.outputSymbol ?? legacy?.destinationToken) };
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin source is quoted for Relay's public subject (the proven UniSat address is bound only by the
  // Bitcoin-origin flow at its own quote); an EVM or Solana wallet is never sent as a Bitcoin owner.
  const sourceWallet = src === 'bitcoin' ? null : operationWalletAddress(src === 'solana' ? 'solana' : 'evm', owner);
  const receivingWallet = operationWalletAddress(dst === 'solana' ? 'solana' : 'evm', destinationWallet);
  const recipient = fields.recipient === 'CONNECTED_OWNER' ? sourceWallet : fields.recipient === 'CONNECTED_DESTINATION_WALLET' ? receivingWallet : fields.recipient;
  return { source: src, destination: dst, inputToken, outputToken, amount: fields.amount, slippageBps: fields.slippageBps, providers: fields.providers,
    ...sourceWallet ? { owner: sourceWallet } : {}, ...recipient ? { recipient } : {} };
}

/** KAN-161. Probe the funded cap against the current swap minimum before showing a swap Review.
 * Only for this corridor. Discovery never replaces the bridge's own simulation with the actual delivery. */
export async function checkFundedBridge(steps: readonly SequenceStep[], cursor: number, minimum: string, account: string | undefined,
  discover: (request: DiscoveryRequestInput) => Promise<{ ok: true; value: DiscoveryResult } | { ok: false }>): Promise<void> {
  const step = steps[cursor + 1], node = step?.projection.nodes.find(n => n.nodeId === step.nodeId);
  if (!step || !node || step.fundedBy !== cursor || !step.input) return;
  const bridge = universalBridgeDetails(node);
  if (bridge?.source !== 'base' || bridge.destination !== 'arbitrum-one' || !bridge.fields.providers.includes('relay')) return;
  const { inputAsset, outputAsset } = bridge.fields;
  const wrapped = (catalog: typeof BASE_BASE_ASSETS, asset: typeof inputAsset) => asset.kind === 'TOKEN' &&
    catalog.assets.some(a => a.assetClass === 'WRAPPED_NATIVE' && a.address === asset.address && a.decimals === asset.decimals);
  if (!(inputAsset.kind === 'NATIVE' || wrapped(BASE_BASE_ASSETS, inputAsset)) || !wrapped(ARBITRUM_BASE_ASSETS, outputAsset)) return;
  const request = bridgeEstimateRequest(node, account);
  const ceiling = step.share ? BigInt(minimum) * BigInt(step.share) / 10_000n : BigInt(step.input.amount);
  const amount = (ceiling < BigInt(minimum) ? ceiling : BigInt(minimum)).toString();
  if (!request || amount === '0') throw new Error('SEQUENCE_BRIDGE_UNAVAILABLE');
  const result = await discover({ ...request, amount }).catch(() => null);
  const candidates = result?.ok ? result.value.candidates : [];
  if (candidates.some(c => c.status === 'EXECUTABLE' && c.executableBy === 'UNIVERSAL_ROUTER')) return;
  throw new Error(candidates.some(c => c.reason === 'RELAY_ORDER_REFUND_RECIPIENT_UNEXPECTED') ? 'SEQUENCE_BRIDGE_REFUND_UNVERIFIED' : 'SEQUENCE_BRIDGE_UNAVAILABLE');
}
