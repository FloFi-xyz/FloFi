// SPDX-License-Identifier: AGPL-3.0-only
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseBitcoinTransaction, psbtUnsignedTransactionHex, relayBitcoinDepositRefusal } from '@defi-workflow-engine/reference-compiler';
import { parseBitcoinAddress, RELAY_BITCOIN_DEPOSITORY, relayBitcoinOrderMemo } from '@defi-workflow-engine/workflow-contracts';
import { createFileExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { fixtureBitcoinSigner, fixtureBlock, fixtureConflict, fixtureEsplora, fixtureFunding, FIXTURE_TIP_HEIGHT } from '../../test-utils/bitcoin-chain-fixture';
import { createEsploraBroadcaster } from './network';
import type { ClassifyBitcoinUtxos } from './spendable';
import { bitcoinTransferNeedsObservation, BITCOIN_REVIEW_TTL_MS, createBitcoinTransferService, type BitcoinTransferRecord } from './transfer-service';

const RECIPIENT = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const ACCOUNT = 'acct_' + '1'.repeat(32), OTHER = 'acct_' + '2'.repeat(32);
const plain: ClassifyBitcoinUtxos = async ({ tip, utxos }) => ({ tip, results: utxos.map(({ txid, vout }) => ({ txid, vout, state: 'PLAIN_BTC' as const })) });
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function setup(values = ['60000', '30000', '10000'], options: { classifier?: ClassifyBitcoinUtxos | null; executionEnabled?: boolean } = {}) {
  const signer = fixtureBitcoinSigner();
  const funding = fixtureFunding(signer.scriptPubKey, values);
  const chain = fixtureEsplora(signer.owner, [funding]);
  const dir = mkdtempSync(join(tmpdir(), 'flofi-btc-')); dirs.push(dir);
  let clock = Date.parse('2026-12-16T12:00:00Z');
  const storage = createFileExecutionStorage(dir, 'BITCOIN_TRANSFER_BUSY');
  const make = () => createBitcoinTransferService({ storage, reader: chain.reader, provenance: 'MOCKED',
    broadcaster: createEsploraBroadcaster(['https://primary.example/api', 'https://secondary.example/api'], chain.fetcher),
    classifier: options.classifier === null ? null : () => options.classifier ?? plain, executionEnabled: options.executionEnabled ?? true, now: () => clock });
  return { signer, funding, chain, make, service: make(), advance: (ms: number) => { clock += ms; } };
}
const request = (owner: string, amount: unknown, recipient = RECIPIENT) => ({ owner, recipient, amount, wallet: 'UNISAT' });

describe('native Bitcoin transfer coordinator', () => {
  it('prepares a reviewed transfer from verified plain-BTC outpoints with exact satoshi accounting and a live fee rate', async () => {
    const { signer, service } = setup();
    const spendable = await service.spendable(signer.owner);
    expect(spendable).toMatchObject({ spendableSats: '100000', reservedSats: '0', outputs: 3, feeRateSatPerVbyte: 7, finalConfirmations: 6 });
    const record = await service.simulate(ACCOUNT, request(signer.owner, { kind: 'SATS', sats: '25000' }));
    const { review } = record;
    expect(review).toMatchObject({ owner: signer.owner, recipient: RECIPIENT, recipientType: 'P2WPKH', amountSats: '25000', feeRateSatPerVbyte: 7,
      spendableSats: '100000', platformFee: { status: 'NOT_COLLECTED', code: 'PLATFORM_FEE_NETWORK_NOT_COLLECTABLE' } });
    expect(BigInt(review.debitSats)).toBe(BigInt(review.amountSats) + BigInt(review.feeSats));
    expect(BigInt(review.remainingSpendableSats)).toBe(100000n - BigInt(review.debitSats));
    const inputs = review.plan.inputs.reduce((sum, utxo) => sum + BigInt(utxo.valueSats), 0n);
    expect(inputs).toBe(BigInt(review.amountSats) + BigInt(review.feeSats) + BigInt(review.changeSats));
    expect(BigInt(review.feeSats)).toBe(BigInt(review.plan.virtualSizeUpperBound) * 7n);
    expect(record).toMatchObject({ account: ACCOUNT, authorization: null, attempt: null, verdict: 'PENDING' });
  });

  it('resolves half and maximum requests against the spendable balance, net of the network fee', async () => {
    const { signer, service } = setup();
    const half = await service.simulate(ACCOUNT, request(signer.owner, { kind: 'PERCENT', percent: 50 }));
    expect(half.review.amountSats).toBe('50000');
    const max = await service.simulate(ACCOUNT, request(signer.owner, { kind: 'PERCENT', percent: 100 }));
    expect(max.review).toMatchObject({ changeSats: '0', remainingSpendableSats: '0' });
    expect(BigInt(max.review.amountSats) + BigInt(max.review.feeSats)).toBe(100000n);
    expect((await service.spendable(signer.owner)).maxSendableSats).toBe(max.review.amountSats);
    await expect(service.simulate(ACCOUNT, request(signer.owner, { kind: 'SATS', sats: '100000' }))).rejects.toThrow('BITCOIN_TRANSFER_INSUFFICIENT_SPENDABLE');
    await expect(service.simulate(ACCOUNT, request(signer.owner, { kind: 'SATS', sats: '100' }))).rejects.toThrow('BITCOIN_TRANSFER_OUTPUT_DUST');
    await expect(service.simulate(ACCOUNT, request(signer.owner, { kind: 'PERCENT', percent: 0 }))).rejects.toThrow('BITCOIN_TRANSFER_AMOUNT_INVALID');
  });

  it('never treats asset-bearing or unclassified outputs as spendable and refuses without a classifier', async () => {
    const classified: ClassifyBitcoinUtxos = async ({ tip, utxos }) => ({ tip, results: utxos.map(({ txid, vout }) => ({ txid, vout,
      state: vout === 0 ? 'ASSET_BEARING' as const : vout === 1 ? 'UNKNOWN' as const : 'PLAIN_BTC' as const })) });
    const { signer, service } = setup(undefined, { classifier: classified });
    expect(await service.spendable(signer.owner)).toMatchObject({ spendableSats: '10000', outputs: 1 });
    await expect(service.simulate(ACCOUNT, request(signer.owner, { kind: 'SATS', sats: '20000' }))).rejects.toThrow('BITCOIN_TRANSFER_INSUFFICIENT_SPENDABLE');
    const none = setup(undefined, { classifier: null });
    await expect(none.service.spendable(none.signer.owner)).rejects.toThrow('BITCOIN_UTXO_CLASSIFIER_NOT_CONFIGURED');
    await expect(none.service.simulate(ACCOUNT, request(none.signer.owner, { kind: 'SATS', sats: '20000' }))).rejects.toThrow('BITCOIN_UTXO_CLASSIFIER_NOT_CONFIGURED');
  });

  it('refuses unsupported wallets, source types and self-sends before anything is prepared', async () => {
    const { signer, service } = setup();
    await expect(service.simulate(ACCOUNT, { ...request(signer.owner, { kind: 'SATS', sats: '1000' }), wallet: 'FLOFI_EMBEDDED' }))
      .rejects.toThrow('BITCOIN_WALLET_SIGNING_UNAVAILABLE');
    await expect(service.simulate(ACCOUNT, request('bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297', { kind: 'SATS', sats: '1000' })))
      .rejects.toThrow('BITCOIN_WALLET_ADDRESS_UNSUPPORTED');
    await expect(service.simulate(ACCOUNT, request(signer.owner, { kind: 'SATS', sats: '1000' }, signer.owner))).rejects.toThrow('BITCOIN_TRANSFER_RECIPIENT_IS_SOURCE');
    await expect(service.simulate(ACCOUNT, request(signer.owner, { kind: 'SATS', sats: '1000' }, 'tb1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu')))
      .rejects.toThrow('BITCOIN_ADDRESS_INVALID');
    await expect(service.simulate('not-an-account', request(signer.owner, { kind: 'SATS', sats: '1000' }))).rejects.toThrow('ACCOUNT_SESSION_REQUIRED');
  });

  it('runs review, reservation, signing, one broadcast, confirmation progress and final reconciliation, resuming after a restart', async () => {
    const { signer, service, chain, make } = setup();
    const simulated = await service.simulate(ACCOUNT, request(signer.owner, { kind: 'SATS', sats: '25000' }));
    await expect(service.begin(simulated.id, ACCOUNT, signer.owner)).rejects.toThrow('BITCOIN_TRANSFER_REVIEW_REQUIRED');
    await expect(service.review(simulated.id, ACCOUNT, '0'.repeat(64))).rejects.toThrow('BITCOIN_TRANSFER_AUTHORIZATION_REPLACED');
    await service.review(simulated.id, ACCOUNT, simulated.review.commitment);
    const begun = await service.begin(simulated.id, ACCOUNT, signer.owner);
    expect(begun.psbtHex).toBe(Buffer.from(simulated.review.plan.psbt, 'base64').toString('hex'));
    expect(begun.toSignInputs).toEqual(simulated.review.plan.inputs.map((_, index) => ({ index, address: signer.owner })));
    expect(begun.record.attempt).toMatchObject({ state: 'PREPARED', rawHex: null });
    await expect(service.begin(simulated.id, ACCOUNT, signer.owner)).rejects.toThrow('BITCOIN_TRANSFER_EXISTING_ATTEMPT_OBSERVE_ONLY');

    const { finalizedPsbt, raw } = signer.signPlan(simulated.review.plan);
    const submitted = await service.submit(simulated.id, ACCOUNT, finalizedPsbt);
    expect(submitted.attempt).toMatchObject({ state: 'PENDING', txid: simulated.review.plan.txid, rawHex: raw, broadcasts: 1 });
    expect(chain.posted).toEqual([raw, raw]);
    expect(bitcoinTransferNeedsObservation(submitted)).toBe(true);
    await expect(service.submit(simulated.id, ACCOUNT, finalizedPsbt)).rejects.toThrow('BITCOIN_TRANSFER_WALLET_HANDOFF_NOT_AUTHORIZED');
    expect(chain.posted).toHaveLength(2);

    chain.set({ [`/tx/${simulated.review.plan.txid}/status`]: { confirmed: false } });
    expect((await service.observe(simulated.id)).progress).toMatchObject({ status: 'MEMPOOL', confirmations: 0 });
    const block = fixtureBlock(raw, FIXTURE_TIP_HEIGHT + 1);
    chain.set(block.routes); chain.tip(FIXTURE_TIP_HEIGHT + 2, 'cd'.repeat(32));
    const progressing = await service.observe(simulated.id);
    expect(progressing).toMatchObject({ verdict: 'PENDING', progress: { status: 'CONFIRMED', confirmations: 2, blockHeight: FIXTURE_TIP_HEIGHT + 1 } });
    // A new process (API replica or worker restart) resumes from durable state alone.
    chain.tip(FIXTURE_TIP_HEIGHT + 6, 'ce'.repeat(32));
    const final = await make().observe(simulated.id);
    expect(final).toMatchObject({ verdict: 'RECONCILED', attempt: { state: 'CONFIRMED', reconciled: true }, progress: { confirmations: 6 },
      evidence: { bundle: { outcome: 'RECONCILED', txid: simulated.review.plan.txid, amountSats: '25000', confirmations: 6 } } });
    expect(bitcoinTransferNeedsObservation(final)).toBe(false);
    expect(chain.posted).toHaveLength(2);
    expect((await service.list(ACCOUNT)).map(record => record.id)).toEqual([simulated.id]);
  });

  it('reserves outpoints atomically across concurrent runs and releases them only when nothing was signed', async () => {
    const { signer, service, advance } = setup(['50000']);
    const first = await service.simulate(ACCOUNT, request(signer.owner, { kind: 'SATS', sats: '20000' }));
    const second = await service.simulate(ACCOUNT, request(signer.owner, { kind: 'SATS', sats: '10000' }));
    await service.review(first.id, ACCOUNT, first.review.commitment);
    await service.review(second.id, ACCOUNT, second.review.commitment);
    await service.begin(first.id, ACCOUNT, signer.owner);
    // The other tab's run finds the single outpoint reserved: it is cancelled without any wallet request.
    await expect(service.begin(second.id, ACCOUNT, signer.owner)).rejects.toThrow('BITCOIN_TRANSFER_INPUTS_CHANGED_SIMULATE_AGAIN');
    expect(await service.spendable(signer.owner)).toMatchObject({ spendableSats: '0', reservedSats: '50000' });
    await expect(service.simulate(ACCOUNT, request(signer.owner, { kind: 'SATS', sats: '1000' }))).rejects.toThrow('BITCOIN_TRANSFER_NO_SPENDABLE_BITCOIN');

    // The wallet refused: no transaction exists, so the reservation ends.
    await service.walletFailure(first.id, ACCOUNT, 'BITCOIN_WALLET_REJECTED');
    expect(await service.spendable(signer.owner)).toMatchObject({ spendableSats: '50000', reservedSats: '0' });

    // An expired, never-signed handoff is cancelled under its own lease when a newer run takes the outpoint; its late signature is refused.
    const third = await service.simulate(ACCOUNT, request(signer.owner, { kind: 'SATS', sats: '20000' }));
    await service.review(third.id, ACCOUNT, third.review.commitment);
    await service.begin(third.id, ACCOUNT, signer.owner);
    advance(BITCOIN_REVIEW_TTL_MS + 1);
    const fourth = await service.simulate(ACCOUNT, request(signer.owner, { kind: 'SATS', sats: '15000' }));
    await service.review(fourth.id, ACCOUNT, fourth.review.commitment);
    await service.begin(fourth.id, ACCOUNT, signer.owner);
    expect((await service.load(third.id))).toMatchObject({ attempt: { state: 'CANCELLED' }, error: 'BITCOIN_TRANSFER_REVIEW_EXPIRED' });
    await expect(service.submit(third.id, ACCOUNT, signer.signPlan(third.review.plan).raw)).rejects.toThrow('BITCOIN_TRANSFER_WALLET_HANDOFF_NOT_AUTHORIZED');
  });

  it('keeps a submitted transfer reserved through an ambiguous broadcast and resolves it only by observation', async () => {
    const { signer, service, chain } = setup(['40000']);
    chain.replyToBroadcast(() => new Response('upstream timeout', { status: 503 }));
    const run = await service.simulate(ACCOUNT, request(signer.owner, { kind: 'SATS', sats: '30000' }));
    await service.review(run.id, ACCOUNT, run.review.commitment);
    await service.begin(run.id, ACCOUNT, signer.owner);
    const { raw } = signer.signPlan(run.review.plan);
    const unknown = await service.submit(run.id, ACCOUNT, raw);
    expect(unknown).toMatchObject({ attempt: { state: 'SUBMISSION_RESULT_UNKNOWN', rawHex: raw }, error: 'BITCOIN_BROADCAST_UNAVAILABLE', verdict: 'PENDING' });
    expect(bitcoinTransferNeedsObservation(unknown)).toBe(true);
    // A lost broadcast response never frees the inputs: the transaction may be propagating.
    expect(await service.spendable(signer.owner)).toMatchObject({ reservedSats: '40000', spendableSats: '0' });
    expect((await service.observe(run.id))).toMatchObject({ attempt: { state: 'SUBMISSION_RESULT_UNKNOWN' }, progress: { status: 'NOT_FOUND' } });
    chain.set({ [`/tx/${run.review.plan.txid}/status`]: { confirmed: false } });
    expect(await service.observe(run.id)).toMatchObject({ attempt: { state: 'PENDING' }, progress: { status: 'MEMPOOL' }, error: null });
    // The owner may resend the same verified bytes (never a new transaction) while it is unconfirmed.
    chain.replyToBroadcast(() => new Response('sendrawtransaction RPC error: {"code":-27,"message":"Transaction already in block chain"}', { status: 400 }));
    expect(await service.rebroadcast(run.id, ACCOUNT)).toMatchObject({ attempt: { state: 'PENDING', broadcasts: 2 } });
    expect(new Set(chain.posted)).toEqual(new Set([raw]));
  });

  it('ends an ambiguous submission as not executed only when a verified conflicting spend is final, never on one indexer\'s word', async () => {
    const { signer, service, chain } = setup(['40000']);
    chain.replyToBroadcast(() => new Response('upstream timeout', { status: 503 }));
    const run = await service.simulate(ACCOUNT, request(signer.owner, { kind: 'SATS', sats: '30000' }));
    await service.review(run.id, ACCOUNT, run.review.commitment);
    await service.begin(run.id, ACCOUNT, signer.owner);
    await service.submit(run.id, ACCOUNT, signer.signPlan(run.review.plan).raw);
    const input = run.review.plan.inputs[0]!, conflict = fixtureConflict(input, FIXTURE_TIP_HEIGHT - 6);
    // Only the primary indexer claims a buried double spend: a pending conflict, never a verdict.
    Object.assign(chain.primary, conflict.routes);
    expect(await service.observe(run.id)).toMatchObject({ verdict: 'PENDING', attempt: { state: 'SUBMISSION_RESULT_UNKNOWN' }, error: 'BITCOIN_TRANSFER_CONFLICT_PENDING' });
    chain.set(conflict.routes);
    expect(await service.observe(run.id)).toMatchObject({ verdict: 'NOT_EXECUTED', attempt: { state: 'NOT_FOUND' }, error: 'BITCOIN_TRANSFER_CONFLICTED_NOT_EXECUTED' });
    expect(bitcoinTransferNeedsObservation(await service.load(run.id))).toBe(false);
  });

  it('refuses a signed artifact that differs from the review and broadcasts nothing', async () => {
    const { signer, service, chain } = setup();
    const run = await service.simulate(ACCOUNT, request(signer.owner, { kind: 'SATS', sats: '25000' }));
    await service.review(run.id, ACCOUNT, run.review.commitment);
    await service.begin(run.id, ACCOUNT, signer.owner);
    const altered = { ...run.review.plan, outputs: [{ ...run.review.plan.outputs[0]!, valueSats: '24000' }, ...run.review.plan.outputs.slice(1)] };
    const refused = await service.submit(run.id, ACCOUNT, signer.signPlan(altered).raw);
    expect(refused).toMatchObject({ attempt: { state: 'CANCELLED', rawHex: null }, error: 'BITCOIN_TRANSFER_TRANSACTION_CHANGED', verdict: 'PENDING' });
    expect(chain.posted).toEqual([]);
    expect(await service.spendable(signer.owner)).toMatchObject({ reservedSats: '0' });
  });

  it('records a final conflicting spend as not executed and follows a reorganization without finalizing early', async () => {
    const { signer, service, chain } = setup(['40000']);
    const run = await service.simulate(ACCOUNT, request(signer.owner, { kind: 'SATS', sats: '30000' }));
    await service.review(run.id, ACCOUNT, run.review.commitment);
    await service.begin(run.id, ACCOUNT, signer.owner);
    const { raw } = signer.signPlan(run.review.plan);
    await service.submit(run.id, ACCOUNT, raw);
    const txid = run.review.plan.txid, block = fixtureBlock(raw, FIXTURE_TIP_HEIGHT);
    chain.set(block.routes);
    expect((await service.observe(run.id)).progress).toMatchObject({ status: 'CONFIRMED', confirmations: 1, reorganized: false });
    // The block is replaced: the transaction is back in the mempool.
    chain.set({ [`/tx/${txid}/status`]: { confirmed: false }, [`/block-height/${FIXTURE_TIP_HEIGHT}`]: 'ee'.repeat(32) });
    expect(await service.observe(run.id)).toMatchObject({ verdict: 'PENDING', progress: { status: 'MEMPOOL', reorganized: true } });

    // Then dropped, and a different transaction spends the same input; final only at depth.
    const input = run.review.plan.inputs[0]!;
    delete chain.primary[`/tx/${txid}/status`]; delete chain.secondary[`/tx/${txid}/status`];
    // A dropped transaction's bytes are gone too (its status still answers `confirmed: false`, as real Esplora does).
    chain.set({ [`/tx/${txid}/hex`]: undefined });
    chain.set(fixtureConflict(input, FIXTURE_TIP_HEIGHT - 4).routes);
    expect(await service.observe(run.id)).toMatchObject({ verdict: 'PENDING', error: 'BITCOIN_TRANSFER_CONFLICT_PENDING', progress: { status: 'CONFLICTED', confirmations: 5 } });
    chain.tip(FIXTURE_TIP_HEIGHT + 1, 'ef'.repeat(32));
    expect(await service.observe(run.id)).toMatchObject({ verdict: 'NOT_EXECUTED', attempt: { state: 'EXPIRED' }, error: 'BITCOIN_TRANSFER_CONFLICTED_NOT_EXECUTED' });
    expect(parseBitcoinTransaction(raw).txid).toBe(txid);
  });

  it('isolates runs by FloFi account and keeps owner execution behind the deployment opt-in', async () => {
    const { signer, service } = setup();
    const run = await service.simulate(ACCOUNT, request(signer.owner, { kind: 'SATS', sats: '25000' }));
    await expect(service.status(run.id, OTHER)).rejects.toThrow('BITCOIN_TRANSFER_NOT_FOUND');
    await expect(service.review(run.id, OTHER, run.review.commitment)).rejects.toThrow('BITCOIN_TRANSFER_NOT_FOUND');
    await service.review(run.id, ACCOUNT, run.review.commitment);
    await expect(service.begin(run.id, OTHER, signer.owner)).rejects.toThrow('BITCOIN_TRANSFER_NOT_FOUND');
    await expect(service.begin(run.id, ACCOUNT, RECIPIENT)).rejects.toThrow('BITCOIN_TRANSFER_WALLET_CHANGED');
    expect(await service.list(OTHER)).toEqual([]);

    const disabled = setup(undefined, { executionEnabled: false });
    const readOnly = await disabled.service.simulate(ACCOUNT, request(disabled.signer.owner, { kind: 'SATS', sats: '25000' }));
    await disabled.service.review(readOnly.id, ACCOUNT, readOnly.review.commitment);
    await expect(disabled.service.begin(readOnly.id, ACCOUNT, disabled.signer.owner)).rejects.toThrow('BITCOIN_TRANSFER_EXECUTION_NOT_ENABLED');
    expect((await disabled.service.status(readOnly.id, ACCOUNT) as BitcoinTransferRecord).attempt).toBeNull();
  });

  // Public execution is authorized by the user's own account, proven wallet and signature. The operator's deployment switch enables the
  // capability for everyone; no operator, FloFi-owner or acceptance-test identity exists in the service's inputs or checks.
  it('lets any account execute its own transfer once the deployment switch is on, with no operator identity involved', async () => {
    const { signer, service } = setup();
    for (const account of [OTHER, 'acct_' + 'c'.repeat(32)]) {
      const run = await service.simulate(account, request(signer.owner, { kind: 'SATS', sats: '25000' }));
      await service.review(run.id, account, run.review.commitment);
      const begun = await service.begin(run.id, account, signer.owner);
      expect(begun.record.attempt).toMatchObject({ state: 'PREPARED', rawHex: null });
      const submitted = await service.submit(run.id, account, signer.signPlan(run.review.plan).finalizedPsbt);
      expect(submitted.attempt).toMatchObject({ state: 'PENDING', broadcasts: 1 });
      expect((await service.list(account)).map(r => r.id)).toEqual([run.id]);
    }
  });

  describe('BUILD-BITCOIN-CROSSCHAIN-004: the deposit of a Bitcoin-origin bridge order', () => {
    const ORDER = '0x' + 'ab'.repeat(32), ROUTE = '0x' + 'cd'.repeat(32), RUN = 'btcx-' + 'e'.repeat(32);
    const binding = (quoteExpiresAt: string, patch: Record<string, unknown> = {}) => ({ provider: 'relay' as const, orderId: ORDER, memo: relayBitcoinOrderMemo(ORDER),
      routeCommitment: ROUTE, quoteExpiresAt, bridgeRunId: RUN, ...patch });
    const deposit = (owner: string, sats: string, bridge: ReturnType<typeof binding>, recipient = RELAY_BITCOIN_DEPOSITORY) =>
      ({ ...request(owner, { kind: 'SATS', sats }, recipient), bridge });

    it('pays exactly the order amount to the pinned depository with the order marker, and binds the order, route and quote expiry into the Review', async () => {
      const { signer, service, chain } = setup();
      const run = await service.simulate(ACCOUNT, deposit(signer.owner, '25000', binding('2026-12-16T12:02:00Z')));
      expect(run.review).toMatchObject({ recipient: RELAY_BITCOIN_DEPOSITORY, amountSats: '25000', expiresAt: '2026-12-16T12:02:00.000Z',
        bridge: { provider: 'relay', orderId: ORDER, routeCommitment: ROUTE, bridgeRunId: RUN }, plan: { memo: relayBitcoinOrderMemo(ORDER) } });
      // Relay's own deposit order: depository, change, order marker (P08).
      expect(run.review.plan.outputs.map(o => o.scriptPubKey)).toEqual([parseBitcoinAddress(RELAY_BITCOIN_DEPOSITORY)!.scriptPubKey, signer.scriptPubKey,
        '6a42' + relayBitcoinOrderMemo(ORDER)]);
      const tx = parseBitcoinTransaction(psbtUnsignedTransactionHex(Buffer.from(run.review.plan.psbt, 'base64').toString('hex')));
      expect(relayBitcoinDepositRefusal(tx, { depositoryScript: parseBitcoinAddress(RELAY_BITCOIN_DEPOSITORY)!.scriptPubKey, amount: 25000n, orderId: ORDER,
        ownerScript: signer.scriptPubKey })).toBeNull();
      // The fee pays for the marker output too: the Review's debit is still exactly amount + fee.
      expect(BigInt(run.review.debitSats)).toBe(25000n + BigInt(run.review.feeSats));
      // Signing, verification and the single broadcast are the ordinary transfer's.
      await service.review(run.id, ACCOUNT, run.review.commitment);
      await service.begin(run.id, ACCOUNT, signer.owner);
      const { finalizedPsbt, raw } = signer.signPlan(run.review.plan);
      expect(await service.submit(run.id, ACCOUNT, finalizedPsbt)).toMatchObject({ attempt: { state: 'PENDING', txid: run.review.plan.txid, rawHex: raw } });
      expect(chain.posted).toEqual([raw, raw]);
    });

    it('refuses a deposit that is not exact: another recipient, a share or maximum, a changed marker, or an expired quote', async () => {
      const { signer, service } = setup();
      const later = '2026-12-16T12:05:00Z';
      await expect(service.simulate(ACCOUNT, deposit(signer.owner, '25000', binding(later), RECIPIENT))).rejects.toThrow('BITCOIN_BRIDGE_BINDING_INVALID');
      await expect(service.simulate(ACCOUNT, { ...request(signer.owner, { kind: 'PERCENT', percent: 50 }, RELAY_BITCOIN_DEPOSITORY), bridge: binding(later) }))
        .rejects.toThrow('BITCOIN_TRANSFER_AMOUNT_INVALID');
      await expect(service.simulate(ACCOUNT, deposit(signer.owner, '25000', binding(later, { memo: relayBitcoinOrderMemo('0x' + 'ac'.repeat(32)) }))))
        .rejects.toThrow('BITCOIN_BRIDGE_BINDING_INVALID');
      await expect(service.simulate(ACCOUNT, deposit(signer.owner, '25000', binding(later, { bridgeRunId: 'xuni-' + 'e'.repeat(32) }))))
        .rejects.toThrow('BITCOIN_BRIDGE_BINDING_INVALID');
      await expect(service.simulate(ACCOUNT, deposit(signer.owner, '25000', binding('2026-12-16T11:59:59Z')))).rejects.toThrow('BITCOIN_BRIDGE_QUOTE_EXPIRED');
      // The whole spendable balance cannot be deposited: the fee is paid on top of the exact order amount.
      await expect(service.simulate(ACCOUNT, deposit(signer.owner, '100000', binding(later)))).rejects.toThrow('BITCOIN_TRANSFER_INSUFFICIENT_SPENDABLE');
    });

    it('reports the maximum depositable amount net of the marker output', async () => {
      const { signer, service } = setup();
      const plain = await service.spendable(signer.owner, RELAY_BITCOIN_DEPOSITORY);
      const marked = await service.spendable(signer.owner, RELAY_BITCOIN_DEPOSITORY, { memo: relayBitcoinOrderMemo(ORDER) });
      expect(BigInt(marked.maxSendableSats!)).toBeLessThan(BigInt(plain.maxSendableSats!));
      const run = await service.simulate(ACCOUNT, deposit(signer.owner, marked.maxSendableSats!, binding('2026-12-16T12:05:00Z')));
      expect(run.review).toMatchObject({ amountSats: marked.maxSendableSats, changeSats: '0', remainingSpendableSats: '0' });
      expect(run.review.plan.outputs.map(o => o.scriptPubKey.slice(0, 4))).toEqual(['0014', '6a42']);
    });
  });
});
