// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P01, P02): the request a Bitcoin-origin bridge runs with, shared by the chat card and the Canvas.
 *
 * A Bitcoin-origin bridge is a universal bridge node funded in native BTC through Relay (`isBitcoinOriginBridgeNode`, `readBitcoinOriginBridge`).
 * It never runs on the account-wallet universal router: the native BTC transfer flow coordinates it (`btcx-` runs; the owner's proven UniSat
 * wallet signs FloFi's deposit PSBT). The Bridge from Bitcoin panel (`components/dashboard/bitcoin-bridge.tsx`) runs it with a locked request:
 * the destination, the asset, the amount and the recipient are fixed by the reviewed workflow, never chosen again in the panel.
 */
import { bitcoinOriginOutput, isBitcoinOriginBridgeNode, readBitcoinOriginBridge, UNIVERSAL_NETWORKS, universalNetworkOfChain, type BitcoinOriginBridgeFields,
  type BitcoinOriginOutput, type SemanticWorkflow, type UniversalSourceNetworkKey } from '@defi-workflow-engine/workflow-contracts';
import type { BitcoinTransferAmount } from './bitcoin-amount';

/** What the Bridge from Bitcoin panel runs (the server re-checks every field, and an approval handoff's run must match its reviewed node). */
export type BitcoinOriginLockedRequest = { readonly destinationChain: string; readonly outputAsset: { readonly kind: 'NATIVE' } | { readonly kind: 'TOKEN'; readonly address: string };
  readonly amount: BitcoinTransferAmount; readonly recipient: string; readonly slippageBps?: number };
export type BitcoinOriginBridgeDetails = BitcoinOriginBridgeFields & { readonly destination: UniversalSourceNetworkKey; readonly destinationLabel: string;
  readonly ecosystem: 'EVM' | 'SOLANA'; readonly output: BitcoinOriginOutput };

/** The Bitcoin-origin bridge a node declares, only on a verified route (Relay's matrix); null for any other node or an unverified pair. */
export function bitcoinOriginBridgeDetails(node: SemanticWorkflow['nodes'][number]): BitcoinOriginBridgeDetails | null {
  if (!isBitcoinOriginBridgeNode(node)) return null;
  let fields: BitcoinOriginBridgeFields;
  try { fields = readBitcoinOriginBridge({ ...node, dependencies: [] }); } catch { return null; }
  const network = universalNetworkOfChain(fields.destinationChain);
  if (!network || network.ecosystem === 'BITCOIN') return null;
  const output = bitcoinOriginOutput(network.key, fields.outputAsset);
  if (!output || output.decimals !== fields.outputDecimals) return null;
  return { ...fields, destination: network.key as UniversalSourceNetworkKey, destinationLabel: network.name, ecosystem: network.ecosystem, output };
}

/**
 * The locked request of a reviewed Bitcoin-origin node. `CONNECTED_DESTINATION_WALLET` becomes the owner's connected wallet of the destination
 * ecosystem (`connectedDestination`); null when that wallet is not known yet (the surface asks for it, nothing is assumed).
 */
export function bitcoinOriginLockedRequest(details: BitcoinOriginBridgeDetails, connectedDestination: string | null | undefined): BitcoinOriginLockedRequest | null {
  const explicit = details.recipient !== 'CONNECTED_DESTINATION_WALLET' && details.recipient !== 'CONNECTED_OWNER';
  const recipient = explicit ? details.recipient : connectedDestination ?? null;
  if (!recipient) return null;
  return { destinationChain: details.destinationChain, outputAsset: details.outputAsset, amount: { kind: 'SATS', sats: details.amountSats }, recipient,
    slippageBps: details.slippageBps };
}

/** The ecosystem of a Bitcoin-origin destination network (the wallet that receives). */
export const bitcoinOriginDestinationEcosystem = (key: UniversalSourceNetworkKey): 'EVM' | 'SOLANA' => UNIVERSAL_NETWORKS[key].ecosystem === 'SOLANA' ? 'SOLANA' : 'EVM';
