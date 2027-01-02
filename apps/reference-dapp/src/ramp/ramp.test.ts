// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UNIVERSAL-ONRAMP-001: the providers, the states, what counts as a delivery and what MoonPay through Privy may answer. No network: closed stand-ins. */
import { describe, expect, it, vi } from 'vitest';
import { associatedTokenAddress } from '@defi-workflow-engine/reference-compiler';
import { JUPITER_SOLANA_MAINNET } from '@defi-workflow-engine/action-registry';
import { enabledRamps } from './config';
import { readEvmDeliveries, readSolanaDeliveries } from './delivery';
import { afterSignal, DELIVERY_WATCH_MS, fiatDecimal, fiatMinor, lapsed, nextDeliveryCheck, RAMP_SIGNALS, RAMP_STATES } from './operation';
import { createPrivyRamp, type PrivyPurchase } from './privy-moonpay';
import { PRIVY_MOONPAY, rampChoice, rampProvider, RAMP_PROVIDERS, type RampProvider } from './providers';
import { fiatText, receivedText } from './text';

const moonpay = rampProvider(PRIVY_MOONPAY)!, [base, solana] = moonpay.routes as [RampProvider['routes'][number], RampProvider['routes'][number]];
const WALLET = `0x${'1'.repeat(40)}`, OTHER = `0x${'2'.repeat(40)}`;

describe('providers and what they can do', () => {
  const wish = { direction: 'ON', fiat: null, method: null, symbol: null, network: null } as const;
  it('takes a wish whole or names the first part nobody has, and never replaces it', () => {
    expect(rampChoice(wish, RAMP_PROVIDERS).offers.map(offer => [offer.provider.id, offer.fiat, offer.method, offer.routes.map(route => route.id)])).toEqual([[PRIVY_MOONPAY, 'BRL', 'PIX', ['base-usdc', 'solana-usdc']]]);
    expect(rampChoice({ ...wish, symbol: 'USDC', network: 'SOLANA' }, RAMP_PROVIDERS).offers[0]!.routes).toEqual([solana]);
    for (const [asked, missing] of [[{ direction: 'OFF' }, 'DIRECTION'], [{ fiat: 'USD' }, 'FIAT'], [{ method: 'CARD' }, 'METHOD'], [{ symbol: 'ETH' }, 'ASSET'], [{ symbol: 'BRS' }, 'ASSET'], [{ symbol: 'USDC', network: 'ARBITRUM' }, 'NETWORK']] as const)
      expect(rampChoice({ ...wish, ...asked }, RAMP_PROVIDERS)).toEqual({ offers: [], missing });
    expect(rampChoice(wish, [])).toEqual({ offers: [], missing: 'DIRECTION' });
  });
  it('is off by default, and never mixes a test with production', () => {
    const FLAG = 'FLOFI_RAMP_PRIVY_MOONPAY', on = (env: Record<string, string>) => enabledRamps(env).map(item => item.environment);
    expect(on({})).toEqual([]); expect(on({ [FLAG]: 'enabled' })).toEqual([]); expect(on({ [FLAG]: 'sandbox' })).toEqual(['sandbox']); expect(on({ [FLAG]: 'production' })).toEqual([]);
    expect(on({ VERCEL: '1', VERCEL_ENV: 'production', [FLAG]: 'sandbox' })).toEqual([]); expect(on({ VERCEL: '1', VERCEL_ENV: 'production', [FLAG]: 'production' })).toEqual(['production']);
    expect(on({ VERCEL: '1', VERCEL_ENV: 'preview', [FLAG]: 'production' })).toEqual([]); expect(on({ RAILWAY_PROJECT_ID: 'x', [FLAG]: 'production' })).toEqual(['production']);
  });
  it('offers nothing of Nora or BRS', () => { expect(JSON.stringify(RAMP_PROVIDERS)).not.toMatch(/nora|BRS/i); });
});

