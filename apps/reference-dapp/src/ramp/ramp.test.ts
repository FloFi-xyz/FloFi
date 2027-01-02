// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UNIVERSAL-ONRAMP-001: the providers, the states, what counts as a delivery and what MoonPay through Privy may answer. No network: closed stand-ins. */
import { describe, expect, it, vi } from 'vitest';
import { associatedTokenAddress } from '@defi-workflow-engine/reference-compiler';
import { EVM_NETWORKS, JUPITER_SOLANA_MAINNET } from '@defi-workflow-engine/action-registry';
import { enabledRamps, rampsConfigured } from './config';
import { deploymentDeliveries, readEvmDeliveries, readSolanaDeliveries } from './delivery';
import { afterSignal, DELIVERY_WATCH_MS, fiatDecimal, fiatMinor, lapsed, nextDeliveryCheck, plausible, RAMP_SIGNALS, RAMP_STATES } from './operation';
import { createPrivyRamp, type PrivyPurchase } from './privy-moonpay';
import { PRIVY_MOONPAY, rampChoice, rampProvider, RAMP_PROVIDERS, type RampProvider } from './providers';
import { arrivedText, fiatText } from './text';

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
  it('knows one that was turned off again from one that was never here', () => { const on = (value?: string) => rampsConfigured(value === undefined ? {} : { FLOFI_RAMP_PRIVY_MOONPAY: value }); expect([on(), on(''), on('disabled'), on('production')]).toEqual([false, false, true, true]); expect(enabledRamps({ FLOFI_RAMP_PRIVY_MOONPAY: 'disabled' })).toEqual([]); });
  it('offers nothing of Nora or BRS', () => { expect(JSON.stringify(RAMP_PROVIDERS)).not.toMatch(/nora|BRS/i); });
});

it('knows the networks a process has no endpoint of its own to search', () => {
  for (const env of [{}, { GRYLOO_SOLANA_RPC_URL: 'https://solana.example' }]) expect(deploymentDeliveries(env).blind).toEqual([base.network]);
  for (const env of [{ GRYLOO_BASE_RPC_URL: 'https://base.example' }, { GRYLOO_BASE_FALLBACK_RPC_URLS: 'https://base.example' }, { GRYLOO_ALCHEMY_API_KEY: 'k' }]) expect(deploymentDeliveries(env).blind, JSON.stringify(Object.keys(env))).toEqual([]);
});
describe('the states of a purchase', () => {
  it('no answer of a provider makes a delivery, and a late one never takes a purchase back', () => {
    for (const state of RAMP_STATES) for (const signal of RAMP_SIGNALS) expect(afterSignal(state, signal)).not.toBe('DELIVERED');
    for (const signal of RAMP_SIGNALS) { expect(afterSignal('DELIVERED', signal)).toBeNull(); expect(afterSignal('REFUNDED', signal)).toBeNull(); }
    expect(afterSignal('PROCESSING', 'AWAITING_PAYMENT')).toBeNull(); expect(afterSignal('PAID', 'PROCESSING')).toBeNull(); expect(afterSignal('PAID', 'EXPIRED')).toBeNull(); expect(afterSignal('PAID', 'CANCELLED')).toBeNull(); expect(afterSignal('PAID', 'FAILED')).toBeNull();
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
    expect(arrivedText(base, 'PT')).toBe('O USDC que você comprou chegou na Base.');
  });
  it('tells a purchase from dust and from other money, for an ordinary rate and fee', () => {
    const can = (units: number, minor = 50_000) => plausible('BRL', minor, BigInt(Math.round(units * 1e6)), 6); for (const units of [88, 92.5, 60, 150]) expect(can(units), String(units)).toBe(true); for (const units of [0.000001, 1, 5, 19, 201, 5_000]) expect(can(units), String(units)).toBe(false);
    expect(can(5.2, 5_000)).toBe(true); expect(plausible('USD', 50_000, 88_000_000n, 6)).toBe(false); expect(plausible('BRL', 50_000, 0n, 6)).toBe(false);
  });
});

