// SPDX-License-Identifier: AGPL-3.0-only
import { BITCOIN_TXID } from '@defi-workflow-engine/reference-compiler';
import { BITCOIN_MAXIMUM_SATOSHIS, parseBitcoinAddress } from '@defi-workflow-engine/workflow-contracts';
import type { BitcoinIndexer, BitcoinReader } from '../universal-router/bitcoin-chain';

export type BitcoinWalletTransaction = {
  readonly txid: string;
  readonly confirmed: boolean;
  readonly blockHeight: number | null;
  readonly blockTimeSeconds: number | null;
  readonly receivedSats: string;
  readonly spentSats: string;
  readonly netSats: string;
};

export type BitcoinWalletSnapshot = {
  readonly address: string;
  /** Confirmed balance of this address as reported by a Bitcoin indexer. */
  readonly confirmedSats: string;
  /** The mempool's net effect on this address. Pending spends can make it negative. */
  readonly pendingDeltaSats: string;
  readonly transactions: readonly BitcoinWalletTransaction[];
  readonly nextCursor: string | null;
};

const FIRST_CONFIRMED_PAGE_LIMIT = 50;
const CONFIRMED_PAGE_SIZE = 25;
const PENDING_PAGE_SIZE = 50;
const invalid = (): never => { throw new Error('BITCOIN_WALLET_RESPONSE_INVALID'); };

function parseJson(text: string | null): unknown {
  if (text === null) return invalid();
  try { return JSON.parse(text) as unknown; } catch { return invalid(); }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}

function integer(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return invalid();
  return value;
}

function statsDelta(value: unknown): bigint {
  const stats = object(value);
  // Cumulative received/spent values can exceed circulating supply over time. Subtract exact integers before checking the balance.
  return BigInt(integer(stats.funded_txo_sum)) - BigInt(integer(stats.spent_txo_sum));
}

function matchingOutput(value: unknown, scriptPubKey: string): { matches: boolean; sats: bigint } {
  const output = object(value);
  if (typeof output.scriptpubkey !== 'string' || !/^(?:[a-f0-9]{2})*$/i.test(output.scriptpubkey)) return invalid();
  const sats = BigInt(integer(output.value, 0, Number(BITCOIN_MAXIMUM_SATOSHIS)));
  const matches = output.scriptpubkey.toLowerCase() === scriptPubKey;
  return { matches, sats: matches ? sats : 0n };
}

function transaction(value: unknown, scriptPubKey: string): BitcoinWalletTransaction {
  const tx = object(value), status = object(tx.status);
  if (typeof tx.txid !== 'string' || !BITCOIN_TXID.test(tx.txid) || typeof status.confirmed !== 'boolean' ||
      !Array.isArray(tx.vin) || tx.vin.length === 0 || !Array.isArray(tx.vout) || tx.vout.length === 0) return invalid();
  let related = false, spent = 0n, received = 0n;
  for (const raw of tx.vin) {
    const input = object(raw);
    if (input.is_coinbase === true) {
      if (tx.vin.length !== 1 || input.prevout !== null || !status.confirmed) return invalid();
      continue;
    }
    const prevout = matchingOutput(input.prevout, scriptPubKey);
    related ||= prevout.matches;
    spent += prevout.sats;
  }
  for (const raw of tx.vout) {
    const output = matchingOutput(raw, scriptPubKey);
    related ||= output.matches;
    received += output.sats;
  }
  if (!related || spent > BITCOIN_MAXIMUM_SATOSHIS || received > BITCOIN_MAXIMUM_SATOSHIS) return invalid();
  if (status.confirmed && (typeof status.block_hash !== 'string' || !BITCOIN_TXID.test(status.block_hash))) return invalid();
  return { txid: tx.txid, confirmed: status.confirmed,
    blockHeight: status.confirmed ? integer(status.block_height, 1, 0xffffffff) : null,
    blockTimeSeconds: status.confirmed ? integer(status.block_time, 1, 0xffffffff) : null,
    receivedSats: received.toString(), spentSats: spent.toString(), netSats: (received - spent).toString() };
}

async function history(indexer: BitcoinIndexer, path: string, after: string | undefined) {
  if (after === undefined) return indexer.get(`${path}/txs`);
  const page = await indexer.get(`${path}/txs/chain/${after}`);
  // Mempool's REST gateway uses a query cursor, while Esplora serves a confirmed-only path.
  return page ?? indexer.get(`${path}/txs?after_txid=${after}`);
}

/** Display-only state for a single authorized address. Never use an indexer snapshot for spending or settlement proof. */
export async function readBitcoinWallet(reader: Pick<BitcoinReader, 'indexers'>, address: unknown, after?: string): Promise<BitcoinWalletSnapshot> {
  const wallet = parseBitcoinAddress(address);
  if (!wallet) throw new Error('BITCOIN_WALLET_ADDRESS_INVALID');
  if (after !== undefined && (typeof after !== 'string' || !BITCOIN_TXID.test(after))) throw new Error('BITCOIN_WALLET_CURSOR_INVALID');
  const path = `/address/${wallet.address}`;
  for (const indexer of reader.indexers) {
    try {
      const [statsText, transactionsText] = await Promise.all([indexer.get(path), history(indexer, path, after)]);
      const stats = object(parseJson(statsText));
      if (stats.address !== wallet.address) return invalid();
      const confirmed = statsDelta(stats.chain_stats), pending = statsDelta(stats.mempool_stats);
      if (confirmed < 0n || confirmed > BITCOIN_MAXIMUM_SATOSHIS || confirmed + pending < 0n || confirmed + pending > BITCOIN_MAXIMUM_SATOSHIS) return invalid();
      const list = parseJson(transactionsText);
      if (!Array.isArray(list) || list.length > CONFIRMED_PAGE_SIZE + PENDING_PAGE_SIZE) return invalid();
      const transactions = list.map(tx => transaction(tx, wallet.scriptPubKey));
      const mined = transactions.filter(tx => tx.confirmed);
      // Mempool can fill the first page with 50 confirmed transactions. Confirmed-only cursor pages still hold at most 25.
      const confirmedLimit = after === undefined ? FIRST_CONFIRMED_PAGE_LIMIT : CONFIRMED_PAGE_SIZE;
      if (mined.length > confirmedLimit || transactions.length - mined.length > PENDING_PAGE_SIZE ||
          (after !== undefined && (mined.length !== transactions.length || mined.some(tx => tx.txid === after))) ||
          new Set(transactions.map(tx => tx.txid)).size !== transactions.length) return invalid();
      return { address: wallet.address, confirmedSats: confirmed.toString(), pendingDeltaSats: pending.toString(), transactions,
        nextCursor: mined.length >= CONFIRMED_PAGE_SIZE ? mined.at(-1)!.txid : null };
    } catch { /* Read a complete snapshot from the next indexer, without mixing balances and transaction lists. */ }
  }
  throw new Error('BITCOIN_WALLET_READ_UNAVAILABLE');
}
