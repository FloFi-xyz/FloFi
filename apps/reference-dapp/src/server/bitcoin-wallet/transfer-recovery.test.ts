// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-005: the transfer coordinator with the other source scripts, a batch, the owner's fee, and a pending transfer helped by a
 * replacement or a child. MOCKED: generated keys, in-memory indexers, the file store; nothing here reaches a network.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RELAY_BITCOIN_DEPOSITORY, relayBitcoinOrderMemo } from '@defi-workflow-engine/workflow-contracts';
import { createFileExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { fixtureBitcoinSigner, fixtureBlock, fixtureConflict, fixtureEsplora, fixtureFunding, FIXTURE_TIP_HEIGHT } from '../../test-utils/bitcoin-chain-fixture';
import type { BitcoinOwnerKind } from './owner-script';
import type { BitcoinFeeChoice } from '../../domain/bitcoin-fee';
import { bitcoinTransferView } from '../../domain/bitcoin-transfer-status';
import { createEsploraBroadcaster } from './network';
import type { ClassifyBitcoinUtxos } from './spendable';
import { bitcoinTransferNeedsObservation, BITCOIN_REVIEW_TTL_MS, createBitcoinTransferService, type BitcoinTransferRecord } from './transfer-service';

const TO = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', TO_TAPROOT = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr', TO_LEGACY = '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2';
const ACCOUNT = 'acct_' + '1'.repeat(32), OTHER = 'acct_' + '2'.repeat(32), HANDOFF = 'apr_' + 'a'.repeat(26);
const plain: ClassifyBitcoinUtxos = async ({ tip, utxos }) => ({ tip, results: utxos.map(({ txid, vout }) => ({ txid, vout, state: 'PLAIN_BTC' as const })) });
const rate = (satPerVbyte: number): BitcoinFeeChoice => ({ kind: 'CUSTOM', satPerVbyte });
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function setup(values = ['100000'], kind: BitcoinOwnerKind = 'P2WPKH') {
  const signer = fixtureBitcoinSigner(kind), funding = fixtureFunding(signer.scriptPubKey, values), chain = fixtureEsplora(signer.owner, [funding]);
  const dir = mkdtempSync(join(tmpdir(), 'flofi-btc-')); dirs.push(dir);
  let clock = Date.parse('2026-12-25T12:00:00Z');
  const storage = createFileExecutionStorage(dir, 'BITCOIN_TRANSFER_BUSY');
  const make = () => createBitcoinTransferService({ storage, reader: chain.reader, provenance: 'MOCKED', classifier: () => plain, executionEnabled: true, now: () => clock,
    broadcaster: createEsploraBroadcaster(['https://primary.example/api', 'https://secondary.example/api'], chain.fetcher) });
  const service = make(), base = { owner: signer.owner, publicKey: signer.publicKey, wallet: 'XVERSE' };
  /** Review, reservation, signature and broadcast of a simulated run. */
  const send = async (run: BitcoinTransferRecord) => {
    await service.review(run.id, ACCOUNT, run.review.commitment);
    await service.begin(run.id, ACCOUNT, signer.owner);
    return service.submit(run.id, ACCOUNT, signer.signPlan(run.review.plan).psbt);
  };
  /** Both indexers hold the run's transaction unconfirmed, with none of its outputs spent; its inputs are spent by it. */
  const mempool = (run: BitcoinTransferRecord, spentOutputs: readonly number[] = []) => {
    const { txid, inputs, outputs } = run.review.plan;
    chain.set({ [`/tx/${txid}/status`]: { confirmed: false }, [`/tx/${txid}/hex`]: run.attempt!.rawHex!, [`/tx/${txid}/outspends`]: outputs.map((_, index) => ({ spent: spentOutputs.includes(index) })),
      ...Object.fromEntries(inputs.map(input => [`/tx/${input.txid}/outspend/${input.vout}`, { spent: true, txid, status: { confirmed: false } }])) });
  };
  const forget = (run: BitcoinTransferRecord) => { for (const part of ['status', 'hex', 'outspends']) { delete chain.primary[`/tx/${run.review.plan.txid}/${part}`]; delete chain.secondary[`/tx/${run.review.plan.txid}/${part}`]; } };
  const mine = (run: BitcoinTransferRecord, height = FIXTURE_TIP_HEIGHT) => {
    const block = fixtureBlock(run.attempt!.rawHex!, height), { txid, inputs } = run.review.plan;
    chain.set({ ...block.routes, ...Object.fromEntries(inputs.map(input => [`/tx/${input.txid}/outspend/${input.vout}`, { spent: true, txid, status: { confirmed: true, block_height: height, block_hash: block.blockHash } }])) });
  };
  const pending = async (sats = '30000', extra: Record<string, unknown> = {}) => {
    const run = await send(await service.simulate(ACCOUNT, { ...base, recipient: TO, amount: { kind: 'SATS', sats }, fee: rate(2), ...extra }));
    mempool(run);
    return run;
  };
  return { dir, signer, chain, service, make, base, send, mempool, forget, mine, pending, advance: (ms: number) => { clock += ms; } };
}

describe('sources, fees and batches', () => {
  it.each(['P2WPKH', 'P2SH_P2WPKH', 'P2TR'] as const)('sends from a %s address through the same Review, reservation and verification', async kind => {
    const { service, base, send, signer, chain } = setup(['60000', '50000'], kind);
    const run = await service.simulate(ACCOUNT, { ...base, recipient: TO, amount: { kind: 'SATS', sats: '80000' } });
    expect(run.review).toMatchObject({ wallet: 'XVERSE', owner: signer.owner, amountSats: '80000' });
    const sent = await send(run);
    expect(sent.attempt).toMatchObject({ state: 'PENDING', txid: run.review.plan.txid });
    expect(new Set(chain.posted)).toEqual(new Set([sent.attempt!.rawHex]));
    if (kind !== 'P2WPKH') await expect(service.simulate(ACCOUNT, { ...base, publicKey: fixtureBitcoinSigner(kind).publicKey, recipient: TO, amount: { kind: 'SATS', sats: '1000' } })).rejects.toThrow('BITCOIN_WALLET_ADDRESS_UNSUPPORTED');
  });
  it('prices the level the owner chose, says what it expects, and computes the maximum at that rate', async () => {
    const { service, base } = setup();
    const of = async (fee?: BitcoinFeeChoice) => (await service.simulate(ACCOUNT, { ...base, recipient: TO, amount: { kind: 'SATS', sats: '20000' }, ...fee ? { fee } : {} })).review;
    expect(await of()).toMatchObject({ feeRateSatPerVbyte: 7, fee: { choice: { kind: 'LEVEL', level: 'STANDARD' }, targetBlocks: 3 } });
    expect(await of({ kind: 'LEVEL', level: 'ECONOMY' })).toMatchObject({ feeRateSatPerVbyte: 4, fee: { targetBlocks: 24, rates: { ECONOMY: 4, STANDARD: 7, PRIORITY: 13 } } });
    expect(await of({ kind: 'LEVEL', level: 'PRIORITY' })).toMatchObject({ feeRateSatPerVbyte: 13, fee: { targetBlocks: 1 } });
    const slow = await of(rate(1.5));
    expect(slow).toMatchObject({ feeRateSatPerVbyte: 1.5, fee: { targetBlocks: null } }); expect(slow.feeSats).toBe(String(Math.ceil(slow.plan.virtualSizeUpperBound * 1.5)));
    for (const fee of [rate(0.9), rate(10_001), { kind: 'LEVEL', level: 'FREE' } as never]) await expect(of(fee)).rejects.toThrow('BITCOIN_TRANSFER_FEE_RATE_INVALID');
    const [low, high] = await Promise.all([rate(1), rate(50)].map(fee => service.spendable(base.owner, TO, { fee })));
    expect(BigInt(low!.maxSendableSats!) - BigInt(high!.maxSendableSats!)).toBe(BigInt(high!.maxFeeSats!) - BigInt(low!.maxFeeSats!));
    expect((await service.simulate(ACCOUNT, { ...base, recipient: TO, amount: { kind: 'PERCENT', percent: 100 }, fee: rate(50) })).review.amountSats).toBe(high!.maxSendableSats);
  });
  it('pays a batch in one reviewed transaction and keeps every payment in its evidence', async () => {
    const { service, base, send, chain, mine, signer } = setup();
    const payments = [{ recipient: TO, amountSats: '10000' }, { recipient: TO_TAPROOT, amountSats: '20000' }, { recipient: TO_LEGACY, amountSats: '5000' }], request = { ...base, recipient: TO, amount: { kind: 'SATS', sats: '35000' }, payments };
    const run = await service.simulate(ACCOUNT, request);
    expect(run.review).toMatchObject({ payments, amountSats: '35000', recipient: TO }); expect(BigInt(run.review.debitSats)).toBe(35000n + BigInt(run.review.feeSats));
    // A signature of the same list with one amount moved to another recipient is not this Review's.
    await service.review(run.id, ACCOUNT, run.review.commitment); await service.begin(run.id, ACCOUNT, signer.owner);
    const moved = run.review.plan.outputs.map((output, index) => index === 0 ? { ...output, valueSats: '9000' } : index === 1 ? { ...output, valueSats: '21000' } : output);
    expect(await service.submit(run.id, ACCOUNT, signer.signPlan({ ...run.review.plan, outputs: moved }).psbt)).toMatchObject({ attempt: { state: 'CANCELLED' }, error: 'BITCOIN_TRANSFER_TRANSACTION_CHANGED' });
    expect(chain.posted).toEqual([]);
    const sent = await send(await service.simulate(ACCOUNT, request));
    mine(sent, FIXTURE_TIP_HEIGHT - 5);
    expect(await service.observe(sent.id)).toMatchObject({ verdict: 'RECONCILED', evidence: { bundle: { payments, amountSats: '35000' } } });
  });
  it('refuses a list that repeats a recipient, pays the source, sums to another total, asks for a share or is too long', async () => {
    const { service, base } = setup(), one = { recipient: TO, amountSats: '10000' }, two = { recipient: TO_TAPROOT, amountSats: '20000' };
    const of = (payments: { recipient: string; amountSats: string }[], amount: unknown = { kind: 'SATS', sats: '30000' }) => service.simulate(ACCOUNT, { ...base, recipient: payments[0]!.recipient, amount, payments });
    await expect(of([one, { ...one, amountSats: '20000' }])).rejects.toThrow('BITCOIN_TRANSFER_RECIPIENT_REPEATED');
    await expect(of([one, { recipient: base.owner, amountSats: '20000' }])).rejects.toThrow('BITCOIN_TRANSFER_RECIPIENT_IS_SOURCE');
    await expect(of([one, two], { kind: 'SATS', sats: '30001' })).rejects.toThrow('BITCOIN_TRANSFER_PAYMENTS_INVALID');
    await expect(of([one, two], { kind: 'PERCENT', percent: 100 })).rejects.toThrow('BITCOIN_TRANSFER_PAYMENTS_INVALID');
    await expect(of([one])).rejects.toThrow('BITCOIN_TRANSFER_PAYMENTS_INVALID');
    await expect(of(Array.from({ length: 9 }, () => one))).rejects.toThrow('BITCOIN_TRANSFER_PAYMENTS_INVALID');
  });
});

describe('a higher fee for a pending transfer (RBF)', () => {
  it('replaces it with the same inputs and payment, and the recipient is paid once whichever version confirms', async () => {
    const s = setup(), first = await s.pending('30000', { handoffId: HANDOFF });
    const options = await s.service.feeOptions(first.id, ACCOUNT);
    expect(options).toMatchObject({ currentFeeRate: 2, rbf: { eligible: true, minimumFeeRate: 3 }, cpfp: { eligible: true, minimumFeeRate: 3 } });
    const bump = await s.service.bump(ACCOUNT, { id: first.id, kind: 'RBF', fee: rate(20), wallet: 'LEATHER' });
    expect(bump.review).toMatchObject({ recipient: TO, amountSats: '30000', handoffId: HANDOFF, wallet: 'LEATHER', recovery: { kind: 'RBF', of: first.id, txid: first.review.plan.txid, originalFeeSats: first.review.feeSats } });
    expect(bump.review.plan.inputs).toEqual(first.review.plan.inputs); expect(bump.review.plan.outputs[0]).toEqual(first.review.plan.outputs[0]);
    expect(BigInt(bump.review.recovery!.additionalFeeSats)).toBe(BigInt(bump.review.feeSats) - BigInt(first.review.feeSats));
    expect(BigInt(first.review.changeSats) - BigInt(bump.review.changeSats)).toBe(BigInt(bump.review.recovery!.additionalFeeSats));
    const replaced = await s.send(bump);
    expect(replaced.attempt).toMatchObject({ state: 'PENDING' }); expect(replaced.attempt!.txid).not.toBe(first.attempt!.txid);
    // The network drops the first and holds the second: the first says which version took its place, and never asks for another payment.
    s.forget(first); s.mempool(replaced);
    expect(await s.service.observe(first.id)).toMatchObject({ verdict: 'PENDING', error: 'BITCOIN_TRANSFER_OTHER_VERSION_PENDING', progress: { conflictingRunId: bump.id } });
    s.mine(replaced, FIXTURE_TIP_HEIGHT - 5);
    expect(await s.make().observe(bump.id)).toMatchObject({ verdict: 'RECONCILED', evidence: { bundle: { recovery: { kind: 'RBF', of: first.id } } } });
    expect(await s.make().observe(first.id)).toMatchObject({ verdict: 'NOT_EXECUTED', error: 'BITCOIN_TRANSFER_PAID_BY_OTHER_VERSION', progress: { conflictingRunId: bump.id } });
  });
  it('ends the replacement when the first version confirms, also after its broadcast response was lost', async () => {
    const s = setup(), first = await s.pending(), bump = await s.service.bump(ACCOUNT, { id: first.id, kind: 'RBF', fee: rate(9), wallet: 'UNISAT' });
    s.chain.replyToBroadcast(() => new Response('', { status: 502 }));
    expect(await s.send(bump)).toMatchObject({ attempt: { state: 'SUBMISSION_RESULT_UNKNOWN' } });
    // The network still holds the first version: the replacement may be sent again, byte for byte, and nothing else is signed.
    expect(await s.service.observe(bump.id)).toMatchObject({ verdict: 'PENDING', error: 'BITCOIN_TRANSFER_OTHER_VERSION_PENDING', progress: { conflictingRunId: first.id } });
    // Its owner is offered both ways out, and the version it replaces neither.
    expect(bitcoinTransferView(await s.service.load(bump.id), 6)).toMatchObject({ phase: 'OTHER_VERSION_PENDING', canRebroadcast: true, mayRaiseFee: true });
    expect(bitcoinTransferView({ ...await s.service.load(first.id), error: 'BITCOIN_TRANSFER_OTHER_VERSION_PENDING' }, 6)).toMatchObject({ canRebroadcast: false, mayRaiseFee: false });
    const before = s.chain.posted.length; await s.service.rebroadcast(bump.id, ACCOUNT); expect(new Set(s.chain.posted.slice(before)).size).toBe(1); expect(s.chain.posted.at(-1)).toBe(s.chain.posted[before - 1]);
    s.mine(first, FIXTURE_TIP_HEIGHT - 5);
    expect(await s.service.observe(first.id)).toMatchObject({ verdict: 'RECONCILED' });
    const ended = await s.service.observe(bump.id);
    expect(ended).toMatchObject({ verdict: 'NOT_EXECUTED', error: 'BITCOIN_TRANSFER_PAID_BY_OTHER_VERSION', progress: { conflictingRunId: first.id } }); expect(bitcoinTransferNeedsObservation(ended)).toBe(false);
  });
  it('gives one replacement at a time its place, frees it when nothing was signed, and lets a sent one be raised again', async () => {
    const s = setup(), first = await s.pending(), of = (id: string, satPerVbyte: number) => s.service.bump(ACCOUNT, { id, kind: 'RBF', fee: rate(satPerVbyte), wallet: 'UNISAT' });
    const [one, two] = [await of(first.id, 5), await of(first.id, 6)];
    for (const run of [one, two]) await s.service.review(run.id, ACCOUNT, run.review.commitment);
    await s.service.begin(one.id, ACCOUNT, s.signer.owner);
    await expect(s.service.begin(two.id, ACCOUNT, s.signer.owner)).rejects.toThrow('BITCOIN_FEE_BUMP_IN_PROGRESS');
    await expect(of(first.id, 7)).rejects.toThrow('BITCOIN_FEE_BUMP_IN_PROGRESS');
    await s.service.walletFailure(one.id, ACCOUNT, 'BITCOIN_WALLET_REJECTED');
    const third = await s.send(await of(first.id, 7));
    // Whatever the network holds now, the first version is not raised a second time beside its replacement; the replacement is.
    await expect(of(first.id, 30)).rejects.toThrow('BITCOIN_FEE_BUMP_IN_PROGRESS');
    const fourth = await of(third.id, 30); expect(fourth.review.recovery).toMatchObject({ of: third.id });
    s.forget(first); s.mempool(third); const sent = await s.send(fourth); s.forget(third); s.mempool(sent); s.mine(sent, FIXTURE_TIP_HEIGHT - 5);
    for (const run of [first, third]) expect(await s.service.observe(run.id)).toMatchObject({ verdict: 'NOT_EXECUTED', error: 'BITCOIN_TRANSFER_PAID_BY_OTHER_VERSION', progress: { conflictingRunId: sent.id } });
  });
  it('needs evidence: refuses a confirmed, spent-on, foreign or unreadable transfer, a fee that is not higher, and one without change', async () => {
    const s = setup(), first = await s.pending(), of = (satPerVbyte = 20) => s.service.bump(ACCOUNT, { id: first.id, kind: 'RBF', fee: rate(satPerVbyte), wallet: 'UNISAT' });
    await expect(of(2.5)).rejects.toThrow('BITCOIN_FEE_BUMP_RATE_TOO_LOW'); await expect(of(5_000)).rejects.toThrow('BITCOIN_FEE_BUMP_CHANGE_INSUFFICIENT');
    await expect(s.service.bump(OTHER, { id: first.id, kind: 'RBF', fee: rate(20), wallet: 'UNISAT' })).rejects.toThrow('BITCOIN_TRANSFER_NOT_FOUND');
    s.mempool(first, [0]); await expect(of()).rejects.toThrow('BITCOIN_FEE_BUMP_HAS_DESCENDANTS');
    s.mempool(first); delete s.chain.primary[`/tx/${first.review.plan.txid}/outspends`]; delete s.chain.secondary[`/tx/${first.review.plan.txid}/outspends`];
    await expect(of()).rejects.toThrow('UNIVERSAL_RPC_BITCOIN_UNAVAILABLE');
    s.mempool(first); s.mine(first); await expect(of()).rejects.toThrow('BITCOIN_FEE_BUMP_CONFIRMED');
    expect(await s.service.feeOptions(first.id, ACCOUNT)).toMatchObject({ rbf: { eligible: false, code: 'BITCOIN_FEE_BUMP_CONFIRMED' }, cpfp: { eligible: false, code: 'BITCOIN_FEE_BUMP_CONFIRMED' } });
    const spent = setup(), taken = await spent.pending(); spent.forget(taken); spent.chain.set(fixtureConflict(taken.review.plan.inputs[0]!, FIXTURE_TIP_HEIGHT - 1).routes);
    await expect(spent.service.bump(ACCOUNT, { id: taken.id, kind: 'RBF', fee: rate(20), wallet: 'UNISAT' })).rejects.toThrow('BITCOIN_FEE_BUMP_CONFLICTED');
    const all = setup(), max = await all.send(await all.service.simulate(ACCOUNT, { ...all.base, recipient: TO, amount: { kind: 'PERCENT', percent: 100 } })); all.mempool(max);
    for (const kind of ['RBF', 'CPFP'] as const) await expect(all.service.bump(ACCOUNT, { id: max.id, kind, fee: rate(50), wallet: 'UNISAT' })).rejects.toThrow('BITCOIN_FEE_BUMP_NO_CHANGE');
  });
  it('helps a transfer no indexer shows only by spending the same inputs, because it may still be out there', async () => {
    const s = setup(), first = await s.pending(); s.forget(first);
    s.chain.set(Object.fromEntries(first.review.plan.inputs.map(input => [`/tx/${input.txid}/outspend/${input.vout}`, { spent: false }])));
    await expect(s.service.bump(ACCOUNT, { id: first.id, kind: 'CPFP', fee: rate(20), wallet: 'UNISAT' })).rejects.toThrow('BITCOIN_FEE_BUMP_NOT_IN_MEMPOOL');
    const bump = await s.service.bump(ACCOUNT, { id: first.id, kind: 'RBF', fee: rate(20), wallet: 'UNISAT' });
    expect(bump.review.plan.inputs).toEqual(first.review.plan.inputs); expect((await s.send(bump)).attempt).toMatchObject({ state: 'PENDING' });
  });
  it('sends nothing when the first version confirms while the owner is signing, and nothing when the chain cannot be read', async () => {
    const s = setup(), first = await s.pending(), bump = await s.service.bump(ACCOUNT, { id: first.id, kind: 'RBF', fee: rate(20), wallet: 'UNISAT' });
    await s.service.review(bump.id, ACCOUNT, bump.review.commitment); await s.service.begin(bump.id, ACCOUNT, s.signer.owner);
    const posted = s.chain.posted.length, signed = s.signer.signPlan(bump.review.plan).psbt, tip = s.chain.primary['/blocks/tip/height'];
    s.chain.set({ '/blocks/tip/height': 'down' }); await expect(s.service.submit(bump.id, ACCOUNT, signed)).rejects.toThrow(/^UNIVERSAL_RPC_BITCOIN/); expect((await s.service.load(bump.id)).attempt).toMatchObject({ state: 'PREPARED' });
    s.chain.set({ '/blocks/tip/height': tip }); s.mine(first);
    expect(await s.service.submit(bump.id, ACCOUNT, signed)).toMatchObject({ attempt: { state: 'CANCELLED', rawHex: null }, error: 'BITCOIN_FEE_BUMP_CONFIRMED' }); expect(s.chain.posted).toHaveLength(posted);
  });
  it('recognises the payment when the owner’s wallet raised the fee by itself, says when it paid another amount, and calls it unpaid only when no recipient got any', async () => {
    for (const [paid, error] of [['30000', 'BITCOIN_TRANSFER_PAID_BY_OTHER_TRANSACTION'], ['29999', 'BITCOIN_TRANSFER_RECIPIENT_PAID_DIFFERENTLY'], [null, 'BITCOIN_TRANSFER_CONFLICTED_NOT_EXECUTED']] as const) {
      const s = setup(), first = await s.pending(), [payment, change] = first.review.plan.outputs, height = FIXTURE_TIP_HEIGHT - 6;
      const { raw } = s.signer.signPlan({ ...first.review.plan, outputs: [...paid ? [{ ...payment!, valueSats: paid }] : [], { ...change!, valueSats: String(BigInt(change!.valueSats) - 900n) }] }), block = fixtureBlock(raw, height);
      s.forget(first); s.chain.set({ ...block.routes, ...Object.fromEntries(first.review.plan.inputs.map(input => [`/tx/${input.txid}/outspend/${input.vout}`, { spent: true, txid: block.txid, status: { confirmed: true, block_height: height, block_hash: block.blockHash } }])) });
      const ended = await s.service.observe(first.id); expect(ended).toMatchObject({ verdict: 'NOT_EXECUTED', error });
      expect(bitcoinTransferView(ended, 6).phase).toBe(paid === '30000' ? 'PAID_BY_OTHER_VERSION' : paid ? 'PAID_DIFFERENTLY' : 'NOT_EXECUTED');
    }
  });
  it('knows the reviewed replacement when a wallet published it by itself, with and without its signature reaching FloFi', async () => {
    const publish = async () => {
      const s = setup(), first = await s.pending(), bump = await s.service.bump(ACCOUNT, { id: first.id, kind: 'RBF', fee: rate(20), wallet: 'UNISAT' }), signed = s.signer.signPlan(bump.review.plan);
      await s.service.review(bump.id, ACCOUNT, bump.review.commitment); await s.service.begin(bump.id, ACCOUNT, s.signer.owner);
      const out = { ...bump, attempt: { rawHex: signed.raw } } as BitcoinTransferRecord; s.forget(first); s.mempool(out);
      return { s, first, bump, signed, out };
    };
    const told = await publish();
    expect(await told.s.service.submit(told.bump.id, ACCOUNT, told.signed.psbt)).toMatchObject({ attempt: { state: 'PENDING', txid: told.bump.review.plan.txid } });
    const untold = await publish(); await untold.s.service.walletFailure(untold.bump.id, ACCOUNT, 'BITCOIN_WALLET_SIGNING_FAILED');
    untold.s.mine(untold.out, FIXTURE_TIP_HEIGHT - 5);
    expect(await untold.s.service.observe(untold.first.id)).toMatchObject({ verdict: 'NOT_EXECUTED', error: 'BITCOIN_TRANSFER_PAID_BY_OTHER_VERSION', progress: { conflictingRunId: untold.bump.id } });
  });
  it('compares a new fee with the version the network holds, and offers a raise only when the change can pay the lowest one', async () => {
    const s = setup(), first = await s.pending(), bump = await s.service.bump(ACCOUNT, { id: first.id, kind: 'RBF', fee: rate(20), wallet: 'UNISAT' }), signed = s.signer.signPlan(bump.review.plan);
    // The wallet published it and answered with an error: its place is free, and its fee is still the one to beat.
    await s.service.review(bump.id, ACCOUNT, bump.review.commitment); await s.service.begin(bump.id, ACCOUNT, s.signer.owner); await s.service.walletFailure(bump.id, ACCOUNT, 'BITCOIN_WALLET_SIGNING_FAILED');
    s.forget(first); s.mempool({ ...bump, attempt: { rawHex: signed.raw } } as BitcoinTransferRecord);
    expect(await s.service.feeOptions(first.id, ACCOUNT)).toMatchObject({ rbf: { eligible: true, minimumFeeRate: 21 } });
    await expect(s.service.bump(ACCOUNT, { id: first.id, kind: 'RBF', fee: rate(13), wallet: 'UNISAT' })).rejects.toThrow('BITCOIN_FEE_BUMP_RATE_TOO_LOW');
    expect((await s.service.bump(ACCOUNT, { id: first.id, kind: 'RBF', fee: rate(30), wallet: 'UNISAT' })).review.recovery).toMatchObject({ originalFeeSats: bump.review.feeSats });
    // Ten coins: raising them by one sat/vB costs more than the change they left.
    const small = setup(Array.from({ length: 10 }, () => '4000')), poor = await small.pending('38190'); expect(poor.review.changeSats).not.toBe('0');
    expect(await small.service.feeOptions(poor.id, ACCOUNT)).toMatchObject({ rbf: { eligible: false, code: 'BITCOIN_FEE_BUMP_CHANGE_INSUFFICIENT' } });
  });
  it('never touches a Relay deposit', async () => {
    const s = setup(), orderId = '0x' + 'ab'.repeat(32);
    const deposit = await s.send(await s.service.simulate(ACCOUNT, { ...s.base, recipient: RELAY_BITCOIN_DEPOSITORY, amount: { kind: 'SATS', sats: '30000' },
      bridge: { provider: 'relay', orderId, memo: relayBitcoinOrderMemo(orderId), routeCommitment: '0x' + 'cd'.repeat(32), quoteExpiresAt: '2026-12-25T12:05:00Z', bridgeRunId: 'btcx-' + 'e'.repeat(32) } }));
    s.mempool(deposit); expect(deposit.review.plan.replaceable).toBeUndefined();
    expect(await s.service.feeOptions(deposit.id, ACCOUNT)).toMatchObject({ rbf: { eligible: false, code: 'BITCOIN_FEE_BUMP_NOT_REPLACEABLE' }, cpfp: { eligible: false, code: 'BITCOIN_FEE_BUMP_BRIDGE_UNSUPPORTED' } });
    await expect(s.service.bump(ACCOUNT, { id: deposit.id, kind: 'CPFP', fee: rate(20), wallet: 'UNISAT' })).rejects.toThrow('BITCOIN_FEE_BUMP_BRIDGE_UNSUPPORTED');
  });
});

describe('one approval, one payment', () => {
  const asked = (s: ReturnType<typeof setup>, extra: Record<string, unknown> = {}) => s.service.simulate(ACCOUNT, { ...s.base, recipient: TO, amount: { kind: 'SATS', sats: '30000' }, fee: rate(2), handoffId: HANDOFF, ...extra });
  it('refuses a second transaction for it, from other coins or another tab, while the first may pay and after it did', async () => {
    const s = setup(['100000', '90000']), other = await asked(s), first = await s.send(await asked(s)); s.mempool(first);
    await expect(asked(s, { fee: rate(9) })).rejects.toThrow('BITCOIN_TRANSFER_APPROVAL_ALREADY_USED');
    // The one another tab had ready before: it is refused before any wallet is asked, and its coins are free again.
    await s.service.review(other.id, ACCOUNT, other.review.commitment); await expect(s.service.begin(other.id, ACCOUNT, s.signer.owner)).rejects.toThrow(/^BITCOIN_TRANSFER_(?:APPROVAL_ALREADY_USED|INPUTS_CHANGED_SIMULATE_AGAIN)$/);
    // Raising its fee is the same payment.
    const raised = await s.send(await s.service.bump(ACCOUNT, { id: first.id, kind: 'RBF', fee: rate(20), wallet: 'UNISAT' })); s.forget(first); s.mempool(raised); s.mine(raised, FIXTURE_TIP_HEIGHT - 5);
    expect(await s.service.observe(raised.id)).toMatchObject({ verdict: 'RECONCILED' }); expect(await s.service.observe(first.id)).toMatchObject({ verdict: 'NOT_EXECUTED' });
    await expect(asked(s)).rejects.toThrow('BITCOIN_TRANSFER_APPROVAL_ALREADY_USED');
    // Another approval, and a transfer with none, are other payments.
    expect((await asked(s, { handoffId: 'apr_' + 'b'.repeat(26) })).review.handoffId).toBe('apr_' + 'b'.repeat(26)); expect((await s.service.simulate(ACCOUNT, { ...s.base, recipient: TO, amount: { kind: 'SATS', sats: '1000' } })).review.handoffId).toBeUndefined();
  });
  it('knows an approval that was paid before approvals had a place', async () => {
    const s = setup(['100000', '90000']), first = await s.send(await asked(s)); s.mempool(first);
    // As an earlier release left it: the run and the account's list of runs, with no record of the approval's place.
    rmSync(join(s.dir, `${HANDOFF}.btc-approval`)); await expect(asked(s)).rejects.toThrow('BITCOIN_TRANSFER_APPROVAL_ALREADY_USED');
    expect((await asked(s, { handoffId: 'apr_' + 'b'.repeat(26) })).review.handoffId).toBe('apr_' + 'b'.repeat(26));
  });
  it('gives the place back when nothing was signed, and when the first provably paid nobody', async () => {
    const s = setup(['100000', '90000']), declined = await asked(s);
    await s.service.review(declined.id, ACCOUNT, declined.review.commitment); await s.service.begin(declined.id, ACCOUNT, s.signer.owner);
    await expect(asked(s)).rejects.toThrow('BITCOIN_TRANSFER_APPROVAL_ALREADY_USED'); await s.service.walletFailure(declined.id, ACCOUNT, 'BITCOIN_WALLET_REJECTED');
    const lost = await s.send(await asked(s)); s.mempool(lost); s.forget(lost); s.chain.set(fixtureConflict(lost.review.plan.inputs[0]!, FIXTURE_TIP_HEIGHT - 6).routes);
    expect(await s.service.observe(lost.id)).toMatchObject({ verdict: 'NOT_EXECUTED', error: 'BITCOIN_TRANSFER_CONFLICTED_NOT_EXECUTED' });
    expect((await s.send(await asked(s))).attempt).toMatchObject({ state: 'PENDING' });
  });
  it('ends a Review for good when something changed, authorized or not, and leaves one the wallet already has', async () => {
    const s = setup(['100000', '90000']), old = await asked(s), accepted = await asked(s);
    expect(await s.service.invalidate(old.id, ACCOUNT)).toMatchObject({ authorization: null, error: 'BITCOIN_TRANSFER_REVIEW_WITHDRAWN' });
    await s.service.review(accepted.id, ACCOUNT, accepted.review.commitment); await s.service.invalidate(accepted.id, ACCOUNT);
    for (const run of [old, accepted]) { await expect(s.service.review(run.id, ACCOUNT, run.review.commitment)).rejects.toThrow('BITCOIN_TRANSFER_AUTHORIZATION_REPLACED'); await expect(s.service.begin(run.id, ACCOUNT, s.signer.owner)).rejects.toThrow('BITCOIN_TRANSFER_REVIEW_REQUIRED'); }
    const handed = await asked(s); await s.service.review(handed.id, ACCOUNT, handed.review.commitment); await s.service.begin(handed.id, ACCOUNT, s.signer.owner);
    expect(await s.service.invalidate(handed.id, ACCOUNT)).toMatchObject({ attempt: { state: 'PREPARED' }, error: null });
  });
});

describe('a child that pays for its parent (CPFP)', () => {
  it('spends only the transfer’s own change back to the owner, at the rate the two reach together', async () => {
    const s = setup(['100000'], 'P2TR'), parent = await s.pending(), run = await s.service.bump(ACCOUNT, { id: parent.id, kind: 'CPFP', fee: rate(15), wallet: 'UNISAT' }), { review } = run;
    expect(review.plan.inputs).toEqual([{ txid: parent.review.plan.txid, vout: 1, valueSats: parent.review.changeSats, scriptPubKey: s.signer.scriptPubKey, confirmations: 0, coinbase: false }]);
    expect(review).toMatchObject({ recipient: s.signer.owner, debitSats: review.feeSats, recovery: { kind: 'CPFP', additionalFeeSats: review.feeSats } }); expect(review.plan.outputs).toHaveLength(1);
    const together = (Number(parent.review.feeSats) + Number(review.feeSats)) / (parent.review.plan.virtualSizeUpperBound + review.plan.virtualSizeUpperBound);
    expect(together).toBeGreaterThanOrEqual(15); expect(together).toBeLessThan(16);
    const child = await s.send(run); expect(child.attempt).toMatchObject({ state: 'PENDING' });
    // The change is the child's now: no second child and no replacement that would evict it.
    s.mempool(parent, [1]); s.mempool(child);
    expect(await s.service.feeOptions(parent.id, ACCOUNT)).toMatchObject({ rbf: { eligible: false, code: 'BITCOIN_FEE_BUMP_IN_PROGRESS' }, cpfp: { eligible: false, code: 'BITCOIN_FEE_BUMP_IN_PROGRESS' } });
    s.mine(parent, FIXTURE_TIP_HEIGHT - 6); s.mine(child, FIXTURE_TIP_HEIGHT - 5);
    for (const id of [parent.id, child.id]) expect((await s.service.observe(id)).verdict).toBe('RECONCILED');
  });
  it('gives its place to a replacement of the parent when no indexer took it, and never while one holds it', async () => {
    const s = setup(), parent = await s.pending(), replace = () => s.service.bump(ACCOUNT, { id: parent.id, kind: 'RBF', fee: rate(30), wallet: 'UNISAT' });
    const child = await s.send(await s.service.bump(ACCOUNT, { id: parent.id, kind: 'CPFP', fee: rate(15), wallet: 'UNISAT' }));
    s.mempool(child); await expect(replace()).rejects.toThrow('BITCOIN_FEE_BUMP_IN_PROGRESS');
    // Both were dropped: the parent's own inputs are unspent again.
    s.forget(child); s.forget(parent); s.chain.set(Object.fromEntries(parent.review.plan.inputs.map(input => [`/tx/${input.txid}/outspend/${input.vout}`, { spent: false }])));
    const replaced = await s.send(await replace()); expect(replaced.attempt).toMatchObject({ state: 'PENDING' });
    s.mempool(replaced); s.mine(replaced, FIXTURE_TIP_HEIGHT - 5);
    expect(await s.service.observe(parent.id)).toMatchObject({ verdict: 'NOT_EXECUTED', error: 'BITCOIN_TRANSFER_PAID_BY_OTHER_VERSION' });
    expect(await s.service.observe(child.id)).toMatchObject({ verdict: 'NOT_EXECUTED', error: 'BITCOIN_FEE_BUMP_PARENT_NOT_EXECUTED' });
  });
  it('refuses a child whose own rate a node would take for a mistake', async () => {
    const s = setup(['100000000'], 'P2WPKH'), parent = await s.pending();
    await expect(s.service.bump(ACCOUNT, { id: parent.id, kind: 'CPFP', fee: rate(9_000), wallet: 'UNISAT' })).rejects.toThrow('BITCOIN_FEE_BUMP_RATE_TOO_HIGH');
  });
  it('refuses a parent whose bytes are not the ones the owner signed, or whose change is already spent', async () => {
    const s = setup(), parent = await s.pending(), of = () => s.service.bump(ACCOUNT, { id: parent.id, kind: 'CPFP', fee: rate(15), wallet: 'UNISAT' }), { txid } = parent.review.plan;
    s.mempool(parent, [1]); await expect(of()).rejects.toThrow('BITCOIN_FEE_BUMP_HAS_DESCENDANTS');
    s.mempool(parent); s.chain.set({ [`/tx/${txid}/hex`]: undefined }); await expect(of()).rejects.toThrow('BITCOIN_FEE_BUMP_NOT_IN_MEMPOOL');
  });
  it('ends with its parent: a child of a transfer that provably never landed never landed either', async () => {
    const s = setup(), parent = await s.pending(), child = await s.send(await s.service.bump(ACCOUNT, { id: parent.id, kind: 'CPFP', fee: rate(15), wallet: 'UNISAT' }));
    s.forget(parent); s.chain.set(fixtureConflict(parent.review.plan.inputs[0]!, FIXTURE_TIP_HEIGHT - 6).routes);
    // While the parent is unresolved nothing is concluded about the child.
    expect((await s.service.observe(child.id)).verdict).toBe('PENDING');
    expect(await s.service.observe(parent.id)).toMatchObject({ verdict: 'NOT_EXECUTED', error: 'BITCOIN_TRANSFER_CONFLICTED_NOT_EXECUTED' });
    expect(await s.service.observe(child.id)).toMatchObject({ verdict: 'NOT_EXECUTED', error: 'BITCOIN_FEE_BUMP_PARENT_NOT_EXECUTED' });
  });
  it('an expired, unsigned child gives the change back', async () => {
    const s = setup(), parent = await s.pending(), first = await s.service.bump(ACCOUNT, { id: parent.id, kind: 'CPFP', fee: rate(15), wallet: 'UNISAT' });
    await s.service.review(first.id, ACCOUNT, first.review.commitment); await s.service.begin(first.id, ACCOUNT, s.signer.owner); s.advance(BITCOIN_REVIEW_TTL_MS + 1);
    expect((await s.send(await s.service.bump(ACCOUNT, { id: parent.id, kind: 'CPFP', fee: rate(18), wallet: 'UNISAT' }))).attempt).toMatchObject({ state: 'PENDING' });
  });
});
