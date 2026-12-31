// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004: the Bitcoin-origin coordinator over the BUILD-BITCOIN-WALLET-003 transfer engine (MOCKED chains, loopback only). The
 * route is Relay's recorded live quote (Bitcoin → USDC on Base, 2026-12-17) with the fixture signer as its owner; the deposit is the transfer engine's
 * own PSBT; the destination is a MOCKED Base chain and refunds a MOCKED Bitcoin chain. Nothing here reaches a public network.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFileExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { BITCOIN_MAINNET, RELAY_BITCOIN_DEPOSITORY, relayBitcoinOrderMemo, UNIVERSAL_NETWORKS, type UniversalRoute } from '@defi-workflow-engine/workflow-contracts';
import { fixtureBitcoinSigner, fixtureBlock, fixtureEsplora, fixtureFunding, FIXTURE_TIP_HEIGHT } from '../../test-utils/bitcoin-chain-fixture';
import { normalizeRelayQuote, type ProviderStatusHint, type UniversalProviderAdapter } from '../universal-router/relay-provider';
import { relayQuoteV3, createBitcoinMock, createEvmMockChain, mockedUniversalDeployment } from '../universal-router/universal.test-harness';
import { createEsploraBroadcaster } from './network';
import type { ClassifyBitcoinUtxos } from './spendable';
import { bitcoinTransferBytes } from './transfer-plan';
import { createBitcoinTransferService } from './transfer-service';
import { bitcoinOriginAmounts, creditedAmounts } from '../../workflow-runs/received-amounts.ts';
import { bitcoinBridgeNeedsObservation, createBitcoinBridgeService } from './bridge-service';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const recorded = JSON.parse(readFileSync(new URL('../testdata/universal/relay-btc-origin-base-usdc-2026-12-17.json', import.meta.url), 'utf8')) as { request: any; response: any };
recorded.response = relayQuoteV3(recorded.response);
const ACCOUNT = 'acct_' + '1'.repeat(32), OTHER = 'acct_' + '2'.repeat(32);
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', BASE = 'eip155:8453';
/** The recorded quote names Relay's quote subject as recipient; the tests deliver to an ordinary owner address instead. */
const RECIPIENT = '0x' + '5a'.repeat(20);
const plain: ClassifyBitcoinUtxos = async ({ tip, utxos }) => ({ tip, results: utxos.map(({ txid, vout }) => ({ txid, vout, state: 'PLAIN_BTC' as const })) });
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function setup(options: { enabled?: boolean; values?: string[] } = {}) {
  const signer = fixtureBitcoinSigner(), funding = fixtureFunding(signer.scriptPubKey, options.values ?? ['150000', '50000']);
  const chain = fixtureEsplora(signer.owner, [funding]);
  const dir = mkdtempSync(join(tmpdir(), 'flofi-btcx-')); dirs.push(dir);
  let clock = Date.parse('2026-12-17T05:00:30Z');
  const now = () => clock, storage = createFileExecutionStorage(dir, 'BITCOIN_TRANSFER_BUSY');
  const D = mockedUniversalDeployment(), base = createEvmMockChain(D.evm[BASE]!, { now, tokens: { [USDC]: 6 } }), refunds = createBitcoinMock();
  // Relay's recorded route, owned by the fixture signer (the order checks themselves are relay-bitcoin-origin.test.ts's).
  const quoted = normalizeRelayQuote(recorded.response, { source: UNIVERSAL_NETWORKS.bitcoin, destination: UNIVERSAL_NETWORKS.base,
    inputToken: { chainId: BITCOIN_MAINNET, kind: 'NATIVE', address: null, symbol: 'BTC', decimals: 8 },
    outputToken: { chainId: BASE, kind: 'TOKEN', address: USDC, symbol: 'USDC', decimals: 6 }, amount: '100000', owner: recorded.request.user, recipient: recorded.request.recipient,
    slippageBps: 100, nowMs: Date.parse('2026-12-17T05:00:00Z'), reviewTtlSeconds: 120 });
  let route: UniversalRoute = { ...quoted, depositor: signer.owner, refundAddress: signer.owner, recipient: RECIPIENT };
  let hint: ProviderStatusHint = { source: 'relay.status', status: 'WAITING', sourceTxHashes: [], destinationTxHashes: [], refundTxHashes: [], failReason: null, rawHash: '0x00' };
  const asked: unknown[] = [];
  const relay: UniversalProviderAdapter = { id: 'relay', quote: async request => { asked.push(request); return route; }, status: async () => hint };
  const transfers = createBitcoinTransferService({ storage, reader: chain.reader, provenance: 'MOCKED', classifier: () => plain, executionEnabled: true, now,
    broadcaster: createEsploraBroadcaster(['https://primary.example/api', 'https://secondary.example/api'], chain.fetcher) });
  // An earlier release's bridge never told the transfer engine which approval a deposit pays.
  let earlier = false;
  /** A replica still on the earlier release begins a deposit without taking the approval's place: the claim stays as it was. */
  let without: string | null = null;
  const engine: typeof transfers = { ...transfers, begin: async (...asked) => {
    const claim = without === null ? null : join(dir, without + '.btc-approval'), before = claim && readFileSync(claim), begun = await transfers.begin(...asked);
    if (claim) writeFileSync(claim, before!);
    return begun;
  }, simulate: (account, body) => {
    const { approvalId, ...bridge } = body.bridge ?? {} as { approvalId?: string };
    void approvalId;
    return transfers.simulate(account, earlier && body.bridge ? { ...body, bridge: bridge as typeof body.bridge } : body);
  } };
  const service = createBitcoinBridgeService({ storage, transfers: engine, relay, evmRpcs: { [BASE]: base.rpc }, solanaRpc: null, bitcoin: refunds.reader,
    provenance: 'MOCKED', enabled: options.enabled ?? true, now, deployment: D });
  const request = (patch: Record<string, unknown> = {}) => ({ owner: signer.owner, destinationChain: BASE, outputAsset: { kind: 'TOKEN' as const, address: USDC },
    amount: { kind: 'SATS' as const, sats: '100000' }, recipient: RECIPIENT, slippageBps: 100, ...patch });
  return { dir, earlierRelease: (on: boolean) => { earlier = on; }, earlierReplica: (handoffId: string | null) => { without = handoffId; }, signer, chain, transfers, service, base, refunds, asked, request, advance: (ms: number) => { clock += ms; },
    setRoute: (next: UniversalRoute) => { route = next; }, setHint: (patch: Partial<ProviderStatusHint>) => { hint = { ...hint, ...patch }; }, route: () => route };
}
async function submitted(s: ReturnType<typeof setup>, patch: Record<string, unknown> = {}) {
  const run = await s.service.simulate(ACCOUNT, s.request(patch));
  await s.service.review(run.id, ACCOUNT, run.review.commitment);
  await s.service.begin(run.id, ACCOUNT, s.signer.owner);
  const plan = (await s.transfers.load(run.review.deposit.transferId)).review.plan;
  const { finalizedPsbt, raw } = s.signer.signPlan(plan);
  return { run, raw, record: await s.service.submit(run.id, ACCOUNT, finalizedPsbt) };
}

