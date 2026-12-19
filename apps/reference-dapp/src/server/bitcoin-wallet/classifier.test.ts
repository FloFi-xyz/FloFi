// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { parseBitcoinAddress } from '@defi-workflow-engine/workflow-contracts';
import { bitcoinClassifierFrom, createUniSatApi, createUniSatClassifier } from './classifier';

const ADDRESS = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const SCRIPT = parseBitcoinAddress(ADDRESS)!.scriptPubKey;
// A placeholder bearer value for the in-memory UniSat stand-in (never a credential).
const KEY = 'fixture'.repeat(4);
const TIP = { height: 900_000, blockHash: 'ab'.repeat(32) };
const utxo = (n: number, valueSats = '10000') => ({ txid: n.toString(16).padStart(2, '0').repeat(32), vout: n, valueSats, scriptPubKey: SCRIPT, confirmations: 10, coinbase: false });
const row = (u: ReturnType<typeof utxo>, extra: Record<string, unknown> = {}) => ({ txid: u.txid, vout: u.vout, satoshi: Number(u.valueSats), scriptPk: SCRIPT,
  height: TIP.height - 9, inscriptions: [], address: ADDRESS, ...extra });

function unisat(options: { info?: Record<string, unknown>; after?: Record<string, unknown>; utxos?: unknown[]; unlocked?: boolean[]; code?: number; status?: number } = {}) {
  const info = { chain: 'BITCOIN_MAINNET', blocks: TIP.height, headers: TIP.height, bestBlockHash: TIP.blockHash, ...options.info };
  let infoCalls = 0;
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const path = String(url).replace('https://open-api.unisat.io', '');
    expect((init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    if (options.status) return new Response('', { status: options.status });
    const envelope = (data: unknown) => Response.json({ code: options.code ?? 0, msg: 'ok', data });
    if (path === '/v1/indexer/blockchain/info') return envelope(infoCalls++ === 0 ? info : { ...info, ...options.after });
    if (path.startsWith(`/v1/indexer/address/${ADDRESS}/available-utxo-data`)) {
      const list = options.utxos ?? [];
      const cursor = Number(new URL(String(url)).searchParams.get('cursor'));
      return envelope({ cursor, total: list.length, totalConfirmed: list.length, totalUnconfirmed: 0, utxo: list.slice(cursor, cursor + 100) });
    }
    if (path === '/v1/indexer/check/utxo/unlock') {
      const body = JSON.parse(String(init?.body)) as unknown[];
      return envelope(options.unlocked ?? body.map(() => false));
    }
    return new Response('', { status: 404 });
  });
  return { fetcher, classify: createUniSatClassifier(createUniSatApi(KEY, { fetcher }), ADDRESS) };
}

describe('UniSat asset-bearing outpoint classifier', () => {
  it('classifies only listed, uninscribed, never-unlocked confirmed outpoints at the exact chain point as plain BTC', async () => {
    const [plain, inscribed, missing, unlocked, mismatched, pending] = [1, 2, 3, 4, 5, 6].map(n => utxo(n));
    const { classify, fetcher } = unisat({ utxos: [row(plain!), row(inscribed!, { inscriptions: [{ inscriptionId: 'x', inscriptionNumber: 1, isBRC20: false, moved: false, offset: 0 }] }),
      row(unlocked!), row(mismatched!, { satoshi: 9999 }), row(pending!, { height: 4194303 })], unlocked: [false, false, false, true, false, false] });
    const result = await classify({ tip: TIP, utxos: [plain!, inscribed!, missing!, unlocked!, mismatched!, pending!] });
    expect(result.tip).toEqual(TIP);
    expect(result.results.map(r => r.state)).toEqual(['PLAIN_BTC', 'ASSET_BEARING', 'UNKNOWN', 'ASSET_BEARING', 'UNKNOWN', 'UNKNOWN']);
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('withLowFee=false'))).toBe(true);
  });

  it('fails closed when UniSat is behind, ahead, mid-block, still indexing headers, or reports an error envelope', async () => {
    const one = [utxo(1)];
    for (const options of [{ info: { blocks: TIP.height - 1 } }, { info: { bestBlockHash: 'cd'.repeat(32) } }, { info: { headers: TIP.height + 1 } },
      { after: { blocks: TIP.height + 1, headers: TIP.height + 1, bestBlockHash: 'ef'.repeat(32) } }]) {
      await expect(unisat({ ...options, utxos: [row(one[0]!)] }).classify({ tip: TIP, utxos: one })).rejects.toThrow('BITCOIN_UTXO_CLASSIFIER_SYNCING');
    }
    await expect(unisat({ code: -1 }).classify({ tip: TIP, utxos: one })).rejects.toThrow('BITCOIN_UTXO_CLASSIFIER_REFUSED');
    await expect(unisat({ status: 401 }).classify({ tip: TIP, utxos: one })).rejects.toThrow('BITCOIN_UTXO_CLASSIFIER_NOT_AUTHORIZED');
    await expect(unisat({ status: 429 }).classify({ tip: TIP, utxos: one })).rejects.toThrow('BITCOIN_UTXO_CLASSIFIER_RATE_LIMITED');
    await expect(unisat({ utxos: [{ ...row(one[0]!), inscriptions: undefined }] }).classify({ tip: TIP, utxos: one }))
      .rejects.toThrow('BITCOIN_UTXO_CLASSIFIER_RESPONSE_INVALID');
    await expect(unisat({ unlocked: [] }).classify({ tip: TIP, utxos: one })).rejects.toThrow('BITCOIN_UTXO_CLASSIFIER_RESPONSE_INVALID');
    await expect(unisat({ utxos: Array.from({ length: 501 }, (_, i) => row(utxo(i % 200 + 1))) }).classify({ tip: TIP, utxos: one }))
      .rejects.toThrow('BITCOIN_WALLET_UTXO_SCAN_LIMIT');
  });

  it('refuses outpoints of another script, and is absent without an API key', async () => {
    const other = { ...utxo(1), scriptPubKey: '0014' + '00'.repeat(20) };
    await expect(unisat().classify({ tip: TIP, utxos: [other] })).rejects.toThrow('BITCOIN_UTXO_CLASSIFIER_SCRIPT_MISMATCH');
    expect(bitcoinClassifierFrom({})).toBeNull();
    expect(() => bitcoinClassifierFrom({ GRYLOO_BITCOIN_UNISAT_API_KEY: 'short' })).toThrow('BITCOIN_UTXO_CLASSIFIER_NOT_CONFIGURED');
    expect(() => createUniSatApi(KEY, { base: 'http://open-api.unisat.io' })).toThrow('BITCOIN_UTXO_CLASSIFIER_NOT_CONFIGURED');
    expect(typeof bitcoinClassifierFrom({ GRYLOO_BITCOIN_UNISAT_API_KEY: KEY })?.(ADDRESS)).toBe('function');
  });
});
