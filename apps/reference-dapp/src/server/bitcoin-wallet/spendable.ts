// SPDX-License-Identifier: AGPL-3.0-only
import { bitcoinHeaderProofOfWork, BITCOIN_TXID, parseBitcoinHeader, parseBitcoinTransaction, verifyBitcoinMerkleBranch } from '@defi-workflow-engine/reference-compiler';
import { BITCOIN_MAXIMUM_SATOSHIS, parseBitcoinAddress } from '@defi-workflow-engine/workflow-contracts';
import { bitcoinTip, type BitcoinReader } from '../universal-router/bitcoin-chain.ts';
import { isBitcoinOwnerAddress } from './owner-script.ts';
import type { BitcoinTransferUtxo } from './transfer-plan.ts';

const MAX_LISTED_OUTPUTS = 500;
const CONCURRENT_TRANSACTIONS = 6;

type ListedOutput = { readonly txid: string; readonly vout: number; readonly value: number; readonly height: number; readonly blockHash: string };
export type BitcoinUtxoChainPoint = { readonly height: number; readonly blockHash: string };
export type BitcoinUtxoAssetState = 'PLAIN_BTC' | 'ASSET_BEARING' | 'UNKNOWN';

/**
 * A server-side classifier for protocols carried by outpoints, such as inscriptions, Runes and Alkanes.
 * Esplora's Bitcoin consensus view cannot supply this result. Classify exact outpoints at the requested
 * chain point and return UNKNOWN when coverage or synchronization is incomplete.
 */
export type ClassifyBitcoinUtxos = (input: {
  readonly tip: BitcoinUtxoChainPoint;
  readonly utxos: readonly BitcoinTransferUtxo[];
}) => Promise<{
  readonly tip: BitcoinUtxoChainPoint;
  readonly results: readonly { readonly txid: string; readonly vout: number; readonly state: BitcoinUtxoAssetState }[];
}>;

const fail = (code: string): never => { throw new Error(code); };
const invalid = () => fail('BITCOIN_WALLET_UTXO_RESPONSE_INVALID');
const disagreement = () => fail('BITCOIN_WALLET_UTXO_INDEXERS_DISAGREE');
const outpointId = (output: { readonly txid: string; readonly vout: number }) => `${output.txid}:${output.vout}`;
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}
function parse(value: string | null): unknown {
  if (value === null) return invalid();
  try { return JSON.parse(value) as unknown; } catch { return invalid(); }
}
function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return invalid();
  return value;
}
function hash(value: unknown): string {
  if (typeof value !== 'string' || !BITCOIN_TXID.test(value)) return invalid();
  return value;
}

function confirmedOutputs(text: string | null): ReadonlyMap<string, ListedOutput> {
  const parsed = parse(text);
  if (!Array.isArray(parsed)) return invalid();
  // Fail the whole snapshot on overflow so MAX is never computed from an arbitrary truncated list.
  if (parsed.length > MAX_LISTED_OUTPUTS) return fail('BITCOIN_WALLET_UTXO_SCAN_LIMIT');
  const confirmed = new Map<string, ListedOutput>();
  const seen = new Set<string>();
  for (const raw of parsed) {
    const row = object(raw), status = object(row.status);
    const txid = hash(row.txid), vout = integer(row.vout, 0, 0xfffffffe), value = integer(row.value, 0, Number(BITCOIN_MAXIMUM_SATOSHIS));
    const id = outpointId({ txid, vout });
    if (seen.has(id) || typeof status.confirmed !== 'boolean') return invalid();
    seen.add(id);
    if (status.confirmed) confirmed.set(id, { txid, vout, value, height: integer(status.block_height, 1, 0xffffffff), blockHash: hash(status.block_hash) });
  }
  return confirmed;
}

async function blockAt(reader: BitcoinReader, height: number): Promise<string> {
  const names = await Promise.all(reader.indexers.map(async indexer => hash((await indexer.get(`/block-height/${height}`))?.trim())));
  const first = names[0]!;
  if (names.some(name => name !== first)) return disagreement();
  return first;
}

function coinbaseInput(raw: string): boolean {
  // A coinbase has exactly one input whose previous outpoint is null. A single input uses a one-byte CompactSize.
  const afterVersion = raw.startsWith('0001', 8) ? 12 : 8;
  return raw.startsWith(`01${'00'.repeat(32)}ffffffff`, afterVersion);
}

async function verifyFundingTransaction(reader: BitcoinReader, outputs: readonly ListedOutput[], ownerScript: string, tip: BitcoinUtxoChainPoint) {
  const { txid, height, blockHash } = outputs[0]!;
  const primary = reader.indexers[0]!;
  const [hex, headerHex, proofText, canonicalBlock] = await Promise.all([
    primary.get(`/tx/${txid}/hex`), primary.get(`/block/${blockHash}/header`), primary.get(`/tx/${txid}/merkle-proof`), blockAt(reader, height),
  ]);
  if (canonicalBlock !== blockHash) return disagreement();
  if (hex === null || headerHex === null) return invalid();
  const raw = hex.trim().toLowerCase();
  const tx = parseBitcoinTransaction(raw);
  const header = parseBitcoinHeader(headerHex.trim()), proof = object(parse(proofText));
  if (header.hash !== blockHash || (reader.proofOfWork === 'MAINNET' && !bitcoinHeaderProofOfWork(header)) ||
      tx.txid !== txid || proof.block_height !== height || typeof proof.pos !== 'number' || !Array.isArray(proof.merkle) ||
      !verifyBitcoinMerkleBranch(txid, proof.merkle, proof.pos, header.merkleRoot)) return invalid();
  const coinbase = coinbaseInput(raw), confirmations = tip.height - height + 1;
  return outputs.map(({ vout, value, height: outputHeight, blockHash: outputHash }): BitcoinTransferUtxo => {
    const actual = tx.outputs[vout];
    if (outputHeight !== height || outputHash !== blockHash || actual?.script !== ownerScript || actual.value !== BigInt(value)) return invalid();
    return Object.freeze({ txid, vout, valueSats: actual.value.toString(), scriptPubKey: actual.script, coinbase, confirmations });
  }).filter(output => BigInt(output.valueSats) > 0n && confirmations >= (coinbase ? Math.max(reader.finalConfirmations, 100) : reader.finalConfirmations));
}

