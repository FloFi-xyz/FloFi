// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from './canonical.js';
import { TRANSFER_ACTION } from './native-transfer.js';
import { parseBitcoinAddress } from './bitcoin-address.js';
import { BITCOIN_MAINNET } from './universal-router-networks.js';
import type { SemanticWorkflow } from './semantic-workflow.js';
/**
 * BUILD-BITCOIN-WALLET-003: a native BTC transfer on Bitcoin Mainnet, on the same chain-neutral `asset.transfer` action as the EVM and Solana
 * transfers. The amount is exact (satoshis, native BTC with 8 decimals); the recipient is always an explicit Bitcoin Mainnet address. The source
 * is never declared here: it is the owner's proven wallet at execution, whose outpoints the `bitcoin-transfer` flow verifies, reserves and plans.
 * BUILD-BITCOIN-CROSSCHAIN-004: Bitcoin is also a universal-router source (native BTC through Relay); this node is a same-chain transfer only.
 */
export const BITCOIN_TRANSFER_ADAPTER = 'bitcoin.p2wpkh-transfer';
export type BitcoinTransferFields = { readonly amountSats: string; readonly recipient: string };
type Node = SemanticWorkflow['nodes'][number];
/** Bitcoin's supply ceiling, the largest amount any output can carry. */
const MAX_SATS = 21_000_000n * 100_000_000n;
const AMOUNT = /^[1-9][0-9]{0,15}$/;
const adapterOf = (node: { readonly adapterConstraints: { readonly adapters: readonly { readonly id: string }[] } }) =>
  node.adapterConstraints.adapters.length === 1 ? node.adapterConstraints.adapters[0]!.id : null;
export const isBitcoinTransferNode = (node: { readonly actionType: string; readonly chainId?: string; readonly adapterConstraints: { readonly adapters: readonly { readonly id: string }[] } }) =>
  node.actionType === TRANSFER_ACTION && adapterOf(node) === BITCOIN_TRANSFER_ADAPTER;
const ordered = (n: Node) => ({ ...n, inputs: [...n.inputs].sort((a, b) => a.name.localeCompare(b.name)) });

export function createBitcoinTransferNode(nodeId: string, fields: BitcoinTransferFields): Node {
  const recipient = parseBitcoinAddress(fields?.recipient);
  if (!fields || typeof fields.amountSats !== 'string' || !AMOUNT.test(fields.amountSats) || BigInt(fields.amountSats) > MAX_SATS || !recipient || recipient.address !== fields.recipient)
    throw new Error('BITCOIN_TRANSFER_FIELDS_INVALID');
  const quantity = { asset: { chainId: BITCOIN_MAINNET, nativeId: 'BTC', decimals: 8 }, amount: fields.amountSats };
  return { nodeId, actionType: TRANSFER_ACTION, actionSchemaVersion: '1.0.0', chainId: BITCOIN_MAINNET, requiredCapabilities: [BITCOIN_TRANSFER_ADAPTER],
    adapterConstraints: { adapters: [{ id: BITCOIN_TRANSFER_ADAPTER, version: '1.0.0' }], protocols: ['native'] },
    inputs: [{ name: 'amount', kind: 'QUANTITY', value: quantity }, { name: 'recipient', kind: 'ACCOUNT', value: { chainId: BITCOIN_MAINNET, address: recipient.address } }],
    expectedOutputs: [], dependencies: [], userConstraints: [{ kind: 'MAXIMUM_INPUT', quantity }],
    failurePolicy: 'ABORT', requiredAuthorizationClass: 'MODE_A', lockedParameters: [], editableBounds: [] };
}
/** Closed semantic declaration: any extra port, constraint, lock, dependency, another chain or a non-canonical address is refused. */
export function readBitcoinTransferNode(node: Node): BitcoinTransferFields {
  if (!isBitcoinTransferNode(node) || node.chainId !== BITCOIN_MAINNET) throw new Error('BITCOIN_TRANSFER_PORTS_INVALID');
  const amount = node.inputs.find(p => p.name === 'amount'), recipient = node.inputs.find(p => p.name === 'recipient');
  if (amount?.kind !== 'QUANTITY' || recipient?.kind !== 'ACCOUNT' || recipient.value.chainId !== BITCOIN_MAINNET || amount.value.asset.chainId !== BITCOIN_MAINNET ||
      !('nativeId' in amount.value.asset) || amount.value.asset.nativeId !== 'BTC' || amount.value.asset.decimals !== 8) throw new Error('BITCOIN_TRANSFER_PORTS_INVALID');
  const fields: BitcoinTransferFields = { amountSats: amount.value.amount, recipient: recipient.value.address };
  let canonical: Node;
  try { canonical = createBitcoinTransferNode(node.nodeId, fields); } catch { throw new Error('BITCOIN_TRANSFER_DECLARATION_INVALID'); }
  if (canonicalJson(ordered(node)) !== canonicalJson(ordered(canonical))) throw new Error('BITCOIN_TRANSFER_DECLARATION_INVALID');
  return fields;
}
