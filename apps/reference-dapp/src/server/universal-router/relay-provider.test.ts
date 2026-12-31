// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { Ajv } from 'ajv';
import { describe, expect, it, vi } from 'vitest';
import { encodeRelayDepositNative, relayOrderId, RELAY_EVM_DEPOSITORY, type RelayOrderData } from '@defi-workflow-engine/reference-compiler';
import { compareUniversalRoutes, UNIVERSAL_NETWORKS, universalRouteCommitment, type UniversalNetworkKey, type UniversalToken } from '@defi-workflow-engine/workflow-contracts';
import { nativeDestinationRefund } from '../../domain/financial-observation.ts';
import { createUniversalDiscovery } from './discovery.ts';
import { createRelayProvider, normalizeRelayQuote, normalizeRelayStatus, relayQuoteBody, relayQuoteRefusal, relayRefusal, type UniversalQuoteRequest } from './relay-provider.ts';
import { relayQuoteV3 } from './universal.test-harness.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = any;
/** Live Relay quotes recorded read-only on 2026-10-25 (random addresses, Relay's default 200 bps slippage). */
const recordedV2 = (name: string): { request: Record<string, string | number>; response: Raw } => JSON.parse(readFileSync(new URL(`../testdata/universal/relay-${name}.json`, import.meta.url), 'utf8'));
/** The same answers as `/quote/v3` gives them (`relayQuoteV3`): the keyless `/quote/v2` they were recorded from is retired on 2027-02-23. */
const fixture = (name: string): { request: Record<string, string | number>; response: Raw } => { const { request, response } = recordedV2(name); return { request, response: relayQuoteV3(response) }; };
const TOKENS: Record<string, Omit<UniversalToken, 'chainId'>> = {
  '0x82af49447d8a07e3bd95bd0d56f35241523fbab1': { kind: 'TOKEN', address: '0x82af49447d8a07e3bd95bd0d56f35241523fbab1', decimals: 18, symbol: 'WETH' },
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { kind: 'TOKEN', address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6, symbol: 'USDC' },
  '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': { kind: 'TOKEN', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6, symbol: 'USDC' },
  '0xaf88d065e77c8cc2239327c5edb3a432268e5831': { kind: 'TOKEN', address: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', decimals: 6, symbol: 'USDC' },
  '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': { kind: 'TOKEN', address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', decimals: 6, symbol: 'USDC' },
  '0x5fc5360d0400a0fd4f2af552add042d716f1d168': { kind: 'TOKEN', address: '0x5fc5360d0400a0fd4f2af552add042d716f1d168', decimals: 6, symbol: 'USDG' },
  '0x4200000000000000000000000000000000000006': { kind: 'TOKEN', address: '0x4200000000000000000000000000000000000006', decimals: 18, symbol: 'WETH' },
};
const KEY: Record<number, UniversalNetworkKey> = { 792703809: 'solana', 8453: 'base', 42161: 'arbitrum-one', 1: 'ethereum', 4663: 'robinhood', 8253038: 'bitcoin' };
const token = (key: UniversalNetworkKey, currency: string): UniversalToken => {
  const network = UNIVERSAL_NETWORKS[key];
  if (currency === '0x0000000000000000000000000000000000000000' || currency === '11111111111111111111111111111111' || currency === 'bc1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqmql8k8')
    return { chainId: network.chain, kind: 'NATIVE', address: null, decimals: network.native.decimals, symbol: network.native.symbol };
  return { chainId: network.chain, ...TOKENS[currency]! };
};
function requestOf(name: string, patch: Partial<UniversalQuoteRequest> = {}): { raw: Raw; request: UniversalQuoteRequest } {
  const f = fixture(name), src = KEY[f.request.originChainId as number]!, dst = KEY[f.request.destinationChainId as number]!;
  const deadline = f.response.protocol.v2.orderData.output.deadline as number;
  return { raw: f.response, request: { source: UNIVERSAL_NETWORKS[src], destination: UNIVERSAL_NETWORKS[dst], inputToken: token(src, String(f.request.originCurrency)),
    outputToken: token(dst, String(f.request.destinationCurrency)), amount: String(f.request.amount), owner: String(f.request.user), recipient: String(f.request.recipient),
    slippageBps: 200, nowMs: (deadline - 7 * 86_400 + 30) * 1000, reviewTtlSeconds: 120,
    inputTokenProgram: src === 'solana' && String(f.request.originCurrency) !== '11111111111111111111111111111111' ? 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' : null, ...patch } };
}
const NAMES = ['sol-base', 'base-sol', 'rh-sol', 'arb-rh-eth', 'eth-sol-native', 'arb-sol', 'sol-arb-native'];
const vmOf = (slug: string) => slug === 'solana' ? 'solana-vm' as const : 'ethereum-vm' as const;
const clone = <T,>(value: T): T => structuredClone(value);
const rehash = (raw: Raw, change: (o: RelayOrderData) => void) => {
  change(raw.protocol.v2.orderData); raw.protocol.v2.orderId = relayOrderId(raw.protocol.v2.orderData, vmOf);
};

describe('BUILD-CROSSCHAIN-UNIVERSAL-001 Relay adapter (recorded live quotes)', () => {
  // KAN-161. Complete public answers for the ticket's amount (0.00004), synthetic owner, 2026-12-30.
  const NATIVE = '0x' + '0'.repeat(40), AT_50 = { slippageBps: 50 };
  it.each([['eth', null], ['weth', { token: '0x4200000000000000000000000000000000000006', amount: '40000000000000' }]] as const)(
    'KAN-161: the live %s → Arbitrum WETH order is executable; its destination refund alternative is that network\'s native ETH, to the same owner', async (input, unwrap) => {
      const { raw, request } = requestOf(`base-arb-${input}-weth-20261230`, AT_50), refunds = raw.protocol.v2.orderData.inputs[0].refunds;
      expect(refunds.map((r: Raw) => [r.chainId, r.recipient, r.currency])).toEqual([['base', request.owner, NATIVE], ['arbitrum', request.owner, NATIVE]]);
      const route = normalizeRelayQuote(clone(raw), request);
      expect(route).toMatchObject({ outputToken: { kind: 'TOKEN', address: request.outputToken.address }, recipient: request.owner, refundAddress: request.owner, inputAmount: '40000000000000',
        order: { refunds: [{ chainId: 'base', recipient: request.owner, currency: NATIVE }, { chainId: 'arbitrum', recipient: request.owner, currency: NATIVE }] } });
      expect(BigInt(route.minimumOutput)).toBeGreaterThan(15_000_000_000_000n); // covers the ticket's Aave deposit
      expect(route.source).toEqual({ ecosystem: 'EVM', chainId: 'eip155:8453', approval: null, ...unwrap ? { unwrap } : {},
        deposit: { to: RELAY_EVM_DEPOSITORY, data: encodeRelayDepositNative(request.owner, route.order.orderId), value: '40000000000000' } });
      expect(nativeDestinationRefund(route)).toBe(true);
      const discovery = createUniversalDiscovery({ now: () => new Date(request.nowMs), http: { post: async () => clone(raw), get: async () => { throw new Error(); } } });
      const result = await discovery.discover(request, ['relay']);
      expect(result).toMatchObject({ recommended: 0, candidates: [{ provider: 'relay', status: 'EXECUTABLE', executableBy: 'UNIVERSAL_ROUTER', minimumOutput: route.minimumOutput }] });
    });
  it('KAN-161: nothing else about the refund is relaxed — owner, network, any other currency, or a native refund of an output that is not the pinned WETH', () => {
    const name = 'base-arb-eth-weth-20261230', stranger = '0x' + '7'.repeat(40);
    const refund = (index: number, patch: Record<string, string>) => (raw: Raw) => rehash(raw, o => { Object.assign((o.inputs[0]!.refunds as Raw)[index], patch); });
    const refused = (change: (raw: Raw) => void) => { const { raw, request } = requestOf(name, AT_50); change(raw); return () => normalizeRelayQuote(raw, request); };
    for (const change of [refund(1, { recipient: stranger }), refund(0, { recipient: stranger }), refund(1, { chainId: 'ethereum' }), refund(1, { currency: '0xaf88d065e77c8cc2239327c5edb3a432268e5831' }),
      refund(0, { currency: '0x4200000000000000000000000000000000000006' })]) expect(refused(change)).toThrow('RELAY_ORDER_REFUND_RECIPIENT_UNEXPECTED');
    // An order delivering USDC never refunds in native ETH on the destination (its own currency is still required there).
    const usdc = requestOf('base-arb-weth');
    refund(1, { currency: NATIVE })(usdc.raw);
    expect(() => normalizeRelayQuote(usdc.raw, usdc.request)).toThrow('RELAY_ORDER_REFUND_RECIPIENT_UNEXPECTED');
    // Between Review and signing, a fresh quote refunding in another currency is a material change.
    const { raw, request } = requestOf(name, AT_50), reviewed = normalizeRelayQuote(clone(raw), request);
    refund(1, { currency: request.outputToken.address! })(raw);
    raw.steps[0].data.data = encodeRelayDepositNative(request.owner, raw.protocol.v2.orderId);
    expect(compareUniversalRoutes(reviewed, normalizeRelayQuote(raw, request), 'REQUOTE')).toContain('REFUND_ADDRESS_CHANGED');
  });
  it.each(NAMES)('normalizes the live %s quote into a verified universal route', name => {
    const { raw, request } = requestOf(name), route = normalizeRelayQuote(raw, request);
    const order = raw.protocol.v2.orderData.output.payments[0];
    expect(route).toMatchObject({ provider: 'relay', protocol: 'relay-depository', inputAmount: request.amount, expectedOutput: order.expectedAmount,
      minimumOutput: order.minimumAmount, depositor: request.source.ecosystem === 'EVM' ? request.owner.toLowerCase() : request.owner,
      order: { kind: 'RELAY_V2', orderId: raw.protocol.v2.orderId }, destination: { additionalAuthorization: 'NONE' }, quote: { id: raw.requestId } });
    expect(route.fees.find(f => f.kind === 'SOURCE_NETWORK_FEE')).toMatchObject({ included: false, token: 'native', chainId: request.source.chain });
    expect(route.fees.filter(f => f.included).map(f => f.label).every(label => ['Relay platform fee', 'Relay execution cost', 'Relay swap cost'].includes(label))).toBe(true);
    expect(universalRouteCommitment(route)).toMatch(/^0x[0-9a-f]{64}$/);
    expect(Date.parse(route.quote.expiresAt) - request.nowMs).toBe(120_000);
  });
  it('EVM token routes carry FloFi\'s own exact approval to the Depository; native routes carry no approval and value = amount', () => {
    const token = normalizeRelayQuote(...Object.values(requestOf('base-sol')) as [Raw, UniversalQuoteRequest]);
    expect(token.source).toMatchObject({ ecosystem: 'EVM', approval: { spender: RELAY_EVM_DEPOSITORY, amount: '20000000' }, deposit: { to: RELAY_EVM_DEPOSITORY, value: '0' } });
    const native = normalizeRelayQuote(...Object.values(requestOf('arb-rh-eth')) as [Raw, UniversalQuoteRequest]);
    expect(native.source).toMatchObject({ ecosystem: 'EVM', approval: null, deposit: { value: '10000000000000000' } });
  });
  it('a cross-asset route keeps both assets (Base USDC → Solana SOL is quoted as Ethereum USDC → SOL here)', () => {
    const route = normalizeRelayQuote(...Object.values(requestOf('eth-sol-native')) as [Raw, UniversalQuoteRequest]);
    expect([route.inputToken.symbol, route.outputToken.kind, route.outputToken.decimals]).toEqual(['USDC', 'NATIVE', 9]);
  });
  it('sends FloFi\'s slippage, refunds to the owner and no app fee or deposit-address flow', () => {
    expect(relayQuoteBody(requestOf('sol-base', { slippageBps: 50 }).request)).toEqual({ user: 'qwjYpMzHkNQ6rNuMWaLshaxouXKLAmEDvRcgHLiQMwJ',
      recipient: '0x639b2563d7b015df363568bef260034eea9c274f', originChainId: 792703809, destinationChainId: 8453, originCurrency: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      destinationCurrency: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', amount: '20000000', tradeType: 'EXACT_INPUT', refundTo: 'qwjYpMzHkNQ6rNuMWaLshaxouXKLAmEDvRcgHLiQMwJ',
      slippageTolerance: '50', useDepositAddress: false, includeProtocolData: true });
  });
});

describe('N — tampered or mismatched quotes are refused before Review', () => {
  const refuse = (name: string, mutate: (raw: Raw, request: UniversalQuoteRequest) => [Raw, UniversalQuoteRequest] | void, code: string, patch: Partial<UniversalQuoteRequest> = {}) => {
    const { raw, request } = requestOf(name, patch), r = clone(raw), out = mutate(r, request) ?? [r, request];
    expect(() => normalizeRelayQuote(out[0], out[1])).toThrow(code);
  };
  it('wrong chain or wrong recipient', () => {
    refuse('base-sol', () => undefined, 'RELAY_PAYMENT_MISMATCH', { source: UNIVERSAL_NETWORKS['arbitrum-one'] });
    refuse('base-sol', () => undefined, 'RELAY_ORDER_RECIPIENT_MISMATCH', { recipient: 'HjcWJor6kDs1WtUp9CqaxiC3pq3pZyToQU7rPU5kbbqi' });
    refuse('sol-base', raw => rehash(raw, o => { (o.output.payments[0] as { recipient: string }).recipient = '0x' + '9'.repeat(40); }), 'RELAY_ORDER_RECIPIENT_MISMATCH');
  });
  it('a modified quote (order changed under the old id, or the summary disagreeing with the order)', () => {
    refuse('sol-base', raw => { raw.protocol.v2.orderData.output.payments[0].minimumAmount = '1'; }, 'RELAY_ORDER_ID_MISMATCH');
    refuse('sol-base', raw => { raw.details.currencyOut.minimumAmount = '19974198'; }, 'RELAY_OUTPUT_MISMATCH');
    refuse('sol-base', raw => { raw.details.currencyIn.currency.decimals = 9; }, 'RELAY_INPUT_MISMATCH');
  });
  it('changed calldata, an unexpected spender or an extra step', () => {
    refuse('base-sol', raw => { raw.steps[1].data.data = raw.steps[1].data.data.slice(0, -2) + '00'; }, 'RELAY_TRANSACTION_MISMATCH');
    refuse('base-sol', raw => { raw.steps[0].data.data = '0x095ea7b3' + '0'.repeat(24) + '7'.repeat(40) + raw.steps[0].data.data.slice(74); }, 'RELAY_TRANSACTION_MISMATCH');
    refuse('base-sol', raw => { raw.steps[1].data.to = '0x' + '7'.repeat(40); }, 'RELAY_TRANSACTION_MISMATCH');
    refuse('arb-rh-eth', raw => { raw.steps[0].data.value = '1'; }, 'RELAY_TRANSACTION_MISMATCH');
    refuse('base-sol', raw => { raw.steps.push({ ...raw.steps[1], id: 'swap' }); }, 'RELAY_STEPS_UNSUPPORTED');
    refuse('sol-base', raw => { raw.steps[0].data.instructions[0].keys[5].pubkey = 'G5na5MqdhnEdMkgkN5RhUnwqGe8sYAuJpUhXWAFxsDFm'; }, 'RELAY_TRANSACTION_MISMATCH');
    refuse('sol-base', raw => { raw.steps[0].data.instructions.push(raw.steps[0].data.instructions[0]); }, 'RELAY_TRANSACTION_MISMATCH');
  });
  it('an invalid minimum output, an app fee or order fees', () => {
    refuse('sol-base', () => undefined, 'RELAY_ORDER_MINIMUM_BELOW_SLIPPAGE', { slippageBps: 100 });
    refuse('sol-base', raw => { raw.fees.app.amount = '5'; }, 'RELAY_APP_FEE_UNEXPECTED');
    refuse('sol-base', raw => rehash(raw, o => { (o as unknown as { fees: unknown[] }).fees = [{ recipientChainId: 'base', recipient: '0x' + '7'.repeat(40), currencyChainId: 'base',
      currency: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', amount: '1' }]; }), 'RELAY_ORDER_FEES_UNEXPECTED');
  });
  it('BUILD-FLOFI-MAINNET-EXEC-002: a wrapped-native input (Base WETH → Arbitrum One USDC, live 2026-11-13) is paid by FloFi itself: the owner\'s unwrap, then the exact native deposit', () => {
    const { raw, request } = requestOf('base-arb-weth'), payment = raw.protocol.v2.paymentDetails;
    // The exact divergence production logged as RELAY_PAYMENT_MISMATCH: chain, Depository and amount agree; only the currency is the native asset,
    // and the "deposit" is a multicall on Relay's approval proxy (unwrap, then depositNative through Relay's router), not FloFi's token deposit.
    expect(request.inputToken).toMatchObject({ kind: 'TOKEN', symbol: 'WETH' });
    expect(payment).toEqual({ chainId: 'base', depository: RELAY_EVM_DEPOSITORY, currency: '0x0000000000000000000000000000000000000000', amount: request.amount });
    expect(raw.protocol.v2.orderData.inputs[0].payment.currency).toBe('0x0000000000000000000000000000000000000000');
    expect(raw.steps.map((s: Raw) => [s.id, s.data.to])).toEqual([['approve', '0x4200000000000000000000000000000000000006'],
      ['deposit', '0x5567954cd026cebfe486062cb75848e0f1c12e58']]);
    // The verified native order is paid without Relay's proxy or router: WETH stays the owner's asset in the route; the source unwraps exactly the
    // amount on the pinned WETH9 and deposits exactly that native value for this order id into the Depository (rebuilt by FloFi).
    const route = normalizeRelayQuote(clone(raw), request), orderId = raw.protocol.v2.orderId.toLowerCase();
    expect(route.inputToken).toMatchObject({ kind: 'TOKEN', address: '0x4200000000000000000000000000000000000006', symbol: 'WETH' });
    expect(route.source).toEqual({ ecosystem: 'EVM', chainId: 'eip155:8453', approval: null, unwrap: { token: '0x4200000000000000000000000000000000000006', amount: request.amount },
      deposit: { to: RELAY_EVM_DEPOSITORY, data: encodeRelayDepositNative(request.owner.toLowerCase(), orderId), value: request.amount } });
    expect(route.steps.map(step => [step.kind, step.fromToken, step.toToken])).toEqual([['SOURCE_UNWRAP', '0x4200000000000000000000000000000000000006', 'native'],
      ['BRIDGE', 'native', '0xaf88d065e77c8cc2239327c5edb3a432268e5831']]);
    expect(route.order.orderId).toBe(orderId);
    expect(universalRouteCommitment(route)).toMatch(/^0x[0-9a-f]{64}$/);
    // Read as the native order it is, the router's steps are still refused: no reading of this answer becomes an executable route.
    const native = { ...request, inputToken: { chainId: request.source.chain, kind: 'NATIVE' as const, address: null, decimals: 18, symbol: 'ETH' } };
    expect(() => normalizeRelayQuote(clone(raw), native)).toThrow(/^RELAY_(?:INPUT_MISMATCH|STEPS_UNSUPPORTED)$/);
    // Only that exact shape is paid so: a native payment on another chain, to another Depository or for another amount is a mismatch.
    refuse('base-arb-weth', raw => { raw.protocol.v2.paymentDetails.amount = '899999999999999'; }, 'RELAY_PAYMENT_MISMATCH');
    refuse('base-arb-weth', raw => { raw.protocol.v2.paymentDetails.depository = '0x' + '7'.repeat(40); }, 'RELAY_PAYMENT_MISMATCH');
    refuse('base-arb-weth', raw => { raw.protocol.v2.paymentDetails.chainId = 'arbitrum'; }, 'RELAY_PAYMENT_MISMATCH');
    // Only the network's pinned WETH is named so: another token (here Base USDC) answered with a native payment stays a mismatch.
    refuse('base-sol', raw => { raw.protocol.v2.paymentDetails.currency = '0x0000000000000000000000000000000000000000'; }, 'RELAY_PAYMENT_MISMATCH');
    // Every other payment divergence keeps the generic code: a token answered with another token, another Depository, another amount, another chain.
    refuse('base-sol', raw => { raw.protocol.v2.paymentDetails.currency = '0x' + '7'.repeat(40); }, 'RELAY_PAYMENT_MISMATCH');
    refuse('base-sol', raw => { raw.protocol.v2.paymentDetails.depository = '0x' + '7'.repeat(40); }, 'RELAY_PAYMENT_MISMATCH');
    refuse('base-sol', raw => { raw.protocol.v2.paymentDetails.amount = '19999999'; }, 'RELAY_PAYMENT_MISMATCH');
    refuse('base-sol', raw => { raw.protocol.v2.paymentDetails.chainId = 'arbitrum'; }, 'RELAY_PAYMENT_MISMATCH');
    // A native input answered as native stays the verified native route (arb-rh-eth above); a native payment is only refused for a TOKEN request.
    expect(normalizeRelayQuote(...Object.values(requestOf('arb-rh-eth')) as [Raw, UniversalQuoteRequest]).inputToken.kind).toBe('NATIVE');
  });
  it('maps Relay refusals to stable codes', () => {
    expect(relayRefusal('Insufficient liquidity for this route')).toBe('RELAY_INSUFFICIENT_LIQUIDITY');
    expect(relayRefusal('Amount is too low')).toBe('RELAY_AMOUNT_TOO_LOW');
    expect(() => normalizeRelayQuote({ __httpStatus: 400, __body: { message: 'No routes found' } }, requestOf('sol-base').request)).toThrow('RELAY_NO_ROUTE');
  });
});

describe('Relay status is a hint', () => {
  it('maps the live status shapes', () => {
    expect(normalizeRelayStatus({ status: 'success', inTxHashes: ['0xBBA1d02a894953c42241a7d4aebb84580f0b74f8ef88424c32bb7368328016c7'],
      txHashes: ['0x1a6a791ff66eb365f4d2ec1ec04f866a1cd363f3b0630a66d9d6c3e44b2ca0e0'], failReason: 'N/A' })).toMatchObject({ status: 'FILLED',
      sourceTxHashes: ['0xbba1d02a894953c42241a7d4aebb84580f0b74f8ef88424c32bb7368328016c7'], destinationTxHashes: ['0x1a6a791ff66eb365f4d2ec1ec04f866a1cd363f3b0630a66d9d6c3e44b2ca0e0'],
      refundTxHashes: [], failReason: null });
    expect(normalizeRelayStatus({ status: 'refund', txHashes: ['asu6iZbXnGKdy8tSB5wuH9gix4jBjjWcBz1AQ5t2ksRHPfh9tNtTJt8CQRvFEqisfbkZURJCsFMs12AtjDq5XMn'],
      failReason: 'EXECUTION_REVERTED' })).toMatchObject({ status: 'REFUNDED', destinationTxHashes: [], failReason: 'EXECUTION_REVERTED' });
    expect(normalizeRelayStatus({ status: 'waiting' }).status).toBe('WAITING');
    expect(normalizeRelayStatus({ __httpStatus: 404, __body: {} }).status).toBe('NOT_FOUND');
    // BUILD-BITCOIN-WALLET-002: Relay's intermediate deposit state is pending; a refund failure reason is kept only on a failure report.
    expect(normalizeRelayStatus({ status: 'depositing' }).status).toBe('PENDING');
    expect(normalizeRelayStatus({ status: 'failure', failReason: 'DEPOSITED_AMOUNT_TOO_LOW_TO_FILL', refundFailReason: 'AMOUNT_TOO_LOW_TO_REFUND' }))
      .toMatchObject({ status: 'FAILED', failReason: 'DEPOSITED_AMOUNT_TOO_LOW_TO_FILL', refundFailReason: 'AMOUNT_TOO_LOW_TO_REFUND' });
    expect(normalizeRelayStatus({ status: 'failure', refundFailReason: 'NONE' })).not.toHaveProperty('refundFailReason');
    expect(normalizeRelayStatus({ status: 'failure', refundFailReason: 'not a code' })).not.toHaveProperty('refundFailReason');
    expect(normalizeRelayStatus({ status: 'pending', refundFailReason: 'AMOUNT_TOO_LOW_TO_REFUND' })).not.toHaveProperty('refundFailReason');
  });
});

/** BTC-NATIVE-001: live Relay quotes to Bitcoin Mainnet recorded read-only on 2026-11-30 (sha256-derived quote subjects; one per address type). */
const BITCOIN_QUOTES = ['base-btc-p2wpkh', 'arb-eth-btc-p2wsh', 'eth-usdc-btc-p2tr', 'rh-eth-btc-p2pkh', 'base-eth-btc-p2sh', 'sol-usdc-btc'] as const;
describe('BTC-NATIVE-001 Relay adapter: native BTC on Bitcoin Mainnet (recorded live quotes)', () => {
  it.each(BITCOIN_QUOTES)('normalizes the live %s quote: native BTC, 8 decimals, the exact Bitcoin recipient, FloFi-built source transaction', name => {
    const { raw, request } = requestOf(name, { slippageBps: 100 }), route = normalizeRelayQuote(raw, request);
    const order = raw.protocol.v2.orderData.output.payments[0];
    expect(route).toMatchObject({ destinationChain: UNIVERSAL_NETWORKS.bitcoin.chain, outputToken: { kind: 'NATIVE', address: null, decimals: 8, symbol: 'BTC' },
      recipient: request.recipient, expectedOutput: order.expectedAmount, minimumOutput: order.minimumAmount, steps: [{ kind: 'BRIDGE', toToken: 'native' }] });
    expect(route.source.ecosystem).toBe(request.source.ecosystem);
    expect(route.fees.every(f => f.chainId === request.source.chain)).toBe(true);
  });
  it('refuses a Bitcoin order that pays another address, adds a destination call or carries extra data', () => {
    for (const change of [(raw: Raw) => { raw.protocol.v2.orderData.output.payments[0].recipient = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'; },
      (raw: Raw) => { raw.protocol.v2.orderData.output.calls = ['0x00']; }, (raw: Raw) => { raw.protocol.v2.orderData.output.extraData = '0x01'; }]) {
      const { raw, request } = requestOf('base-btc-p2wpkh', { slippageBps: 100 }), tampered = clone(raw);
      change(tampered);
      tampered.protocol.v2.orderId = relayOrderId(tampered.protocol.v2.orderData, slug => slug === 'solana' ? 'solana-vm' : slug === 'bitcoin' ? 'bitcoin-vm' : 'ethereum-vm');
      expect(() => normalizeRelayQuote(tampered, request)).toThrow(/^RELAY_ORDER_/);
    }
  });
  it('a route the provider disabled (live: native SOL → BTC, 2026-11-30) is "no route", never a generic refusal', () => {
    expect(relayRefusal('Route from Solana (792703809) 11111111111111111111111111111111 to Bitcoin (8253038) bc1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqmql8k8 is disabled')).toBe('RELAY_NO_ROUTE');
  });
  it('keeps Bitcoin txids from the status endpoint (64 hex digits, no prefix) as delivery candidates', () => {
    const hint = normalizeRelayStatus({ status: 'success', inTxHashes: ['0x' + 'ab'.repeat(32)], txHashes: ['E0C817E14FCAF218FDBD1D6AA18B8E0D8EF3470B6202452549BCA6C804F73A7E'] });
    expect(hint).toMatchObject({ status: 'FILLED', destinationTxHashes: ['e0c817e14fcaf218fdbd1d6aa18b8e0d8ef3470b6202452549bca6c804f73a7e'] });
  });
});

/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-003 (P04): what FloFi sends and reads, held against Relay's own published schema of `/quote/v3` and `/intents/status/v3` (read on 2026-12-31). `/quote/v2` lowers its limits on
 * 2027-01-09 and ends on 2027-02-23.
 */
describe('Relay quote v3', () => {
  const official = JSON.parse(readFileSync(new URL('../testdata/universal/relay-openapi-v3-20261231.json', import.meta.url), 'utf8')) as { quoteV3: { request: object; response: object }; statusV3: { response: object } };
  const ajv = new Ajv({ strict: false, allErrors: true, coerceTypes: false }), check = { request: ajv.compile(official.quoteV3.request), quote: ajv.compile(official.quoteV3.response), status: ajv.compile(official.statusV3.response) };
  const valid = (kind: keyof typeof check, value: unknown) => { const ok = check[kind](value); return ok ? [] : check[kind].errors!.map(e => `${e.instancePath} ${e.message}`); };
  const ALL = [...NAMES, 'base-arb-weth', 'base-arb-eth-weth-20261230', 'base-arb-weth-weth-20261230', ...BITCOIN_QUOTES];
  const at = (name: string) => requestOf(name, (BITCOIN_QUOTES as readonly string[]).includes(name) ? { slippageBps: 100 } : name.endsWith('20261230') ? { slippageBps: 50 } : {});
  const route = (name: string, change: (raw: Raw) => void = () => undefined) => { const { raw, request } = at(name), next = clone(raw); change(next); return normalizeRelayQuote(next, request); };
  const costs = (r: ReturnType<typeof normalizeRelayQuote>) => r.fees.map(f => [f.kind, f.label, f.amount, f.included]);

  it.each(ALL)('%s: the body FloFi sends and the answer it reads are Relay\'s own', name => {
    const { raw, request } = at(name);
    expect(valid('request', relayQuoteBody(request))).toEqual([]); expect(valid('request', relayQuoteBody(request, true))).toEqual([]); expect(valid('quote', raw)).toEqual([]);
    expect(normalizeRelayQuote(clone(raw), request).order.orderId).toBe(raw.protocol.v2.orderId);
  });
  it('the schema is a real check: what v3 took out of the request, and the v2 answer, do not pass it', () => {
    const { request } = at('sol-base');
    for (const removed of ['useExternalLiquidity', 'useFallbacks', 'protocolVersion', 'useRebalancer', 'userOperationGasOverhead', 'source']) expect(valid('request', { ...relayQuoteBody(request), [removed]: true })).not.toEqual([]);
    expect(valid('quote', recordedV2('sol-base').response)).not.toEqual([]);
  });
  it('the retired v2 answer is refused, never read halfway: neither its steps nor its fees', () => {
    for (const name of ALL) expect(() => normalizeRelayQuote(recordedV2(name).response, at(name).request)).toThrow(/^RELAY_(?:STEPS_UNSUPPORTED|FEES_INVALID)$/);
  });
  it('asks once, at /quote/v3, with the key in its header and nowhere else; a refusal is said and not asked again', async () => {
    const { raw, request } = at('sol-base'), post = vi.fn<(...input: unknown[]) => Promise<unknown>>(async () => clone(raw)), get = vi.fn<(...input: unknown[]) => Promise<unknown>>(async () => ({ status: 'waiting' })), relay = createRelayProvider({ http: { post, get }, apiKey: 'relay-key' });
    const quoted = await relay.quote(request); expect(post.mock.calls).toEqual([['https://api.relay.link/quote/v3', relayQuoteBody(request), { 'x-api-key': 'relay-key' }]]); expect(JSON.stringify([quoted, relayQuoteBody(request)])).not.toContain('relay-key');
    await relay.status(quoted); expect(get.mock.calls).toEqual([[`https://api.relay.link/intents/status/v3?requestId=${raw.requestId}`, { 'x-api-key': 'relay-key' }]]);
    for (const [answer, code] of [[{ __httpStatus: 401, __body: { message: 'Unauthorized: Check API Key or API session', errorCode: 'UNAUTHORIZED_QUOTE' } }, 'RELAY_HTTP_401'], [{ __httpStatus: 503, __body: { errorCode: 'SERVICE_UNAVAILABLE' } }, 'RELAY_HTTP_503'],
      [{ __httpStatus: 400, __body: { message: 'Amount is too low', errorCode: 'AMOUNT_TOO_LOW' } }, 'RELAY_AMOUNT_TOO_LOW']] as const) {
      post.mockClear(); post.mockResolvedValueOnce(answer); await expect(relay.quote(request)).rejects.toThrow(code); expect(post).toHaveBeenCalledTimes(1);
    }
    post.mockClear(); post.mockRejectedValueOnce(new Error('UNIVERSAL_PROVIDER_RATE_LIMITED')); await expect(relay.quote(request)).rejects.toThrow('UNIVERSAL_PROVIDER_RATE_LIMITED'); expect(post).toHaveBeenCalledTimes(1);
  });
  it('reads a refusal by its code: no route, an address, a limit, or an outage that says nothing about the route', () => {
    const code = (errorCode: string, message = '') => relayQuoteRefusal({ status: 400, errorCode, message });
    for (const none of ['NO_QUOTES', 'NO_SWAP_ROUTES_FOUND', 'NO_INTERNAL_SWAP_ROUTES_FOUND', 'UNSUPPORTED_ROUTE', 'UNSUPPORTED_CURRENCY', 'UNSUPPORTED_CHAIN', 'CHAIN_DISABLED']) expect(code(none)).toBe('RELAY_NO_ROUTE');
    for (const away of ['ROUTE_TEMPORARILY_RESTRICTED', 'REQUEST_TIMED_OUT', 'RPC_HTTP_ERROR', 'PRICE_FETCH_FAILED']) expect(code(away, 'No routes found')).toBe('RELAY_UNAVAILABLE');
    expect([code('INSUFFICIENT_LIQUIDITY'), code('AMOUNT_TOO_HIGH'), code('INSUFFICIENT_FUNDS'), code('INVALID_RECIPIENT'), code('SANCTIONED_WALLET_ADDRESS')]).toEqual(['RELAY_INSUFFICIENT_LIQUIDITY', 'RELAY_AMOUNT_TOO_HIGH', 'RELAY_INSUFFICIENT_FUNDS', 'RELAY_ADDRESS_REFUSED', 'RELAY_ADDRESS_REFUSED']);
    expect(code('A_CODE_OF_TOMORROW', 'Insufficient liquidity')).toBe('RELAY_INSUFFICIENT_LIQUIDITY'); expect(code('toString')).toBe('RELAY_QUOTE_REFUSED');
  });
  it('itemizes every cost the quote already holds, and the origin gas apart; what is no cost, or not known, has no line', () => {
    expect(costs(route('base-eth-btc-p2sh'))).toEqual([['RELAYER_SERVICE', 'Relay platform fee', '19009706116364', true], ['RELAYER_DESTINATION_GAS', 'Relay execution cost', '269917812241496', true],
      ['SOURCE_NETWORK_FEE', 'Base network fee (estimate)', '290495679256', false], ['BRIDGE_OTHER', 'Relay swap cost', '7916090877148', true]]);
    // Swapped USDC into BTC, Relay gave 0.06 dollars back: no cost.
    expect(at('base-btc-p2wpkh').raw.fees.swap.usd).toBe('0.061871'); expect(costs(route('base-btc-p2wpkh')).map(([kind]) => kind)).toEqual(['RELAYER_SERVICE', 'RELAYER_DESTINATION_GAS', 'SOURCE_NETWORK_FEE']);
    const cost = (change: (raw: Raw) => void) => costs(route('base-eth-btc-p2sh', change)).map(([kind]) => kind);
    expect(cost(raw => { raw.fees.swap = { usd: null, amount: null, amountFormatted: null }; delete raw.originGas; })).toEqual(['RELAYER_SERVICE', 'RELAYER_DESTINATION_GAS']);
    expect(costs(route('base-eth-btc-p2sh', raw => { raw.fees.swap = { usd: null, amount: '-5', amountFormatted: '-5' }; })).find(([kind]) => kind === 'BRIDGE_OTHER')).toEqual(['BRIDGE_OTHER', 'Relay swap cost', '5', true]);
    const refuse = (change: (raw: Raw) => void, code: string) => expect(() => route('sol-base', change)).toThrow(code);
    refuse(raw => { raw.fees.app = { usd: '-0.1', amount: null, amountFormatted: null }; }, 'RELAY_APP_FEE_UNEXPECTED'); refuse(raw => { delete raw.fees.platform; }, 'RELAY_FEES_INVALID'); for (const key of ['platform', 'execution']) refuse(raw => { raw.fees[key] = { usd: '-0.5', amount: null, amountFormatted: null }; }, 'RELAY_FEES_INVALID'); refuse(raw => { delete raw.fees.app; }, 'RELAY_FEES_INVALID');
    refuse(raw => { raw.fees.execution.amount = '1.5'; }, 'RELAY_FEES_INVALID'); refuse(raw => { raw.fees.currency.chainId = 10; }, 'RELAY_FEE_ASSET_UNSUPPORTED'); refuse(raw => { raw.originGas.currency = raw.fees.currency; }, 'RELAY_FEES_INVALID');
  });
  it('a Review and a run made from a v2 quote stay what they were: readable, and the same bridge as a v3 quote of it', () => {
    // As FloFi normalized it before: two lines, under the names of then.
    const fresh = route('base-sol'), before = { ...fresh, fees: fresh.fees.filter(f => f.kind !== 'BRIDGE_OTHER').map(f => ({ ...f, label: f.kind === 'RELAYER_SERVICE' ? 'Relay service fee' : f.kind === 'RELAYER_DESTINATION_GAS' ? 'Relay destination network fee' : f.label })) };
    expect(universalRouteCommitment(before)).toMatch(/^0x[0-9a-f]{64}$/); expect(compareUniversalRoutes(before, fresh, 'REQUOTE')).toEqual([]);
    // Into Bitcoin no fee may grow. The swap cost, which v2 did not itemize and a quote can turn from a gain into a cost, is judged by the output it is in.
    const swapped = route('base-eth-btc-p2sh'), v2 = { ...swapped, fees: swapped.fees.filter(f => f.kind !== 'BRIDGE_OTHER') }; expect(swapped.fees).toHaveLength(v2.fees.length + 1); expect(compareUniversalRoutes(v2, swapped, 'REQUOTE')).toEqual([]);
    expect(compareUniversalRoutes(route('base-btc-p2wpkh'), route('base-btc-p2wpkh', raw => { raw.fees.swap = { usd: '-0.01', amount: '10000', amountFormatted: '0.01' }; }), 'REQUOTE')).toEqual([]);
    expect(compareUniversalRoutes(swapped, route('base-eth-btc-p2sh', raw => { raw.fees.platform.amount = String(BigInt(raw.fees.platform.amount) + 1n); }), 'REQUOTE')).toEqual(['FEES_OUT_OF_BOUNDS']);
    expect(compareUniversalRoutes(swapped, { ...swapped, minimumOutput: (BigInt(swapped.minimumOutput) - 1n).toString() }, 'REQUOTE')).toContain('MINIMUM_OUTPUT_DECREASED');
  });
  it('reads the published status shape', () => {
    for (const status of ['refund', 'waiting', 'depositing', 'failure', 'pending', 'submitted', 'success']) { const answer = { status, inTxHashes: ['0x' + 'ab'.repeat(32)], txHashes: ['0x' + 'cd'.repeat(32)], updatedAt: 1, originChainId: 8453, destinationChainId: 42161 }; expect(valid('status', answer)).toEqual([]); expect(normalizeRelayStatus(answer).status).not.toBe('UNKNOWN'); }
  });
});