describe('the states of a purchase', () => {
  it('no answer of a provider makes a delivery, and a late one never takes a purchase back', () => {
    for (const state of RAMP_STATES) for (const signal of RAMP_SIGNALS) expect(afterSignal(state, signal)).not.toBe('DELIVERED');
    for (const signal of RAMP_SIGNALS) { expect(afterSignal('DELIVERED', signal)).toBeNull(); expect(afterSignal('REFUNDED', signal)).toBeNull(); }
    expect(afterSignal('PROCESSING', 'AWAITING_PAYMENT')).toBeNull(); expect(afterSignal('PAID', 'PROCESSING')).toBeNull(); expect(afterSignal('PAID', 'EXPIRED')).toBeNull(); expect(afterSignal('PAID', 'CANCELLED')).toBeNull();
    expect(afterSignal('PAID', 'REFUNDED')).toBe('REFUNDED'); expect(afterSignal('AWAITING_PAYMENT', 'FAILED')).toBe('FAILED');
  });
  it('a payment that came after all opens an ended purchase again, and nothing else does', () => {
    for (const state of ['EXPIRED', 'CANCELLED', 'FAILED'] as const) { expect(afterSignal(state, 'PAID')).toBe('PAID'); expect(afterSignal(state, 'PROCESSING')).toBe('PROCESSING'); expect(afterSignal(state, 'AWAITING_PAYMENT')).toBeNull(); }
  });
  it('stops waiting: an unpaid one after a day, a confirmed one after a day of ever rarer reads', () => {
    const at = new Date('2027-01-02T12:00:00Z'), later = (ms: number) => new Date(at.getTime() + ms);
    expect(lapsed('CREATED', at, later(3_700_000))).toBe(true); expect(lapsed('AWAITING_PAYMENT', at, later(3_700_000))).toBe(false); expect(lapsed('AWAITING_PAYMENT', at, later(86_500_000))).toBe(true); expect(lapsed('PAID', at, later(1e10))).toBe(false);
    let now = at, checks = 0;
    for (;;) { const next = nextDeliveryCheck(++checks, at, now); if (!next) break; expect(next.getTime()).toBeGreaterThan(now.getTime()); now = next; }
    expect(now.getTime() - at.getTime()).toBeLessThanOrEqual(DELIVERY_WATCH_MS); expect(checks).toBeLessThan(60);
  });
  it('reads exact money and writes it as people do', () => {
    expect(fiatMinor('500')).toBe(50_000); expect(fiatMinor('12.5')).toBe(1_250); for (const bad of ['0', '', '-1', '1,5', '1.234', '01', '1e3', 'abc']) expect(fiatMinor(bad)).toBeNull();
    expect(fiatDecimal(1_250)).toBe('12.50'); expect(fiatText('1000.00', 'BRL', 'PT')).toBe('R$\u00a01.000,00'); expect(fiatText('1000000.5', 'BRL', 'EN')).toBe('R$1,000,000.50');
    expect(receivedText('88120000', base, 'PT')).toBe('88,12 USDC chegaram na Base.');
  });
});

describe('a delivery on an EVM network', () => {
  const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', word = (address: string) => `0x${address.slice(2).padStart(64, '0')}`, hash = (n: number) => `0x${String(n).repeat(64).slice(0, 64)}`, hex = (n: number) => `0x${n.toString(16)}`;
  const log = (tx: string, block: number, over: Record<string, unknown> = {}) => ({ address: base.asset, topics: [TRANSFER, word(OTHER), word(WALLET)], data: `0x${(88_000_000).toString(16).padStart(64, '0')}`, transactionHash: tx, blockNumber: hex(block), logIndex: '0x3', ...over });
  /** `receipts`: who sent each transaction, and whether the wallet paid with a token in it. */
  const chain = (head: number, logs: readonly ReturnType<typeof log>[], receipts: Record<string, { from?: string; spends?: boolean }> = {}, most = Infinity) => {
    const asked: [number, number][] = [];
    return { asked, rpc: async (method: string, params: readonly unknown[]) => {
      if (method === 'eth_blockNumber') return hex(head);
      if (method === 'eth_getLogs') { const { fromBlock, toBlock } = params[0] as { fromBlock: string; toBlock: string }, from = Number(fromBlock), to = Number(toBlock); asked.push([from, to]);
        if (to - from + 1 > most) throw Object.assign(new Error('PUBLIC_RPC_UNAVAILABLE'), { rpcRangeRefused: true });
        return logs.filter(item => Number(item.blockNumber) >= from && Number(item.blockNumber) <= to); }
      const tx = params[0] as string, { from = OTHER, spends = false } = receipts[tx] ?? {};
      return { transactionHash: tx, status: '0x1', from, logs: [...logs.filter(item => item.transactionHash === tx), ...spends ? [{ address: OTHER, topics: [TRANSFER, word(WALLET), word(OTHER)], data: '0x1' }] : []] };
    } };
  };
  const watch = { wallet: WALLET, from: 1_000, since: new Date() };
  it('is this asset into this wallet, deep enough, in a transaction that is not the wallet’s own', async () => {
    const found = await readEvmDeliveries(chain(2_000, [log(hash(1), 1_500)]).rpc, base, watch);
    expect(found.found).toEqual([{ tx: hash(1), index: 3, amount: '88000000' }]);
    // The person's own swap pays USDC into the wallet too.
    expect((await readEvmDeliveries(chain(2_000, [log(hash(1), 1_500)], { [hash(1)]: { from: WALLET } }).rpc, base, watch)).found).toEqual([]);
    expect((await readEvmDeliveries(chain(2_000, [log(hash(1), 1_500)], { [hash(1)]: { spends: true } }).rpc, base, watch)).found).toEqual([]);
    // The newest block is not deep enough, and nothing before the purchase is read.
    const shallow = await readEvmDeliveries(chain(1_500, [log(hash(1), 1_500)]).rpc, base, watch); expect(shallow.found).toEqual([]); expect(shallow.through).toBeLessThan(1_500);
    const early = chain(2_000, [log(hash(1), 900)]); expect((await readEvmDeliveries(early.rpc, base, watch)).found).toEqual([]); expect(early.asked[0]![0]).toBe(1_000);
  });
  it('believes nothing of a node that answers about something else', async () => {
    for (const over of [{ address: OTHER }, { topics: [TRANSFER, word(OTHER), word(OTHER)] }, { removed: true }, { data: '0x1' }]) await expect(readEvmDeliveries(chain(2_000, [log(hash(1), 1_500, over)]).rpc, base, watch)).rejects.toThrow('RAMP_NETWORK_ANSWER_INVALID');
  });
  it('asks for fewer blocks where a provider takes fewer, a bounded number of times, and goes on from there', async () => {
    const narrow = chain(50_000, [], {}, 500), read = await readEvmDeliveries(narrow.rpc, base, watch);
    expect(narrow.asked.length).toBeLessThanOrEqual(16); expect(read.through).toBeGreaterThan(1_000); expect(read.through).toBeLessThan(50_000);
  });
});

