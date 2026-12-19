// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-003: the shared Send authoring (Canvas card, chat grammar, Copilot, channels, MCP and the Developer API) on Bitcoin Mainnet —
 * native BTC only, an exact amount written in BTC, to an explicit Bitcoin Mainnet address. Wrapped or synthetic bitcoin is never BTC here, the source
 * is never declared (the owner's proven wallet at execution) and nothing routes BTC to another network.
 */
import { createBitcoinTransferNode, isBitcoinTransferNode, parseBitcoinAddress, readBitcoinTransferNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { formatBtc, parseBitcoinAmount } from './bitcoin-amount';

export const BITCOIN_TRANSFER_NETWORK = 'Bitcoin' as const;
export type BitcoinTransferDetails = { readonly network: typeof BITCOIN_TRANSFER_NETWORK; readonly asset: 'BTC'; readonly amount: string; readonly amountSats: string;
  readonly recipient: string };

/** `amount`: BTC as a decimal string ("0.001"; a Portuguese decimal comma is accepted); `recipient`: an explicit Bitcoin Mainnet address. */
export function createBitcoinTransferNodeFrom(nodeId: string, input: { readonly asset: string; readonly amount: string; readonly recipient: string }):
  SemanticWorkflow['nodes'][number] {
  if (input.asset.toUpperCase() !== 'BTC') throw new Error('BITCOIN_TRANSFER_ASSET_UNSUPPORTED');
  if (!input.recipient || input.recipient === 'CONNECTED_OWNER') throw new Error('BITCOIN_TRANSFER_RECIPIENT_REQUIRED');
  const recipient = parseBitcoinAddress(input.recipient.trim());
  if (!recipient) throw new Error('BITCOIN_ADDRESS_INVALID');
  const amountSats = parseBitcoinAmount(input.amount, 'BTC');
  if (!amountSats) throw new Error('BITCOIN_TRANSFER_AMOUNT_INVALID');
  return createBitcoinTransferNode(nodeId, { amountSats, recipient: recipient.address });
}

export function bitcoinTransferDetails(node: SemanticWorkflow['nodes'][number]): BitcoinTransferDetails | null {
  if (!isBitcoinTransferNode(node)) return null;
  try {
    const fields = readBitcoinTransferNode(node);
    return { network: BITCOIN_TRANSFER_NETWORK, asset: 'BTC', amount: formatBtc(fields.amountSats), amountSats: fields.amountSats, recipient: fields.recipient };
  } catch { return null; }
}
