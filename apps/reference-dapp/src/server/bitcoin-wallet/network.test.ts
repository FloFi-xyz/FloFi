// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { fixtureBitcoinSigner, fixtureBlock, fixtureConflict, fixtureEsplora, fixtureFunding, FIXTURE_TIP_HEIGHT } from '../../test-utils/bitcoin-chain-fixture';
import { bitcoinFeeRates, createEsploraBroadcaster, observeBitcoinTransfer } from './network';
import { planBitcoinTransfer } from './transfer-plan';

const RECIPIENT = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const URLS = ['https://primary.example/api', 'https://secondary.example/api'];

function signedTransfer() {
  const signer = fixtureBitcoinSigner(), funding = fixtureFunding(signer.scriptPubKey, ['50000']);
  const chain = fixtureEsplora(signer.owner, [funding]);
  const utxos = funding.rows.map(r => ({ txid: r.txid, vout: r.vout, valueSats: String(r.value), scriptPubKey: signer.scriptPubKey, confirmations: 10, coinbase: false }));
  const plan = planBitcoinTransfer({ owner: signer.owner, recipient: RECIPIENT, amountSats: '20000', feeRateSatPerVbyte: 2, maximumFeeSats: '50000', utxos });
  return { chain, plan, raw: signer.signPlan(plan).raw };
}