describe('a delivery on an EVM network', () => {
  const USER_OPERATION = '0x49628fd1471006c1482da88028e9ce4dbb080b815c9b0344d39e5a8e6ec1419f', TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', word = (address: string) => `0x${address.slice(2).padStart(64, '0')}`, hash = (n: number) => `0x${String(n).repeat(64).slice(0, 64)}`, hex = (n: number) => `0x${n.toString(16)}`;
  const log = (tx: string, block: number, over: Record<string, unknown> = {}) => ({ address: base.asset, topics: [TRANSFER, word(OTHER), word(WALLET)], data: `0x${(88_000_000).toString(16).padStart(64, '0')}`, transactionHash: tx, blockNumber: hex(block), logIndex: '0x3', ...over });
  /** `receipts`: who sent each transaction, and whether the wallet paid with a token in it. */
  const chain = (head: number, logs: readonly ReturnType<typeof log>[], receipts: Record<string, { from?: string; spends?: boolean; operates?: boolean }> = {}, most = Infinity) => {
    const asked: [number, number][] = [];
    return { asked, rpc: async (method: string, params: readonly unknown[]) => {
      if (method === 'eth_blockNumber') return hex(head);
      if (method === 'eth_getLogs') { const { fromBlock, toBlock } = params[0] as { fromBlock: string; toBlock: string }, from = Number(fromBlock), to = Number(toBlock); asked.push([from, to]);
        if (to - from + 1 > most) throw Object.assign(new Error('PUBLIC_RPC_UNAVAILABLE'), { rpcRangeRefused: true });
        return logs.filter(item => Number(item.blockNumber) >= from && Number(item.blockNumber) <= to); }
      const tx = params[0] as string, { from = OTHER, spends = false, operates = false } = receipts[tx] ?? {};
      return { transactionHash: tx, status: '0x1', from, logs: [...operates ? [{ address: OTHER, topics: [USER_OPERATION, hash(9), word(WALLET), word(OTHER)], data: '0x1' }] : [], ...logs.filter(item => item.transactionHash === tx), ...spends ? [{ address: OTHER, topics: [TRANSFER, word(WALLET), word(OTHER)], data: '0x1' }] : []] };
    } };
  };
  const watch = { wallet: WALLET, from: 1_000, fits: () => true };
  it('is this asset into this wallet, deep enough, in a transaction that is not the wallet’s own', async () => {
    const found = await readEvmDeliveries(chain(2_000, [log(hash(1), 1_500)]).rpc, base, watch);
    expect(found).toEqual({ found: [{ tx: hash(1), index: 3, amount: '88000000', position: 1_500 }], through: 2_000 - EVM_NETWORKS.of(base.network)!.confirmations + 1 - 60 });
    // The person's own swap pays USDC into the wallet too.
    expect((await readEvmDeliveries(chain(2_000, [log(hash(1), 1_500)], { [hash(1)]: { from: WALLET } }).rpc, base, watch)).found).toEqual([]);
    expect((await readEvmDeliveries(chain(2_000, [log(hash(1), 1_500)], { [hash(1)]: { spends: true } }).rpc, base, watch)).found).toEqual([]);
    // The newest block is not deep enough, and nothing before the purchase is read.
    const shallow = await readEvmDeliveries(chain(1_500, [log(hash(1), 1_500)]).rpc, base, watch); expect(shallow.found).toEqual([]); expect(shallow.through).toBeLessThan(1_500);
    const early = chain(2_000, [log(hash(1), 900)]); expect((await readEvmDeliveries(early.rpc, base, watch)).found).toEqual([]); expect(early.asked[0]![0]).toBe(1_000);
  });
  it('reads on to the head, so that a later transfer is seen beside an earlier one, and looks into none that cannot be it', async () => {
    const far = chain(9_000, [log(hash(1), 1_100), log(hash(2), 8_000), log(hash(3), 1_200, { data: word('0x1') })]); expect((await readEvmDeliveries(far.rpc, base, { ...watch, fits: units => units > 1n })).found.map(item => item.tx)).toEqual([hash(1), hash(2)]);
  });
  it('never counts the newest blocks as read, and goes on for longer once it holds one', async () => {
    const lagging = await readEvmDeliveries(chain(2_000, []).rpc, base, watch); expect(lagging.through).toBeLessThan(1_950);
    const held = chain(20_000, [log(hash(1), 1_100), log(hash(2), 19_000)], {}, 500), read = await readEvmDeliveries(held.rpc, base, watch); expect(held.asked.length).toBeGreaterThan(16); expect(read.found).toHaveLength(2);
  });
  it('is not what the person’s own smart wallet did through somebody who sends its operations', async () => {
    expect((await readEvmDeliveries(chain(2_000, [log(hash(1), 1_500)], { [hash(1)]: { operates: true } }).rpc, base, watch)).found).toEqual([]);
  });
  it('believes nothing of a node that answers about something else', async () => {
    for (const over of [{ address: OTHER }, { topics: [TRANSFER, word(OTHER), word(OTHER)] }, { removed: true }, { data: '0x1' }]) await expect(readEvmDeliveries(chain(2_000, [log(hash(1), 1_500, over)]).rpc, base, watch)).rejects.toThrow('RAMP_NETWORK_ANSWER_INVALID');
  });
  it('asks for fewer blocks where a provider takes fewer, a bounded number of times, and goes on from there', async () => {
    const narrow = chain(50_000, [], {}, 500), read = await readEvmDeliveries(narrow.rpc, base, watch); expect(read.through).toBeLessThan(40_000);
    expect(narrow.asked.length).toBeLessThanOrEqual(16); expect(read.through).toBeGreaterThan(1_000); expect(read.through).toBeLessThan(50_000);
  });
});

