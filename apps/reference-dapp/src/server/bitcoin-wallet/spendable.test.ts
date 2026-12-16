// SPDX-License-Identifier: AGPL-3.0-only
import { parseBitcoinHeader, parseBitcoinTransaction } from '@defi-workflow-engine/reference-compiler';
import { parseBitcoinAddress } from '@defi-workflow-engine/workflow-contracts';
import { describe, expect, it, vi } from 'vitest';
import { createBitcoinReader } from '../universal-router/bitcoin-chain';
import { readSpendableBitcoinOutputs, type ClassifyBitcoinUtxos } from './spendable';
import { bitcoinTransferBytes } from './transfer-plan';

const ADDRESS = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const SCRIPT = parseBitcoinAddress(ADDRESS)!.scriptPubKey;
const HEIGHT = 900_000;
const TIP = 'ab'.repeat(32);
const PRIMARY = 'https://primary.example/api';
const SECONDARY = 'https://secondary.example/api';
const OUTPOINTS = `/address/${ADDRESS}/utxo`;

function fundingOutput({ coinbase = false, vouts = 1, height = HEIGHT - 5 } = {}) {
  const input = { txid: (coinbase ? '00' : '12').repeat(32), vout: coinbase ? 0xffffffff : 0,
    scriptPubKey: SCRIPT, confirmations: 1, valueSats: '10000', coinbase };
  const outputs = Array.from({ length: vouts }, (_, i) => ({ scriptPubKey: SCRIPT, valueSats: String(800 + i) }));
  const unsigned = bitcoinTransferBytes([input], outputs).unsigned;
  // Insert the coinbase's fixture-only two-byte scriptSig in place of the ordinary empty input script.
  const raw = (coinbase ? Buffer.concat([unsigned.subarray(0, 41), Buffer.of(2, 1, 0), unsigned.subarray(42)]) : unsigned).toString('hex');
  const { txid } = parseBitcoinTransaction(raw);
  const header = Buffer.concat([Buffer.alloc(36), Buffer.from(txid, 'hex').reverse(), Buffer.alloc(12)]).toString('hex');
  const blockHash = parseBitcoinHeader(header).hash;
  const rows = outputs.map(({ valueSats }, vout) => ({ txid, vout, value: Number(valueSats), status: { confirmed: true, block_height: height, block_hash: blockHash } }));
  const evidence: Record<string, unknown> = {
    [`/block-height/${height}`]: blockHash,
    [`/block/${blockHash}/header`]: header,
    [`/tx/${txid}/hex`]: raw,
    [`/tx/${txid}/merkle-proof`]: { block_height: height, pos: 0, merkle: [] },
    ...Object.fromEntries(rows.map(row => [`/tx/${txid}/outspend/${row.vout}`, { spent: false }])),
  };
  return { rows, evidence, txid, blockHash };
}

function fixture(funding: ReturnType<typeof fundingOutput>) {
  const initial: Record<string, unknown> = {
    '/blocks/tip/height': String(HEIGHT),
    [`/block-height/${HEIGHT}`]: TIP,
    [OUTPOINTS]: funding.rows,
    ...funding.evidence,
  };
  const primary = { ...initial };
  const secondary: Record<string, unknown> = { ...initial, '/blocks/tip/height': String(HEIGHT + 1) };
  const fetcher = vi.fn<typeof fetch>(async url => {
    const text = String(url);
    const value = text.startsWith(PRIMARY) ? primary[text.slice(PRIMARY.length)] : secondary[text.slice(SECONDARY.length)];
    if (value === undefined) return new Response(null, { status: 404 });
    return typeof value === 'string' ? new Response(value) : Response.json(value);
  });
  return { primary, secondary, fetcher, reader: createBitcoinReader([PRIMARY, SECONDARY], { proofOfWork: 'MOCKED', finalConfirmations: 6, fetcher }) };
}

const plain: ClassifyBitcoinUtxos = async ({ tip, utxos }) => ({ tip, results: utxos.map(({ txid, vout }) => ({ txid, vout, state: 'PLAIN_BTC' })) });

