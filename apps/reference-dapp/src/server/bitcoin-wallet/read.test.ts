// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { parseBitcoinAddress } from '@defi-workflow-engine/workflow-contracts';
import { createEsploraIndexer } from '../universal-router/bitcoin-chain';
import { readBitcoinWallet } from './read';

const ADDRESS = '1BitcoinEaterAddressDontSendf59kuE';
const PATH = `/address/${ADDRESS}`;
const SCRIPT = parseBitcoinAddress(ADDRESS)!.scriptPubKey;
const HASH = 'af'.repeat(32);
const txidOf = (n: number) => n.toString(16).padStart(64, '0');
const output = (scriptpubkey: string, value: number) => ({ scriptpubkey, value });
const tx = (n: number, confirmed = true) => ({ txid: txidOf(n), vin: [{ is_coinbase: false, prevout: output('51', 1_500) }],
  vout: [output(SCRIPT, 1_000), output('51', 490)], status: confirmed ? { confirmed, block_height: 900_000, block_hash: HASH, block_time: 1_750_000_000 } : { confirmed } });
const stats = (confirmedFunded: number, confirmedSpent: number, pendingFunded: number, pendingSpent: number) => ({ address: ADDRESS,
  chain_stats: { funded_txo_sum: confirmedFunded, spent_txo_sum: confirmedSpent }, mempool_stats: { funded_txo_sum: pendingFunded, spent_txo_sum: pendingSpent } });
function indexer(name: string, answers: Record<string, unknown>) {
  return { name, get: vi.fn(async (path: string) => {
    const answer = answers[path];
    if (answer instanceof Error) throw answer;
    return answer === undefined ? null : JSON.stringify(answer);
  }) };
}