describe('a delivery on Solana', () => {
  const owner = '4Nd1mYgkV6cW1XkRjJ8FJwQyH1rJqkXG1gk6kq6uZf3t', { token, associatedToken } = JUPITER_SOLANA_MAINNET.programs, since = new Date('2027-01-02T12:00:00Z'), at = Math.floor(since.getTime() / 1000), SIG = (letter: string) => letter.repeat(88);
  const held = (amount: string, mint = solana.asset) => [{ owner, mint, uiTokenAmount: { amount } }];
  const rpc = (txs: Record<string, { time: number; signer?: boolean; mint?: string }>) => vi.fn(async (method: string, params: readonly unknown[]) => {
    if (method === 'getSignaturesForAddress') { expect(params[0]).toBe(associatedTokenAddress(owner, solana.asset, token, associatedToken)); return Object.entries(txs).map(([signature, { time }]) => ({ signature, blockTime: time, err: null })); }
    const signature = params[0] as string, { signer = false, mint } = txs[signature]!;
    return { meta: { err: null, preTokenBalances: held('5', mint), postTokenBalances: held('88000005', mint) }, transaction: { signatures: [signature], message: { accountKeys: [{ pubkey: 'x', signer: true }, { pubkey: owner, signer }] } } };
  });
  it('is the wallet’s own gain of this mint, after the purchase, in a transaction it did not sign', async () => {
    const read = (txs: Parameters<typeof rpc>[0]) => readSolanaDeliveries(rpc(txs) as never, solana, { wallet: owner, from: null, since });
    expect(await read({ [SIG('A')]: { time: at + 60 } })).toEqual({ found: [{ tx: SIG('A'), index: 0, amount: '88000000' }], through: null });
    expect((await read({ [SIG('A')]: { time: at - 3_600 } })).found).toEqual([]); expect((await read({ [SIG('A')]: { time: at + 60, signer: true } })).found).toEqual([]); expect((await read({ [SIG('A')]: { time: at + 60, mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB' } })).found).toEqual([]);
    expect((await read({ [SIG('B')]: { time: at + 90 }, [SIG('A')]: { time: at + 60 } })).found).toHaveLength(2);
  });
});

describe('MoonPay through Privy', () => {
  const purchase: PrivyPurchase = { environment: 'production', fiat: 'BRL', amount: '500.00', method: 'PIX', route: base, wallet: WALLET };
  const ramp = (answer: unknown, status = 200) => { const send = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify(answer), { status })); return { send, ramp: createPrivyRamp({ appId: 'app', token: async () => 'token', fetch: send as unknown as typeof fetch }) }; };
  const quote = (over: Record<string, unknown> = {}) => ({ provider: 'moonpay', payment_method: 'pix_instant_payment', payment_method_category: 'PIX', source_currency_code: 'BRL', ...over });
  it('asks for exactly the purchase, with the person’s own session', async () => {
    const { send, ramp: privy } = ramp({ quotes: [quote()] });
    expect(await privy.quote(purchase)).toEqual({ status: 'AVAILABLE', paymentMethod: 'pix_instant_payment' });
    const [url, init] = send.mock.calls[0]!; expect(url).toBe('https://auth.privy.io/api/v1/onramp/fiat/quotes'); expect(init.method).toBe('PUT'); expect(init.headers).toMatchObject({ authorization: 'Bearer token', 'privy-app-id': 'app' });
    expect(JSON.parse(String(init.body))).toEqual({ source: { asset: 'BRL', amount: '500.00' }, destination: { asset: base.asset, chain: 'eip155:8453', address: WALLET }, environment: 'production' });
  });
  it('takes only PIX from MoonPay itself: no card, bank transfer, reseller, test or other currency stands in for it', async () => {
    for (const other of [quote({ payment_method: 'credit_debit_card', payment_method_category: 'CREDIT_DEBIT_CARD' }), quote({ payment_method: 'bank', payment_method_category: 'BANK_TRANSFER' }), quote({ provider: 'meld', sub_provider: 'MOONPAY' }), quote({ provider: 'stripe' }), quote({ provider: 'moonpay-sandbox' }), quote({ source_currency_code: 'USD' })])
      expect(await ramp({ quotes: [other] }).ramp.quote(purchase)).toEqual({ status: 'NOT_OFFERED' });
    const old = { provider: 'moonpay', payment_method: 'PIX' }; expect(await ramp({ quotes: [old] }).ramp.quote(purchase)).toEqual({ status: 'AVAILABLE', paymentMethod: 'PIX' });
    expect(await ramp({ quotes: [] }).ramp.quote(purchase)).toEqual({ status: 'NOT_OFFERED' });
    for (const [answer, status] of [[{ error: 'no' }, 403], [{ error: 'no' }, 400], [{}, 200], [null, 500]] as const) expect(await ramp(answer, status).ramp.quote(purchase)).toEqual({ status: 'UNAVAILABLE' });
  });
  it('opens only MoonPay’s own payment page', async () => {
    const session = (url: string, over: Record<string, unknown> = {}) => ramp({ type: 'url', url, session_id: 'ses-1', ...over }).ramp.session(purchase, 'pix_instant_payment', 'https://flofi.xyz/app');
    expect(await session('https://buy.moonpay.com/?x=1')).toEqual({ url: 'https://buy.moonpay.com/?x=1', reference: 'ses-1' });
    for (const bad of ['http://buy.moonpay.com/', 'https://buy.moonpay.com.evil.example/', 'https://evil.example/?buy.moonpay.com', 'https://user@buy.moonpay.com/', 'https://buy-sandbox.moonpay.com/', 'javascript:alert(1)']) await expect(session(bad)).rejects.toThrow('RAMP_PAYMENT_PAGE_REFUSED');
    await expect(session('https://buy.moonpay.com/', { type: 'stripe-sdk' })).rejects.toThrow('RAMP_SESSION_UNAVAILABLE'); await expect(session('https://buy.moonpay.com/', { session_id: '' })).rejects.toThrow('RAMP_SESSION_UNAVAILABLE');
  });
  it('reads a status in FloFi’s words, of this session alone, and makes nothing of what it does not know', async () => {
    const status = (over: Record<string, unknown>) => ramp({ session_id: 'ses-1', status: 'completed', raw_status: 'x', ...over }).ramp.status('production', 'ses-1');
    expect(await status({ transaction_id: 'mp-1' })).toEqual({ signal: 'PAID', transaction: 'mp-1' }); expect(await status({ status: 'refunded' })).toEqual({ signal: 'REFUNDED', transaction: null });
    for (const over of [{ status: 'unknown' }, { status: 'toString' }, { status: 'new-one' }, { session_id: 'ses-2' }]) expect(await status(over)).toBeNull();
  });
  it('needs a session at Privy', async () => { await expect(createPrivyRamp({ appId: 'app', token: async () => null, fetch: vi.fn() as never }).quote(purchase)).rejects.toThrow('RAMP_SIGN_IN_REQUIRED'); });
});

/** docs/deploy/RAMP.md: Nora's documented order of statuses, read into the same words. It is not a provider of FloFi: this holds only that the layer needs no change for it. */
describe('a provider that is not here yet', () => {
  it('fits the same record: its statuses lead through the same states, and only the chain to a delivery', () => {
    const nora = { awaiting_fiat_payment: 'AWAITING_PAYMENT', fiat_received: 'PROCESSING', minting: 'PROCESSING', completed: 'PAID', expired: 'EXPIRED', canceled: 'CANCELLED', failed: 'FAILED', refunded: 'REFUNDED' } as const;
    const through = (statuses: readonly (keyof typeof nora)[]) => statuses.reduce((state, status) => afterSignal(state, nora[status]) ?? state, 'CREATED' as (typeof RAMP_STATES)[number]);
    expect(through(['awaiting_fiat_payment', 'fiat_received', 'minting', 'completed'])).toBe('PAID'); expect(through(['awaiting_fiat_payment', 'expired', 'fiat_received', 'completed'])).toBe('PAID'); expect(through(['awaiting_fiat_payment', 'fiat_received', 'failed', 'refunded'])).toBe('REFUNDED');
  });
});