describe('BUILD-BITCOIN-CROSSCHAIN-004 Bitcoin-origin coordinator', () => {
  it('reviews one commitment over the Relay route and a deposit the transfer engine planned, bound to the order', async () => {
    const s = setup();
    const run = await s.service.simulate(ACCOUNT, s.request());
    const orderId = s.route().order.orderId;
    expect(s.asked[0]).toMatchObject({ owner: s.signer.owner, amount: '100000', recipient: RECIPIENT, inputToken: { kind: 'NATIVE', decimals: 8 },
      outputToken: { address: USDC, decimals: 6 }, reviewTtlSeconds: 120 });
    expect(run).toMatchObject({ status: 'REVIEW_READY', verdict: 'PENDING', account: ACCOUNT, review: { owner: s.signer.owner, refundTo: s.signer.owner, recipient: RECIPIENT,
      amountSats: '100000', expectedOutput: s.route().expectedOutput, minimumOutput: s.route().minimumOutput, destination: { chainId: BASE, key: 'base' },
      deposit: { depository: RELAY_BITCOIN_DEPOSITORY, orderId, memo: relayBitcoinOrderMemo(orderId) }, expiresAt: s.route().quote.expiresAt } });
    const deposit = await s.transfers.load(run.review.deposit.transferId);
    expect(deposit.review).toMatchObject({ recipient: RELAY_BITCOIN_DEPOSITORY, amountSats: '100000', commitment: run.review.deposit.commitment,
      bridge: { orderId, bridgeRunId: run.id, routeCommitment: run.review.routeCommitment }, plan: { memo: relayBitcoinOrderMemo(orderId), txid: run.review.deposit.txid } });
    // Total debit: the order amount plus FloFi's own deposit transaction fee (Relay's fees are inside the quote).
    expect(BigInt(run.review.deposit.debitSats)).toBe(100000n + BigInt(run.review.deposit.networkFeeSats));
    expect(await s.service.list(ACCOUNT)).toEqual([run]);
    expect(await s.service.list(OTHER)).toEqual([]);
    await expect(s.service.status(run.id, OTHER)).rejects.toThrow('BITCOIN_BRIDGE_NOT_FOUND');
    await expect(s.service.review(run.id, ACCOUNT, '0'.repeat(64))).rejects.toThrow('BITCOIN_BRIDGE_AUTHORIZATION_REPLACED');
    expect(bitcoinBridgeNeedsObservation(run)).toBe(false);
  });

  it('resolves half and maximum against the verified spendable balance net of the deposit fee and marker', async () => {
    const s = setup();
    const spendable = await s.transfers.spendable(s.signer.owner, RELAY_BITCOIN_DEPOSITORY, { memo: relayBitcoinOrderMemo('0x' + '0'.repeat(64)) });
    await s.service.simulate(ACCOUNT, s.request({ amount: { kind: 'PERCENT', percent: 50 } })).catch(() => null);
    expect(s.asked.at(-1)).toMatchObject({ amount: '100000' });
    await s.service.simulate(ACCOUNT, s.request({ amount: { kind: 'PERCENT', percent: 100 } })).catch(() => null);
    expect(s.asked.at(-1)).toMatchObject({ amount: spendable.maxSendableSats });
  });

  it('refuses when disabled, outside the verified matrix, or when the provider answers another order', async () => {
    await expect(setup({ enabled: false }).service.simulate(ACCOUNT, setup().request())).rejects.toThrow('BITCOIN_ORIGIN_BRIDGE_NOT_ENABLED');
    const s = setup();
    await expect(s.service.simulate(ACCOUNT, s.request({ outputAsset: { kind: 'TOKEN', address: '0xfde4c96c8593536e31f229ea8f37b2ada2699bb2' } })))
      .rejects.toThrow('BITCOIN_BRIDGE_ROUTE_UNSUPPORTED');
    await expect(s.service.simulate(ACCOUNT, s.request({ destinationChain: BITCOIN_MAINNET }))).rejects.toThrow('BITCOIN_BRIDGE_DESTINATION_UNSUPPORTED');
    await expect(s.service.simulate(ACCOUNT, s.request({ amount: { kind: 'SATS', sats: '90000' } }))).rejects.toThrow('RELAY_TRANSACTION_MISMATCH');
    s.setRoute({ ...s.route(), recipient: '0x' + '22'.repeat(20) });
    await expect(s.service.simulate(ACCOUNT, s.request())).rejects.toThrow('RELAY_TRANSACTION_MISMATCH');
    expect(await s.service.list(ACCOUNT)).toEqual([]);
  });

  it('signs and broadcasts the deposit once, follows its depth, verifies the delivery on Base and reconciles at final depth', async () => {
    const s = setup();
    const { run, raw, record } = await submitted(s);
    expect(record).toMatchObject({ status: 'SUBMITTED', verdict: 'PENDING' });
    expect(s.chain.posted).toEqual([raw, raw]);
    expect(bitcoinBridgeNeedsObservation(record)).toBe(true);
    await expect(s.service.submit(run.id, ACCOUNT, raw)).rejects.toThrow('BITCOIN_BRIDGE_WALLET_HANDOFF_NOT_AUTHORIZED');

    s.chain.set({ [`/tx/${run.review.deposit.txid}/status`]: { confirmed: false } });
    expect(await s.service.observe(run.id)).toMatchObject({ status: 'SOURCE_OBSERVED', source: { txid: run.review.deposit.txid, confirmations: 0 } });
    const block = fixtureBlock(raw, FIXTURE_TIP_HEIGHT + 1);
    s.chain.set(block.routes); s.chain.tip(FIXTURE_TIP_HEIGHT + 2, 'cd'.repeat(32));
    s.setHint({ status: 'PENDING' });
    expect(await s.service.observe(run.id)).toMatchObject({ status: 'CONFIRMATIONS_PENDING', source: { confirmations: 2, final: false } });

    // Relay reports the fill: FloFi checks the Base transaction itself (recipient, USDC, minimum, the order's binding).
    const fill = s.base.deliver({ recipient: RECIPIENT, token: USDC, amount: BigInt(s.route().minimumOutput), orderId: s.route().order.orderId });
    s.base.mine(); s.base.mine(); s.base.mine();
    s.setHint({ status: 'FILLED', destinationTxHashes: [fill] });
    expect(await s.service.observe(run.id)).toMatchObject({ status: 'DESTINATION_VERIFIED', verdict: 'PENDING',
      destination: { chainId: BASE, transactionHash: fill, amount: s.route().minimumOutput, orderBound: true, final: true } });
    s.chain.tip(FIXTURE_TIP_HEIGHT + 6, 'ce'.repeat(32));
    const final = await s.service.observe(run.id);
    expect(final).toMatchObject({ status: 'COMPLETED', verdict: 'RECONCILED', source: { final: true, confirmations: 6 }, feeObligation: { status: 'OBLIGATED' },
      evidence: { bundle: { environment: 'MOCKED', outcome: 'RECONCILED', provider: 'relay', sourceTxid: run.review.deposit.txid, amountSats: '100000',
        destination: { transactionHash: fill } } } });
    expect(bitcoinBridgeNeedsObservation(final)).toBe(false);
    expect(s.chain.posted).toHaveLength(2);
  });

  it('BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a verified delivery may be used while the deposit gains confirmations; one the network took back may not, and the order is looked for again', async () => {
    const s = setup(), { run, raw } = await submitted(s), block = fixtureBlock(raw, FIXTURE_TIP_HEIGHT + 1);
    s.chain.set(block.routes); s.chain.tip(FIXTURE_TIP_HEIGHT + 2, 'cd'.repeat(32));
    for (let i = 0; i < 6; i++) s.base.mine();
    s.base.state.safeLag = 5;
    const amount = BigInt(s.route().minimumOutput), order = { recipient: RECIPIENT, token: USDC, amount, orderId: s.route().order.orderId }, fill = s.base.deliver(order);
    s.setHint({ status: 'FILLED', destinationTxHashes: [fill] });
    expect(await s.service.observe(run.id)).toMatchObject({ destination: null });
    s.base.mine();
    const early = await s.service.observe(run.id);
    expect(early).toMatchObject({ status: 'DESTINATION_OBSERVED', verdict: 'PENDING', evidence: null, source: { final: false }, destination: { transactionHash: fill, final: false }, credit: { level: 'CONFIRMED', others: '0' } });
    expect(bitcoinOriginAmounts(early as never).received).toEqual([]);
    expect(creditedAmounts(early)).toMatchObject({ recipient: RECIPIENT, received: [{ asset: `${BASE}/erc20:${USDC}`, amount: String(amount), orderProof: 'RELAY_BITCOIN_ORIGIN_V1' }], credit: { level: 'CONFIRMED' } });
    // Another block stands where the delivery was, and Relay pays the order again.
    s.base.state.hashes.set(s.base.state.head - 1, '0x' + 'e'.repeat(64));
    const lost = await s.service.observe(run.id);
    expect(lost).toMatchObject({ verdict: 'PENDING', destination: null, credit: { level: 'LOST' } });
    expect(creditedAmounts(lost)).toBeNull();
    const again = s.base.deliver(order); s.base.mine();
    s.setHint({ status: 'FILLED', destinationTxHashes: [fill, again] });
    const second = await s.service.observe(run.id);
    expect(second).toMatchObject({ destination: { transactionHash: again }, credit: { level: 'LOST' } });
    expect(creditedAmounts(second)).toBeNull();
    s.base.state.safeLag = 0; s.base.mine(); s.chain.tip(FIXTURE_TIP_HEIGHT + 6, 'ce'.repeat(32));
    expect(await s.service.observe(run.id)).toMatchObject({ verdict: 'RECONCILED', evidence: { bundle: { destination: { transactionHash: again } } } });
  });

  it('BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: the same delivery in another block is followed there, and what was counted on in the first one is lost', async () => {
    const s = setup(), { run, raw } = await submitted(s), block = fixtureBlock(raw, FIXTURE_TIP_HEIGHT + 1), base = s.base.state;
    s.chain.set(block.routes); s.chain.tip(FIXTURE_TIP_HEIGHT + 2, 'cd'.repeat(32));
    for (let i = 0; i < 6; i++) s.base.mine();
    base.safeLag = 5;
    const fill = s.base.deliver({ recipient: RECIPIENT, token: USDC, amount: BigInt(s.route().minimumOutput), orderId: s.route().order.orderId }), landed = base.head;
    s.setHint({ status: 'FILLED', destinationTxHashes: [fill] }); s.base.mine();
    expect(await s.service.observe(run.id)).toMatchObject({ destination: { blockHeight: landed }, credit: { level: 'CONFIRMED' } });
    base.hashes.set(landed, '0x' + 'e'.repeat(64)); s.base.mine();
    const next = await s.base.rpc('eth_getBlockByNumber', ['latest', false]) as { hash: string };
    for (const included of [base.receipts.get(fill)!, base.txs.get(fill)!]) Object.assign(included, { blockNumber: '0x' + base.head.toString(16), blockHash: next.hash });
    base.blockTxs.set(base.head, [fill]); base.blockTxs.delete(landed); s.base.mine();
    const moved = await s.service.observe(run.id);
    expect(moved).toMatchObject({ verdict: 'PENDING', destination: { transactionHash: fill, blockHeight: landed + 2 }, credit: { level: 'LOST' } });
    expect(creditedAmounts(moved)).toBeNull();
  });

  it('recovers a submission whose own save was lost from the deposit run (the transfer engine is authoritative)', async () => {
    const s = setup();
    const run = await s.service.simulate(ACCOUNT, s.request());
    await s.service.review(run.id, ACCOUNT, run.review.commitment);
    await s.service.begin(run.id, ACCOUNT, s.signer.owner);
    const plan = (await s.transfers.load(run.review.deposit.transferId)).review.plan;
    // The signed deposit reaches the transfer engine directly: the bridge run never recorded the submission.
    await s.transfers.submit(run.review.deposit.transferId, ACCOUNT, s.signer.signPlan(plan).finalizedPsbt);
    expect((await s.service.status(run.id, ACCOUNT)).submittedAt).toBeNull();
    const recovered = await s.service.observe(run.id);
    expect(recovered.submittedAt).not.toBeNull();
    expect(recovered).toMatchObject({ verdict: 'PENDING', status: 'SUBMITTED' });
    expect(bitcoinBridgeNeedsObservation(recovered)).toBe(true);
  });

  it('refuses a short or misdirected delivery as divergent and never as settlement', async () => {
    const s = setup();
    const { run, raw } = await submitted(s);
    s.chain.set(fixtureBlock(raw, FIXTURE_TIP_HEIGHT + 1).routes); s.chain.tip(FIXTURE_TIP_HEIGHT + 2, 'cd'.repeat(32));
    const short = s.base.deliver({ recipient: RECIPIENT, token: USDC, amount: BigInt(s.route().minimumOutput) - 1n, orderId: s.route().order.orderId });
    s.base.mine(); s.base.mine(); s.base.mine();
    s.setHint({ status: 'FILLED', destinationTxHashes: [short] });
    expect(await s.service.observe(run.id)).toMatchObject({ status: 'DIVERGENT', verdict: 'DIVERGENT', error: 'UNIVERSAL_DELIVERY_BELOW_MINIMUM', evidence: null });
  });

  it('records a refund only as the verified Bitcoin transaction to the owner carrying the order marker, at final depth', async () => {
    const s = setup();
    const { run, raw } = await submitted(s);
    s.chain.set(fixtureBlock(raw, FIXTURE_TIP_HEIGHT + 1).routes); s.chain.tip(FIXTURE_TIP_HEIGHT + 6, 'ce'.repeat(32));
    s.setHint({ status: 'FAILED', failReason: 'SOLVER_CAPACITY_EXCEEDED' });
    expect(await s.service.observe(run.id)).toMatchObject({ status: 'REFUND_EXPECTED', source: { final: true },
      error: 'UNIVERSAL_PROVIDER_REPORTED_FAILURE_REFUND_EXPECTED' });
    // An unmarked payment to the owner proves nothing about this order.
    const unmarked = s.refunds.fill({ recipient: s.signer.owner, amount: 99000n, orderId: null });
    s.refunds.mine(6);
    s.setHint({ status: 'REFUNDED', refundTxHashes: [unmarked] });
    expect(await s.service.observe(run.id)).toMatchObject({ status: 'REFUND_AWAITING_VERIFICATION', verdict: 'PENDING', error: 'BITCOIN_BRIDGE_REFUND_NOT_ORDER_BOUND' });
    const marked = s.refunds.fill({ recipient: s.signer.owner, amount: 99000n, orderId: s.route().order.orderId });
    s.refunds.mine(2);
    s.setHint({ status: 'REFUNDED', refundTxHashes: [marked] });
    expect(await s.service.observe(run.id)).toMatchObject({ status: 'REFUND_AWAITING_VERIFICATION', refund: { txid: marked, final: false, confirmations: 2 },
      error: 'BITCOIN_BRIDGE_REFUND_AWAITING_CONFIRMATIONS' });
    s.refunds.mine(4);
    expect(await s.service.observe(run.id)).toMatchObject({ status: 'REFUNDED', verdict: 'REFUNDED', feeObligation: { status: 'WAIVED' },
      evidence: { bundle: { outcome: 'REFUNDED', refund: { txid: marked, amount: '99000', final: true } } } });
  });

  it('BUILD-BITCOIN-WALLET-005: a quote the owner changed is over for good, its deposit and its run alike, and a deposit is never offered a higher fee', async () => {
    const s = setup(), run = await s.service.simulate(ACCOUNT, s.request()), deposit = run.review.deposit.transferId;
    await s.transfers.invalidate(deposit, ACCOUNT); await expect(s.service.review(run.id, ACCOUNT, run.review.commitment)).rejects.toThrow('BITCOIN_TRANSFER_AUTHORIZATION_REPLACED');
    expect(await s.service.observe(run.id)).toMatchObject({ status: 'NOT_EXECUTED', verdict: 'NOT_EXECUTED', submittedAt: null });
    const other = setup(), sent = await submitted(other), id = sent.run.review.deposit.transferId;
    // One already signed is not undone by a late change, and its order stays bound to that one transaction.
    expect((await other.transfers.invalidate(id, ACCOUNT)).attempt).toMatchObject({ rawHex: sent.raw }); expect((await other.transfers.load(id)).review.plan.replaceable).toBeUndefined();
    expect(await other.transfers.feeOptions(id, ACCOUNT)).toMatchObject({ rbf: { eligible: false }, cpfp: { eligible: false } });
  });
  it('ends a run whose wallet refused or whose quote expired before signing as not executed, without any broadcast', async () => {
    const s = setup();
    const run = await s.service.simulate(ACCOUNT, s.request());
    await s.service.review(run.id, ACCOUNT, run.review.commitment);
    await s.service.begin(run.id, ACCOUNT, s.signer.owner);
    expect((await s.service.status(run.id, ACCOUNT)).status).toBe('AWAITING_SIGNATURE');
    // A handoff in the wallet is observed in the background, so an unsigned one ends at expiry and a lost submit response is recovered.
    expect(bitcoinBridgeNeedsObservation(await s.service.status(run.id, ACCOUNT))).toBe(true);
    await s.service.walletFailure(run.id, ACCOUNT, 'BITCOIN_WALLET_REJECTED');
    expect(await s.service.observe(run.id)).toMatchObject({ status: 'NOT_EXECUTED', verdict: 'NOT_EXECUTED', error: 'BITCOIN_WALLET_REJECTED' });
    expect(await s.transfers.spendable(s.signer.owner)).toMatchObject({ reservedSats: '0' });
    const second = await s.service.simulate(ACCOUNT, s.request());
    s.advance(10 * 60_000);
    await expect(s.service.review(second.id, ACCOUNT, second.review.commitment)).rejects.toThrow('BITCOIN_BRIDGE_QUOTE_EXPIRED');
    expect(await s.service.observe(second.id)).toMatchObject({ status: 'NOT_EXECUTED', error: 'BITCOIN_BRIDGE_QUOTE_EXPIRED' });
    expect(s.chain.posted).toEqual([]);
  });
});