/**
 * Returns confirmed, recognized plain-BTC outpoints for a previously proven payment address (`owner-script.ts`).
 * The caller must enforce owner/session scope, atomically reserve selected outpoints, and repeat these
 * checks before wallet handoff and again before broadcasting. A read cannot prevent a competing spend.
 */
export async function readSpendableBitcoinOutputs(reader: BitcoinReader, ownerAddress: unknown,
  classify: ClassifyBitcoinUtxos): Promise<readonly BitcoinTransferUtxo[]> {
  const owner = parseBitcoinAddress(ownerAddress);
  if (!owner || !isBitcoinOwnerAddress(owner.address)) return fail('BITCOIN_WALLET_ADDRESS_UNSUPPORTED');
  if (reader.indexers.length < 2 || reader.indexers.length > 4 || new Set(reader.indexers.map(indexer => indexer.name)).size !== reader.indexers.length ||
      !Number.isSafeInteger(reader.finalConfirmations) || reader.finalConfirmations < 1 || reader.finalConfirmations > 100)
    return fail('BITCOIN_WALLET_UTXO_READER_INVALID');
  if (typeof classify !== 'function') return fail('BITCOIN_WALLET_UTXO_CLASSIFIER_UNAVAILABLE');

  const height = await bitcoinTip(reader);
  const [blockHash, listings] = await Promise.all([
    blockAt(reader, height),
    Promise.all(reader.indexers.map(async indexer => confirmedOutputs(await indexer.get(`/address/${owner.address}/utxo`)))),
  ]);
  const tip = Object.freeze({ height, blockHash });
  const candidates = listings[0]!;
  for (const listing of listings.slice(1)) {
    if (listing.size !== candidates.size) return disagreement();
    for (const [id, output] of candidates) {
      const corroboration = listing.get(id);
      if (!corroboration || corroboration.value !== output.value || corroboration.height !== output.height || corroboration.blockHash !== output.blockHash)
        return disagreement();
    }
  }
  if (candidates.size === 0) return [];

  const byTxid = new Map<string, ListedOutput[]>();
  for (const output of candidates.values()) {
    if (output.height > height) return disagreement();
    const group = byTxid.get(output.txid);
    if (group) group.push(output);
    else byTxid.set(output.txid, [output]);
  }
  const groups = [...byTxid.values()];
  const confirmed: BitcoinTransferUtxo[] = [];
  for (let at = 0; at < groups.length; at += CONCURRENT_TRANSACTIONS) {
    const verified = await Promise.all(groups.slice(at, at + CONCURRENT_TRANSACTIONS).map(group => verifyFundingTransaction(reader, group, owner.scriptPubKey, tip)));
    confirmed.push(...verified.flat());
  }
  if (confirmed.length === 0) return [];

  const classified = await classify({ tip, utxos: Object.freeze(confirmed) });
  if (!classified || classified.tip?.height !== tip.height || classified.tip.blockHash !== tip.blockHash ||
      !Array.isArray(classified.results) || classified.results.length > confirmed.length)
    return fail('BITCOIN_WALLET_UTXO_CLASSIFICATION_INVALID');
  const known = new Set(confirmed.map(outpointId));
  const states = new Map<string, BitcoinUtxoAssetState>();
  for (const result of classified.results) {
    if (!result || typeof result.txid !== 'string' || !Number.isInteger(result.vout)) return fail('BITCOIN_WALLET_UTXO_CLASSIFICATION_INVALID');
    const key = outpointId(result);
    if (!known.has(key) || states.has(key) || !['PLAIN_BTC', 'ASSET_BEARING', 'UNKNOWN'].includes(result.state))
      return fail('BITCOIN_WALLET_UTXO_CLASSIFICATION_INVALID');
    states.set(key, result.state);
  }

  const plain = confirmed.filter(outpoint => states.get(outpointId(outpoint)) === 'PLAIN_BTC');
  const unspent: BitcoinTransferUtxo[] = [];
  for (let at = 0; at < plain.length; at += CONCURRENT_TRANSACTIONS) {
    const open = await Promise.all(plain.slice(at, at + CONCURRENT_TRANSACTIONS).map(async outpoint => {
      const spent = await Promise.all(reader.indexers.map(async indexer => {
        const status = object(parse(await indexer.get(`/tx/${outpoint.txid}/outspend/${outpoint.vout}`)));
        if (typeof status.spent !== 'boolean') return invalid();
        return status.spent;
      }));
      return spent.some(Boolean) ? null : outpoint;
    }));
    unspent.push(...open.filter(outpoint => outpoint !== null));
  }
  if (await blockAt(reader, height) !== tip.blockHash) return disagreement();
  return unspent;
}