describe('a delivery on Solana', () => {
  const owner = '4Nd1mYgkV6cW1XkRjJ8FJwQyH1rJqkXG1gk6kq6uZf3t', { token, associatedToken } = JUPITER_SOLANA_MAINNET.programs, at = 300_000_000, SIG = (letter: string) => letter.repeat(88);
  const held = (amount: string, mint = solana.asset) => [{ owner: 'somebody', mint, accountIndex: 2, uiTokenAmount: { amount: '7' } }, { owner, mint, accountIndex: 4, uiTokenAmount: { amount } }];
  const rpc = (txs: Record<string, { slot: number; signer?: boolean; mint?: string; amount?: string }>) => vi.fn(async (method: string, params: readonly unknown[]) => {
    if (method === 'getSignaturesForAddress') { expect(params[0]).toBe(associatedTokenAddress(owner, solana.asset, token, associatedToken)); return Object.entries(txs).map(([signature, { slot }]) => ({ signature, slot, err: null })); }
    const signature = params[0] as string, { signer = false, mint, amount = '88000005' } = txs[signature]!;
    return { meta: { err: null, preTokenBalances: held('5', mint), postTokenBalances: held(amount, mint) }, transaction: { signatures: [signature], message: { accountKeys: [{ pubkey: 'x', signer: true }, { pubkey: owner, signer }] } } };
  });
  it('is the wallet’s own gain of this mint, after the purchase, in a transaction it did not sign', async () => {
    const read = (txs: Parameters<typeof rpc>[0]) => readSolanaDeliveries(rpc(txs) as never, solana, { wallet: owner, from: at, fits: () => true });
    expect(await read({ [SIG('A')]: { slot: at + 60 } })).toEqual({ found: [{ tx: SIG('A'), index: 4, amount: '88000000', position: at + 60 }], through: at + 60 });
    // One slot before it began is another payment, however close.
    expect((await read({ [SIG('A')]: { slot: at - 1 } })).found).toEqual([]); expect((await read({ [SIG('A')]: { slot: at + 60, signer: true } })).found).toEqual([]); expect((await read({ [SIG('A')]: { slot: at + 60, mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB' } })).found).toEqual([]);
    expect((await read({ [SIG('B')]: { slot: at + 90 }, [SIG('A')]: { slot: at + 60 } })).found).toHaveLength(2);
  });
  it('ends where a node lists one it does not have yet, and begins with it the next time', async () => {
    const own = rpc({ [SIG('A')]: { slot: at + 60 } }), missing = async (method: string, params: readonly unknown[]) => method === 'getTransaction' ? null : own(method, params);
    await expect(readSolanaDeliveries(missing as never, solana, { wallet: owner, from: at, fits: () => true })).resolves.toEqual({ found: [], through: at + 59 });
  });
  it('lists as far back as the purchase, and reads nothing where it could not list all of it', async () => {
    const many = (count: number) => Array.from({ length: count }, (_, n) => ({ signature: `s${n}`, slot: at + 9_000 - n, err: { failed: true } })), all = many(2_500), asked: unknown[] = [];
    const paged = async (method: string, params: readonly unknown[]) => { const { before } = params[1] as { before?: string }; asked.push(before); const from = before ? Number(before.slice(1)) + 1 : 0; return all.slice(from, from + 1_000); };
    await readSolanaDeliveries(paged as never, solana, { wallet: owner, from: at, fits: () => true }); expect(asked).toEqual([undefined, 's999', 's1999']);
    const endless = async () => many(1_000); await expect(readSolanaDeliveries(endless as never, solana, { wallet: owner, from: at, fits: () => true })).rejects.toThrow('RAMP_NETWORK_ANSWER_INVALID');
  });
  it('takes an empty page before a transaction that was listed for no answer, and not for the end', async () => {
    const full = Array.from({ length: 1_000 }, (_, n) => ({ signature: `s${n}`, slot: at + 2_000 - n, err: null })), lost = async (_: string, params: readonly unknown[]) => (params[1] as { before?: string }).before ? [] : full;
    await expect(readSolanaDeliveries(lost as never, solana, { wallet: owner, from: at, fits: () => true })).rejects.toThrow('RAMP_NETWORK_ANSWER_INVALID');
  });
  it('is found behind any number of other transactions: each read goes on from the last', async () => {
    const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ', txs = Object.fromEntries([...LETTERS].map((letter, n) => [SIG(letter), { slot: at + n, ...n === 20 ? {} : { amount: '5' } }])), seen: string[] = [];
    let from = at; for (let reads = 0; reads < 3; reads++) { const { found, through } = await readSolanaDeliveries(rpc(txs) as never, solana, { wallet: owner, from, fits: () => true }); seen.push(...found.map(item => item.tx)); expect(through).toBeGreaterThanOrEqual(from - 1); from = through + 1; }
    expect(seen).toEqual([SIG(LETTERS[20]!)]);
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
    expect(await status({ status: 'unknown' })).toBeNull(); for (const over of [{ status: 'toString' }, { status: 'new-one' }, { session_id: 'ses-2' }]) await expect(status(over)).rejects.toThrow('RAMP_STATUS_UNAVAILABLE');
  });
  it('needs a session at Privy', async () => { await expect(createPrivyRamp({ appId: 'app', token: async () => null, fetch: vi.fn() as never }).quote(purchase)).rejects.toThrow('RAMP_SIGN_IN_REQUIRED'); });
});

/** docs/deploy/RAMP.md: Nora's documented order of statuses, read into the same words. It is not a provider of FloFi: this holds only that the layer needs no change for it. */
describe('a provider that is not here yet', () => {
  it('fits the same record: its statuses lead through the same states, and only the chain to a delivery', () => {
    const nora = { awaiting_fiat_payment: 'AWAITING_PAYMENT', fiat_received: 'PROCESSING', minting: 'PROCESSING', completed: 'PAID', expired: 'EXPIRED', canceled: 'CANCELLED', refunded: 'REFUNDED' } as const;
    const through = (statuses: readonly (keyof typeof nora)[]) => statuses.reduce((state, status) => afterSignal(state, nora[status]) ?? state, 'CREATED' as (typeof RAMP_STATES)[number]);
    expect(through(['awaiting_fiat_payment', 'fiat_received', 'minting', 'completed'])).toBe('PAID'); expect(through(['awaiting_fiat_payment', 'expired', 'fiat_received', 'completed'])).toBe('PAID'); expect(through(['awaiting_fiat_payment', 'fiat_received', 'refunded'])).toBe('REFUNDED');
  });
});