describe('Bitcoin spendable output reads', () => {
  it('uses the lowest corroborated tip and verifies raw funding and unspent state before supplying a native Bitcoin outpoint', async () => {
    const funding = fundingOutput(), { fetcher, reader } = fixture(funding);
    const classify = vi.fn(plain);
    const output = { txid: funding.txid, vout: 0, valueSats: '800', scriptPubKey: SCRIPT, confirmations: 6, coinbase: false };
    await expect(readSpendableBitcoinOutputs(reader, ADDRESS, classify)).resolves.toEqual([output]);
    expect(classify).toHaveBeenCalledWith({ tip: { height: HEIGHT, blockHash: TIP }, utxos: [output] });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(expect.arrayContaining([
      PRIMARY + OUTPOINTS, SECONDARY + OUTPOINTS, PRIMARY + `/tx/${funding.txid}/hex`, PRIMARY + `/block/${funding.blockHash}/header`,
      PRIMARY + `/tx/${funding.txid}/merkle-proof`, PRIMARY + `/tx/${funding.txid}/outspend/0`, SECONDARY + `/tx/${funding.txid}/outspend/0`,
    ]));
  });

  it('filters pending, asset-bearing, unresolved, omitted and already-spent outputs without trusting listing order', async () => {
    const funding = fundingOutput({ vouts: 6 }), { primary, secondary, reader } = fixture(funding);
    primary[OUTPOINTS] = [...funding.rows, { txid: '42'.repeat(32), vout: 0, value: 10000, status: { confirmed: false } }];
    secondary[OUTPOINTS] = [...funding.rows].reverse();
    secondary[`/tx/${funding.txid}/outspend/3`] = { spent: true };
    const classify: ClassifyBitcoinUtxos = async ({ tip, utxos }) => {
      expect(utxos).toHaveLength(6);
      return { tip, results: utxos.slice(0, -1).map(({ txid, vout }) => ({ txid, vout,
        state: vout === 1 ? 'ASSET_BEARING' : vout === 2 ? 'UNKNOWN' : 'PLAIN_BTC' })) };
    };
    const result = await readSpendableBitcoinOutputs(reader, ADDRESS, classify);
    expect(result.map(({ vout }) => vout)).toEqual([0, 4]);
  });

  it('refuses mismatched listings, an invalid Merkle proof and forged exact values before classification', async () => {
    const funding = fundingOutput(), cases = [
      { path: OUTPOINTS, value: [], expected: 'BITCOIN_WALLET_UTXO_INDEXERS_DISAGREE' },
      { path: `/tx/${funding.txid}/merkle-proof`, value: { block_height: HEIGHT - 5, pos: 0, merkle: ['ee'.repeat(32)] }, expected: 'BITCOIN_WALLET_UTXO_RESPONSE_INVALID' },
      { path: OUTPOINTS, value: [{ ...funding.rows[0], value: 900 }], expected: 'BITCOIN_WALLET_UTXO_RESPONSE_INVALID', both: true },
    ];
    for (const { path, value, expected, both } of cases) {
      const { primary, secondary, reader } = fixture(funding);
      primary[path] = value;
      if (both) secondary[path] = value;
      const classify = vi.fn(plain);
      await expect(readSpendableBitcoinOutputs(reader, ADDRESS, classify)).rejects.toThrow(expected);
      expect(classify).not.toHaveBeenCalled();
    }
  });

  it('requires 100 confirmations for coinbase outputs and rejects a synthetic header in mainnet mode', async () => {
    const immature = fixture(fundingOutput({ coinbase: true, height: HEIGHT - 98 }));
    const classify = vi.fn(plain);
    await expect(readSpendableBitcoinOutputs(immature.reader, ADDRESS, classify)).resolves.toEqual([]);
    expect(classify).not.toHaveBeenCalled();
    const mature = fixture(fundingOutput({ coinbase: true, height: HEIGHT - 99 }));
    await expect(readSpendableBitcoinOutputs(mature.reader, ADDRESS, classify)).resolves.toEqual([
      expect.objectContaining({ confirmations: 100, coinbase: true }),
    ]);
    await expect(readSpendableBitcoinOutputs({ ...mature.reader, proofOfWork: 'MAINNET' }, ADDRESS, classify))
      .rejects.toThrow('BITCOIN_WALLET_UTXO_RESPONSE_INVALID');
  });

  it('refuses stale classifier context, unknown outpoints, and a chain reorganization during review preparation', async () => {
    const funding = fundingOutput(), { primary, secondary, reader } = fixture(funding);
    await expect(readSpendableBitcoinOutputs(reader, ADDRESS, async input => ({
      ...await plain(input), tip: { ...input.tip, blockHash: 'ef'.repeat(32) },
    }))).rejects.toThrow('BITCOIN_WALLET_UTXO_CLASSIFICATION_INVALID');
    await expect(readSpendableBitcoinOutputs(reader, ADDRESS, async input => ({
      tip: input.tip, results: [{ txid: funding.txid, vout: 99, state: 'PLAIN_BTC' }],
    }))).rejects.toThrow('BITCOIN_WALLET_UTXO_CLASSIFICATION_INVALID');
    await expect(readSpendableBitcoinOutputs(reader, ADDRESS, async input => {
      primary[`/block-height/${HEIGHT}`] = secondary[`/block-height/${HEIGHT}`] = 'ef'.repeat(32);
      return plain(input);
    })).rejects.toThrow('BITCOIN_WALLET_UTXO_INDEXERS_DISAGREE');
  });
});

// BUILD-BITCOIN-WALLET-003: the MOCKED loopback harness serves both Esplora stand-ins from one host (`/bitcoin`, `/bitcoin-secondary` on
// 127.0.0.1:8552). They are two indexers, so the reader accepts them; public indexers stay named by host (distinct operators).
describe('indexer identity', () => {
  it('tells the loopback harness indexers apart by port and path, and names public indexers by host', async () => {
    const harness = createBitcoinReader(['http://127.0.0.1:8552/bitcoin', 'http://127.0.0.1:8552/bitcoin-secondary'], { finalConfirmations: 6, proofOfWork: 'MOCKED',
      fetcher: vi.fn(async () => new Response('', { status: 503 })) as unknown as typeof fetch });
    expect(harness.indexers.map(indexer => indexer.name)).toEqual(['127.0.0.1:8552/bitcoin', '127.0.0.1:8552/bitcoin-secondary']);
    await expect(readSpendableBitcoinOutputs(harness, ADDRESS, async ({ tip }) => ({ tip, results: [] }))).rejects.not.toThrow('BITCOIN_WALLET_UTXO_READER_INVALID');
    const reader = createBitcoinReader([PRIMARY, SECONDARY], { finalConfirmations: 6 });
    expect(reader.indexers.map(indexer => indexer.name)).toEqual(['primary.example', 'secondary.example']);
  });
});