describe('Bitcoin network operations of a native transfer', () => {
  it('takes the most conservative live fee rate across indexers, rounded up, and refuses absent or absurd estimates', async () => {
    const { chain } = signedTransfer();
    // Primary {1: 12.4, 3: 5.2, 6: 3.1}, secondary {2: 6.6, 6: 2}: the fastest level takes the secondary's fastest estimate where it has none for one block.
    expect(await bitcoinFeeRates(chain.reader)).toEqual({ ECONOMY: 4, STANDARD: 7, PRIORITY: 13 });
    chain.secondary['/fee-estimates'] = { 6: 2 };
    await expect(bitcoinFeeRates(chain.reader)).rejects.toThrow('BITCOIN_FEE_ESTIMATE_UNAVAILABLE');
    chain.set({ '/fee-estimates': { 1: 50_000 } });
    await expect(bitcoinFeeRates(chain.reader)).rejects.toThrow('BITCOIN_FEE_ESTIMATE_UNAVAILABLE');
    // An estimate that asks more to wait longer never makes the slower level the dearer one, and no level goes under the relay floor.
    chain.set({ '/fee-estimates': { 1: 0.4, 3: 0.3, 24: 6 } });
    expect(await bitcoinFeeRates(chain.reader)).toEqual({ ECONOMY: 6, STANDARD: 6, PRIORITY: 6 });
  });

  it('broadcasts the exact bytes to every indexer and classifies answers without ever inventing success', async () => {
    const { chain, plan, raw } = signedTransfer();
    const broadcast = createEsploraBroadcaster(URLS, chain.fetcher);
    expect(await broadcast(raw, plan.txid)).toEqual({ kind: 'ACCEPTED', indexers: ['primary.example', 'secondary.example'] });
    expect(chain.posted).toEqual([raw, raw]);
    chain.replyToBroadcast(() => new Response('sendrawtransaction RPC error: {"code":-26,"message":"txn-already-known"}', { status: 400 }));
    expect((await broadcast(raw, plan.txid)).kind).toBe('ACCEPTED');
    chain.replyToBroadcast(() => new Response('sendrawtransaction RPC error: {"code":-25,"message":"bad-txns-inputs-missingorspent"}', { status: 400 }));
    expect(await broadcast(raw, plan.txid)).toEqual({ kind: 'REJECTED', code: 'BITCOIN_BROADCAST_INPUTS_CONFLICT' });
    chain.replyToBroadcast(() => new Response('min relay fee not met', { status: 400 }));
    expect(await broadcast(raw, plan.txid)).toEqual({ kind: 'REJECTED', code: 'BITCOIN_BROADCAST_FEE_TOO_LOW' });
    chain.replyToBroadcast(() => new Response('ff'.repeat(32)));
    expect(await broadcast(raw, plan.txid)).toEqual({ kind: 'UNKNOWN', code: 'BITCOIN_BROADCAST_RESULT_MISMATCH' });
    chain.replyToBroadcast(() => new Response('', { status: 502 }));
    expect(await broadcast(raw, plan.txid)).toEqual({ kind: 'UNKNOWN', code: 'BITCOIN_BROADCAST_UNAVAILABLE' });
    await expect(broadcast('zz', plan.txid)).rejects.toThrow('BITCOIN_BROADCAST_INVALID');
    expect(() => createEsploraBroadcaster(['http://example.com/api'])).toThrow('UNIVERSAL_BITCOIN_INDEXER_INVALID');
  });

  it('observes mempool acceptance, verified block inclusion with depth, and refuses a block the indexers disagree on', async () => {
    const { chain, plan, raw } = signedTransfer();
    expect(await observeBitcoinTransfer(chain.reader, plan.txid, plan.inputs)).toEqual({ status: 'NOT_FOUND', tipHeight: FIXTURE_TIP_HEIGHT });
    // Esplora says `confirmed: false` of a transaction it never saw too: it is in a mempool once an indexer serves its bytes.
    chain.secondary[`/tx/${plan.txid}/status`] = { confirmed: false };
    expect((await observeBitcoinTransfer(chain.reader, plan.txid, plan.inputs)).status).toBe('NOT_FOUND');
    chain.secondary[`/tx/${plan.txid}/hex`] = raw;
    expect((await observeBitcoinTransfer(chain.reader, plan.txid, plan.inputs)).status).toBe('MEMPOOL');
    const block = fixtureBlock(raw, FIXTURE_TIP_HEIGHT - 2);
    chain.set(block.routes);
    expect(await observeBitcoinTransfer(chain.reader, plan.txid, plan.inputs)).toMatchObject({ status: 'CONFIRMED', confirmations: 3, final: false,
      blockHash: block.blockHash });
    chain.tip(FIXTURE_TIP_HEIGHT + 3, 'cd'.repeat(32));
    expect(await observeBitcoinTransfer(chain.reader, plan.txid, plan.inputs)).toMatchObject({ confirmations: 6, final: true });
    chain.secondary[`/block-height/${FIXTURE_TIP_HEIGHT - 2}`] = 'ee'.repeat(32);
    await expect(observeBitcoinTransfer(chain.reader, plan.txid, plan.inputs)).rejects.toThrow('BITCOIN_TRANSFER_BLOCK_NOT_CANONICAL');
    chain.secondary[`/block-height/${FIXTURE_TIP_HEIGHT - 2}`] = block.blockHash;
    chain.primary[`/tx/${plan.txid}/merkle-proof`] = { block_height: FIXTURE_TIP_HEIGHT - 2, pos: 0, merkle: ['ee'.repeat(32)] };
    await expect(observeBitcoinTransfer(chain.reader, plan.txid, plan.inputs)).rejects.toThrow('UNIVERSAL_RPC_BITCOIN_INVALID');
  });

  it('reports a conflicting spend of an input, final only at depth in an agreed, verified block', async () => {
    const { chain, plan } = signedTransfer();
    const input = plan.inputs[0]!, other = '55'.repeat(32);
    chain.set({ [`/tx/${input.txid}/outspend/${input.vout}`]: { spent: true, txid: other, status: { confirmed: false } } });
    expect(await observeBitcoinTransfer(chain.reader, plan.txid, plan.inputs)).toMatchObject({ status: 'CONFLICTED', conflictingTxid: other, confirmations: 0, final: false });
    const conflict = fixtureConflict(input, FIXTURE_TIP_HEIGHT - 5);
    chain.set(conflict.routes);
    expect(await observeBitcoinTransfer(chain.reader, plan.txid, plan.inputs)).toMatchObject({ status: 'CONFLICTED', conflictingTxid: conflict.txid, confirmations: 6, final: true });
    // One indexer alone (the other still sees the input unspent) never makes a conflict final.
    chain.secondary[`/tx/${input.txid}/outspend/${input.vout}`] = { spent: false };
    expect(await observeBitcoinTransfer(chain.reader, plan.txid, plan.inputs)).toMatchObject({ status: 'CONFLICTED', final: false, confirmations: 0 });
    // A claimed spender whose bytes do not spend this input, or without a verified inclusion, is refused (observation retries).
    chain.set({ [`/tx/${input.txid}/outspend/${input.vout}`]: { spent: true, txid: other, status: { confirmed: true, block_height: FIXTURE_TIP_HEIGHT - 5, block_hash: conflict.blockHash } } });
    await expect(observeBitcoinTransfer(chain.reader, plan.txid, plan.inputs)).rejects.toThrow('UNIVERSAL_RPC_BITCOIN_INVALID');
    chain.set({ [`/tx/${input.txid}/outspend/${input.vout}`]: { spent: true, txid: plan.txid } });
    expect((await observeBitcoinTransfer(chain.reader, plan.txid, plan.inputs)).status).toBe('MEMPOOL');
  });
});
