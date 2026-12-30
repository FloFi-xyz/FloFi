// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { encodeRelayDepositNative, relayOrderId, RELAY_EVM_DEPOSITORY, type RelayOrderData } from '@defi-workflow-engine/reference-compiler';
import { compareUniversalRoutes, UNIVERSAL_NETWORKS, universalRouteCommitment, type UniversalNetworkKey, type UniversalToken } from '@defi-workflow-engine/workflow-contracts';
import { nativeDestinationRefund } from '../../domain/financial-observation.ts';
import { createUniversalDiscovery } from './discovery.ts';
import { normalizeRelayQuote, normalizeRelayStatus, relayQuoteBody, relayRefusal, type UniversalQuoteRequest } from './relay-provider.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = any;
/** Live Relay quotes recorded read-only on 2026-10-25 (random addresses, Relay's default 200 bps slippage). */
const fixture = (name: string): { request: Record<string, string | number>; response: Raw } =>
  JSON.parse(readFileSync(new URL(`../testdata/universal/relay-${name}.json`, import.meta.url), 'utf8'));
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
  // KAN-161. Complete public quote/v2 answers for the ticket's amount (0.00004), synthetic owner, 2026-12-30.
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
    raw.steps[0].items[0].data.data = encodeRelayDepositNative(request.owner, raw.protocol.v2.orderId);
    expect(compareUniversalRoutes(reviewed, normalizeRelayQuote(raw, request), 'REQUOTE')).toContain('REFUND_ADDRESS_CHANGED');
  });
  it.each(NAMES)('normalizes the live %s quote into a verified universal route', name => {
    const { raw, request } = requestOf(name), route = normalizeRelayQuote(raw, request);
    const order = raw.protocol.v2.orderData.output.payments[0];
    expect(route).toMatchObject({ provider: 'relay', protocol: 'relay-depository', inputAmount: request.amount, expectedOutput: order.expectedAmount,
      minimumOutput: order.minimumAmount, depositor: request.source.ecosystem === 'EVM' ? request.owner.toLowerCase() : request.owner,
      order: { kind: 'RELAY_V2', orderId: raw.protocol.v2.orderId }, destination: { additionalAuthorization: 'NONE' }, quote: { id: raw.requestId } });
    expect(route.fees.find(f => f.kind === 'SOURCE_NETWORK_FEE')).toMatchObject({ included: false, token: 'native', chainId: request.source.chain });
    expect(route.fees.filter(f => f.included).every(f => f.kind.startsWith('RELAYER_'))).toBe(true);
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
      slippageTolerance: '50', useDepositAddress: false });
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
    refuse('base-sol', raw => { raw.steps[1].items[0].data.data = raw.steps[1].items[0].data.data.slice(0, -2) + '00'; }, 'RELAY_TRANSACTION_MISMATCH');
    refuse('base-sol', raw => { raw.steps[0].items[0].data.data = '0x095ea7b3' + '0'.repeat(24) + '7'.repeat(40) + raw.steps[0].items[0].data.data.slice(74); }, 'RELAY_TRANSACTION_MISMATCH');
    refuse('base-sol', raw => { raw.steps[1].items[0].data.to = '0x' + '7'.repeat(40); }, 'RELAY_TRANSACTION_MISMATCH');
    refuse('arb-rh-eth', raw => { raw.steps[0].items[0].data.value = '1'; }, 'RELAY_TRANSACTION_MISMATCH');
    refuse('base-sol', raw => { raw.steps.push({ ...raw.steps[1], id: 'swap' }); }, 'RELAY_STEPS_UNSUPPORTED');
    refuse('sol-base', raw => { raw.steps[0].items[0].data.instructions[0].keys[5].pubkey = 'G5na5MqdhnEdMkgkN5RhUnwqGe8sYAuJpUhXWAFxsDFm'; }, 'RELAY_TRANSACTION_MISMATCH');
    refuse('sol-base', raw => { raw.steps[0].items[0].data.instructions.push(raw.steps[0].items[0].data.instructions[0]); }, 'RELAY_TRANSACTION_MISMATCH');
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
    expect(raw.steps.map((s: Raw) => [s.id, s.items[0].data.to])).toEqual([['approve', '0x4200000000000000000000000000000000000006'],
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