describe('read-only Bitcoin wallet balances and history', () => {
  it('keeps confirmed balance and signed pending change separate, and accounts for transaction change', async () => {
    const receive = tx(1);
    const change = { ...tx(2, false), vin: [{ is_coinbase: false, prevout: output(SCRIPT, 1_000) }], vout: [output('51', 700), output(SCRIPT, 290)] };
    const primary = indexer('primary', { [PATH]: stats(4_000, 3_000, 290, 1_000), [`${PATH}/txs`]: [change, receive] });
    const fallback = indexer('backup', {});
    const view = await readBitcoinWallet({ indexers: [primary, fallback] }, ADDRESS);
    expect(view).toEqual({ address: ADDRESS, confirmedSats: '1000', pendingDeltaSats: '-710', nextCursor: null, transactions: [
      { txid: txidOf(2), confirmed: false, blockHeight: null, blockTimeSeconds: null, receivedSats: '290', spentSats: '1000', netSats: '-710' },
      { txid: txidOf(1), confirmed: true, blockHeight: 900_000, blockTimeSeconds: 1_750_000_000, receivedSats: '1000', spentSats: '0', netSats: '1000' },
    ] });
    expect(fallback.get).not.toHaveBeenCalled();
  });

  it('paginates confirmed transactions using the last confirmed row and supports both indexer cursor formats', async () => {
    const older = txidOf(25);
    const initial = [tx(26, false), ...Array.from({ length: 25 }, (_, i) => tx(i + 1))];
    const esploraPage = `${PATH}/txs/chain/${older}`, queryPage = `${PATH}/txs?after_txid=${older}`;
    const data = { [PATH]: stats(60_000, 2_000, 1_000, 0), [`${PATH}/txs`]: initial };
    const primary = indexer('primary', { ...data, [esploraPage]: [tx(27)] });
    expect((await readBitcoinWallet({ indexers: [primary] }, ADDRESS)).nextCursor).toBe(older);
    expect((await readBitcoinWallet({ indexers: [primary] }, ADDRESS, older)).transactions.map(t => t.txid)).toEqual([txidOf(27)]);
    const other = indexer('mempool', { ...data, [queryPage]: [tx(27)] });
    expect((await readBitcoinWallet({ indexers: [other] }, ADDRESS, older)).transactions.map(t => t.txid)).toEqual([txidOf(27)]);
    expect(other.get.mock.calls).toEqual([[PATH], [esploraPage], [queryPage]]);
  });

  it('accepts a 50-confirmed first page but keeps subsequent confirmed pages bounded at 25', async () => {
    const first = Array.from({ length: 50 }, (_, i) => tx(i + 1));
    const cursor = txidOf(50), older = txidOf(75);
    const page = Array.from({ length: 25 }, (_, i) => tx(i + 51));
    const answers = { [PATH]: stats(100_000, 0, 0, 0), [`${PATH}/txs`]: first, [`${PATH}/txs/chain/${cursor}`]: page };
    const primary = indexer('mempool', answers);
    const reader = { indexers: [primary] };
    await expect(readBitcoinWallet(reader, ADDRESS)).resolves.toMatchObject({ nextCursor: cursor, transactions: expect.arrayContaining([expect.objectContaining({ txid: cursor })]) });
    await expect(readBitcoinWallet(reader, ADDRESS, cursor)).resolves.toMatchObject({ nextCursor: older });

    const oversized = indexer('mempool', { ...answers, [`${PATH}/txs/chain/${cursor}`]: [...page, tx(76)] });
    await expect(readBitcoinWallet({ indexers: [oversized] }, ADDRESS, cursor)).rejects.toThrow('BITCOIN_WALLET_READ_UNAVAILABLE');
  });

  it('fails over the entire snapshot on an outage or unrelated transaction and never substitutes zero for unavailable data', async () => {
    const fallback = indexer('backup', { [PATH]: stats(7_000, 0, 0, 0), [`${PATH}/txs`]: [tx(1)] });
    const wrongScript = { ...tx(1), vout: [output('51', 1_000)] };
    for (const history of [wrongScript, [wrongScript], new Error('RPC_UNAVAILABLE')]) {
      const primary = indexer('primary', { [PATH]: stats(9_000, 0, 0, 0), [`${PATH}/txs`]: history });
      const view = await readBitcoinWallet({ indexers: [primary, fallback] }, ADDRESS);
      expect(view.confirmedSats).toBe('7000');
      await expect(readBitcoinWallet({ indexers: [primary] }, ADDRESS)).rejects.toThrow('BITCOIN_WALLET_READ_UNAVAILABLE');
    }
    const empty = indexer('empty', { [PATH]: stats(0, 0, 0, 0), [`${PATH}/txs`]: [] });
    await expect(readBitcoinWallet({ indexers: [empty] }, ADDRESS)).resolves.toMatchObject({ confirmedSats: '0', pendingDeltaSats: '0', transactions: [] });
  });

  it('refuses invalid addresses and cursor injection before making a request', async () => {
    const primary = indexer('primary', {});
    await expect(readBitcoinWallet({ indexers: [primary] }, 'tb1qtestnet')).rejects.toThrow('BITCOIN_WALLET_ADDRESS_INVALID');
    await expect(readBitcoinWallet({ indexers: [primary] }, ADDRESS, `${txidOf(1)}&test=bad`)).rejects.toThrow('BITCOIN_WALLET_CURSOR_INVALID');
    expect(primary.get).not.toHaveBeenCalled();
  });

  it('keeps Base58 case and both bounded history routes through the Esplora transport', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json([]));
    const transport = createEsploraIndexer('https://indexer.example/api', fetcher);
    for (const path of [PATH, `${PATH}/txs/chain/${HASH}`, `${PATH}/txs?after_txid=${HASH}`]) await transport.get(path);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([`https://indexer.example/api${PATH}`, `https://indexer.example/api${PATH}/txs/chain/${HASH}`,
      `https://indexer.example/api${PATH}/txs?after_txid=${HASH}`]);
    for (const path of [`${PATH}/txs?after_txid=${HASH}&x=other`, `${PATH}/../config`, `https://another.example${PATH}`, `/other?after_txid=${HASH}`])
      await expect(transport.get(path)).rejects.toThrow('UNIVERSAL_BITCOIN_PATH_INVALID');
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