/** BUILD-FLOFI-FINANCIAL-RELIABILITY-001 (P01): KNOWN before it: a paid approval was quoted and signed a second time from other coins. */
describe('one approval, one deposit', () => {
  const HANDOFF = 'apr_' + 'a'.repeat(26), OTHER_HANDOFF = 'apr_' + 'b'.repeat(26), USED = 'BITCOIN_TRANSFER_APPROVAL_ALREADY_USED', handoffId = HANDOFF;
  // Coins enough for two deposits: nothing but the approval itself stands between the owner and a second payment.
  const rich = () => setup({ values: ['150000', '140000', '130000'] });
  const confirmed = (s: ReturnType<typeof setup>, raw: string) => { s.chain.set(fixtureBlock(raw, FIXTURE_TIP_HEIGHT + 1).routes); s.chain.tip(FIXTURE_TIP_HEIGHT + 6, 'ce'.repeat(32)); };

  it('neither quotes nor signs it again while the first deposit is on its way, from other coins, another tab or a second account', async () => {
    const s = rich(), tab = await s.service.simulate(ACCOUNT, s.request({ handoffId })), sent = await submitted(s, { handoffId }), asked = s.asked.length;
    expect(sent.record).toMatchObject({ status: 'SUBMITTED', review: { handoffId } });
    await expect(s.service.simulate(ACCOUNT, s.request({ handoffId }))).rejects.toThrow(USED);
    await expect(s.service.simulate(OTHER, s.request({ handoffId }))).rejects.toThrow(USED);
    expect(s.asked).toHaveLength(asked);
    // The quote another tab had ready is refused before any wallet is asked.
    await s.service.review(tab.id, ACCOUNT, tab.review.commitment);
    await expect(s.service.begin(tab.id, ACCOUNT, s.signer.owner)).rejects.toThrow(/^BITCOIN_TRANSFER_(?:APPROVAL_ALREADY_USED|INPUTS_CHANGED_SIMULATE_AGAIN)$/);
    expect(s.chain.posted).toEqual([sent.raw, sent.raw]);
    // The first one is still followed, and what was refused moved nothing of it.
    s.chain.set({ [`/tx/${sent.run.review.deposit.txid}/status`]: { confirmed: false } });
    expect(await s.service.observe(sent.run.id)).toMatchObject({ status: 'SOURCE_OBSERVED', verdict: 'PENDING' });
    await expect(s.service.simulate(ACCOUNT, s.request({ handoffId }))).rejects.toThrow(USED);
    // Another approval, and a bridge with none, are other payments.
    expect((await s.service.simulate(ACCOUNT, s.request({ handoffId: OTHER_HANDOFF }))).review.handoffId).toBe(OTHER_HANDOFF);
    expect((await s.service.simulate(ACCOUNT, s.request())).review.handoffId).toBeUndefined();
  });
  /** Two quotes ready to sign, each from coins of its own, so that nothing but the approval can stop the second: while the first was made, another bridge held the largest coin. */
  async function apart(s: ReturnType<typeof setup>, first: () => ReturnType<typeof s.service.simulate>, second: () => ReturnType<typeof s.service.simulate>) {
    const holder = await s.service.simulate(ACCOUNT, s.request());
    await s.service.review(holder.id, ACCOUNT, holder.review.commitment); await s.service.begin(holder.id, ACCOUNT, s.signer.owner);
    const one = await first(); await s.service.walletFailure(holder.id, ACCOUNT, 'BITCOIN_WALLET_REJECTED');
    const two = await second(), coins = await Promise.all([one, two].map(async run => (await s.transfers.load(run.review.deposit.transferId)).review.plan.inputs.map(input => input.vout)));
    expect(coins[0]!.some(vout => coins[1]!.includes(vout))).toBe(false);
    for (const run of [one, two]) await s.service.review(run.id, run.account, run.review.commitment);
    return [one, two] as const;
  }
  it('is one deposit when two tabs ask the wallet at the same time, each with coins of its own', async () => {
    const s = rich(), quote = () => s.service.simulate(ACCOUNT, s.request({ handoffId })), runs = await apart(s, quote, quote);
    const begun = await Promise.allSettled(runs.map(run => s.service.begin(run.id, ACCOUNT, s.signer.owner)));
    expect(begun.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    // Asked again once the first is ready to sign, the other is refused for the approval itself, and not for a lease or a coin.
    await expect(s.service.begin(runs[begun.findIndex(result => result.status === 'rejected')]!.id, ACCOUNT, s.signer.owner)).rejects.toThrow(USED);
  });
  it('finds a deposit a replica of the earlier release signed, although a declined one had taken the place before', async () => {
    const s = rich(), declined = await s.service.simulate(ACCOUNT, s.request({ handoffId }));
    await s.service.review(declined.id, ACCOUNT, declined.review.commitment); await s.service.begin(declined.id, ACCOUNT, s.signer.owner); await s.service.walletFailure(declined.id, ACCOUNT, 'BITCOIN_WALLET_REJECTED');
    s.earlierReplica(HANDOFF); await submitted(s, { handoffId }); s.earlierReplica(null);
    await expect(s.service.simulate(ACCOUNT, s.request({ handoffId }))).rejects.toThrow(USED);
  });
  it('refuses while a deposit of the account cannot be read, and never takes it for one that paid nothing', async () => {
    const s = rich(); s.earlierRelease(true); const sent = await submitted(s, { handoffId }); s.earlierRelease(false);
    const file = readdirSync(s.dir, { recursive: true }).map(String).find(name => name.includes(sent.run.review.deposit.transferId))!; writeFileSync(join(s.dir, file), 'unreadable');
    await expect(s.service.simulate(ACCOUNT, s.request({ handoffId }))).rejects.toThrow(); expect(s.chain.posted).toHaveLength(2);
  });
  it('does not sign a quote an earlier release left ready, for either account, once the approval has its deposit', async () => {
    for (const account of [ACCOUNT, OTHER]) {
      const s = rich(), [old, own] = await apart(s, async () => { s.earlierRelease(true); const run = await s.service.simulate(account, s.request({ handoffId })); s.earlierRelease(false); return run; }, () => s.service.simulate(ACCOUNT, s.request({ handoffId })));
      await s.service.begin(own.id, ACCOUNT, s.signer.owner);
      await expect(s.service.begin(old.id, account, s.signer.owner)).rejects.toThrow(USED);
    }
    // And the one it does sign takes the approval, as any other.
    const s = rich(), [old, own] = await apart(s, async () => { s.earlierRelease(true); const run = await s.service.simulate(OTHER, s.request({ handoffId })); s.earlierRelease(false); return run; }, () => s.service.simulate(ACCOUNT, s.request({ handoffId })));
    await s.service.begin(old.id, OTHER, s.signer.owner); await expect(s.service.begin(own.id, ACCOUNT, s.signer.owner)).rejects.toThrow(USED);
  });
  it('stays used when the wallet replaced the deposit by itself and funded the same order with less', async () => {
    const s = rich(), sent = await submitted(s, { handoffId }), plan = (await s.transfers.load(sent.run.review.deposit.transferId)).review.plan;
    const marker = plan.outputs.find(output => output.scriptPubKey.startsWith('6a'))!, spend = (outputs: typeof plan.outputs) => {
      const block = fixtureBlock(bitcoinTransferBytes(plan.inputs, outputs).unsigned.toString('hex'), FIXTURE_TIP_HEIGHT - 6);
      s.chain.set({ ...block.routes, [`/tx/${plan.inputs[0]!.txid}/outspend/${plan.inputs[0]!.vout}`]: { spent: true, txid: block.txid, status: { confirmed: true, block_height: FIXTURE_TIP_HEIGHT - 6, block_hash: block.blockHash } } });
    };
    spend([{ scriptPubKey: plan.outputs[0]!.scriptPubKey, valueSats: '90000' }, marker]);
    expect(await s.service.observe(sent.run.id)).toMatchObject({ verdict: 'NOT_EXECUTED', error: 'BITCOIN_TRANSFER_RECIPIENT_PAID_DIFFERENTLY' });
    await expect(s.service.simulate(ACCOUNT, s.request({ handoffId }))).rejects.toThrow(USED);
    // Coins that went elsewhere funded no order: this one, or another one of the same provider.
    const other = rich(), lost = await submitted(other, { handoffId }), inputs = (await other.transfers.load(lost.run.review.deposit.transferId)).review.plan;
    const block = fixtureBlock(bitcoinTransferBytes(inputs.inputs, [{ scriptPubKey: inputs.outputs[0]!.scriptPubKey, valueSats: '90000' }]).unsigned.toString('hex'), FIXTURE_TIP_HEIGHT - 6);
    other.chain.set({ ...block.routes, [`/tx/${inputs.inputs[0]!.txid}/outspend/${inputs.inputs[0]!.vout}`]: { spent: true, txid: block.txid, status: { confirmed: true, block_height: FIXTURE_TIP_HEIGHT - 6, block_hash: block.blockHash } } });
    expect(await other.service.observe(lost.run.id)).toMatchObject({ verdict: 'NOT_EXECUTED', error: 'BITCOIN_TRANSFER_CONFLICTED_NOT_EXECUTED' });
    expect((await other.service.simulate(ACCOUNT, other.request({ handoffId }))).status).toBe('REVIEW_READY');
  });
  it('keeps it used after the delivery is verified, and after a proven refund: a new conversion is a new request', async () => {
    const paid = rich(), first = await submitted(paid, { handoffId });
    confirmed(paid, first.raw);
    const fill = paid.base.deliver({ recipient: RECIPIENT, token: USDC, amount: BigInt(paid.route().minimumOutput), orderId: paid.route().order.orderId });
    for (let i = 0; i < 3; i++) paid.base.mine();
    paid.setHint({ status: 'FILLED', destinationTxHashes: [fill] });
    expect(await paid.service.observe(first.run.id)).toMatchObject({ status: 'COMPLETED', verdict: 'RECONCILED' });
    await expect(paid.service.simulate(ACCOUNT, paid.request({ handoffId }))).rejects.toThrow(USED);

    const back = rich(), second = await submitted(back, { handoffId });
    confirmed(back, second.raw);
    const refund = back.refunds.fill({ recipient: back.signer.owner, amount: 99000n, orderId: back.route().order.orderId });
    back.refunds.mine(6); back.setHint({ status: 'REFUNDED', refundTxHashes: [refund] });
    expect(await back.service.observe(second.run.id)).toMatchObject({ status: 'REFUNDED', verdict: 'REFUNDED' });
    await expect(back.service.simulate(ACCOUNT, back.request({ handoffId }))).rejects.toThrow(USED);
    const again = await back.service.simulate(ACCOUNT, back.request({ handoffId: OTHER_HANDOFF }));
    expect(again).toMatchObject({ status: 'REVIEW_READY', authorization: null, submittedAt: null });
  });
  it('gives it back when nothing was signed: the wallet declined, or the Review ended in it', async () => {
    const s = rich(), begin = async () => { const run = await s.service.simulate(ACCOUNT, s.request({ handoffId })); await s.service.review(run.id, ACCOUNT, run.review.commitment); await s.service.begin(run.id, ACCOUNT, s.signer.owner); return run; };
    const declined = await begin();
    await expect(s.service.simulate(ACCOUNT, s.request({ handoffId }))).rejects.toThrow(USED);
    await s.service.walletFailure(declined.id, ACCOUNT, 'BITCOIN_WALLET_REJECTED');
    const left = await begin(), plan = (await s.transfers.load(left.review.deposit.transferId)).review.plan;
    s.advance(Date.parse(left.review.expiresAt) - Date.parse(left.createdAt) + 1_000);
    const route = s.route(); s.setRoute({ ...route, quote: { ...route.quote, expiresAt: new Date(route.order.deadline * 1_000).toISOString() } });
    expect((await submitted(s, { handoffId })).record).toMatchObject({ status: 'SUBMITTED' });
    // The signature of the one that ended arrives late: it is not sent.
    expect(await s.service.submit(left.id, ACCOUNT, s.signer.signPlan(plan).finalizedPsbt).then(run => run.submittedAt, (cause: Error) => cause.message)).toSatisfy((value: unknown) => value === null || /^BITCOIN_/.test(String(value)));
    expect(new Set(s.chain.posted).size).toBe(1);
  });
  it('knows an approval paid by an earlier release, whose deposit never said which one it paid', async () => {
    const s = rich(); s.earlierRelease(true);
    const ready = await s.service.simulate(ACCOUNT, s.request({ handoffId })), sent = await submitted(s, { handoffId }); s.earlierRelease(false);
    expect((await s.transfers.load(sent.run.review.deposit.transferId)).review.bridge).not.toHaveProperty('approvalId');
    await expect(s.service.simulate(ACCOUNT, s.request({ handoffId }))).rejects.toThrow(USED);
    // A quote that release left ready is not signed either.
    await s.service.review(ready.id, ACCOUNT, ready.review.commitment); await expect(s.service.begin(ready.id, ACCOUNT, s.signer.owner)).rejects.toThrow(USED);
    expect(new Set(s.chain.posted)).toEqual(new Set([sent.raw]));
    expect((await s.service.simulate(ACCOUNT, s.request({ handoffId: OTHER_HANDOFF }))).review.handoffId).toBe(OTHER_HANDOFF);
  });
});
