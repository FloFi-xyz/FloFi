// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import type { PortfolioSnapshot, SnapshotWallet, WebPortfolioRequest } from '../domain/portfolio-snapshot';
import { loadPortfolioSnapshot } from '../state/portfolio-snapshot';
import { SNAPSHOT_MAX_WALLETS } from './portfolio-service';
import { webPortfolioRequest, webPortfolioSnapshot, type WebPortfolioSeams } from './portfolio-web';

vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
const EVM = '0x' + 'aB'.repeat(20), OTHER = '0x' + 'cd'.repeat(20), SOL = '7'.repeat(32), BTC = 'bc1qexample';
const ask = (over: Partial<WebPortfolioRequest> = {}): WebPortfolioRequest => ({ evm: null, solana: null, bitcoin: null, ...over });
const answer = (wallets: readonly SnapshotWallet[]) => ({ ok: true as const, snapshot: { format: 'flofi.portfolio-snapshot.v1', wallets } as unknown as PortfolioSnapshot });
function seams(over: WebPortfolioSeams = {}) {
  const read = vi.fn(async (input: { readonly wallets: readonly SnapshotWallet[]; readonly settled?: boolean }) => answer(input.wallets));
  return { read, all: { proven: async () => [], account: async () => [], bitcoin: async () => { throw new Error('BITCOIN_WALLET_PROOF_REQUIRED'); }, admit: async () => true, read, ...over } as WebPortfolioSeams };
}

describe('the browser\'s own portfolio read', () => {
  it('reads the connected wallets first, then the account\'s, and lets only the session say which are verified', async () => {
    const { read, all } = seams({ proven: async () => [{ namespace: 'eip155', address: EVM.toLowerCase() }], account: async () => [{ namespace: 'eip155', address: OTHER }, { namespace: 'eip155', address: EVM.toLowerCase() }] });
    expect(await webPortfolioSnapshot(ask({ evm: EVM, solana: SOL }), all)).toMatchObject({ ok: true, omittedWallets: 0, bitcoin: 'NONE' });
    expect(read.mock.calls[0]![0].wallets).toEqual([{ namespace: 'eip155', address: EVM, verified: true, origin: 'CONNECTED' }, { namespace: 'solana', address: SOL, verified: false, origin: 'CONNECTED' },
      { namespace: 'eip155', address: OTHER, verified: true, origin: 'ACCOUNT' }]);
  });
  it('proves nothing when the session store does not answer, and adds no wallet of an earlier session', async () => {
    const { read, all } = seams({ proven: async () => { throw new Error('down'); }, account: async () => { throw new Error('down'); } });
    expect(await webPortfolioSnapshot(ask(), all)).toEqual({ ok: false, code: 'PORTFOLIO_UNAVAILABLE' });
    expect(read).not.toHaveBeenCalled();
    expect(await webPortfolioSnapshot(ask({ evm: EVM }), all)).toEqual({ ok: false, code: 'PORTFOLIO_UNAVAILABLE' });
    expect(read.mock.calls[0]![0].wallets).toEqual([{ namespace: 'eip155', address: EVM, verified: false, origin: 'CONNECTED' }]);
  });
  it('leaves an unproven Bitcoin address out and says so', async () => {
    const no = seams();
    expect(await webPortfolioSnapshot(ask({ evm: EVM, bitcoin: BTC }), no.all)).toMatchObject({ ok: true, bitcoin: 'NOT_PROVEN' });
    expect(no.read.mock.calls[0]![0].wallets).toHaveLength(1);
    const yes = seams({ bitcoin: async (token, address) => { expect(token).toBe('t'); return { address }; } });
    expect(await webPortfolioSnapshot(ask({ bitcoin: BTC, accessToken: 't' }), yes.all)).toMatchObject({ ok: true, bitcoin: 'READ' });
    expect(yes.read.mock.calls[0]![0].wallets).toEqual([{ namespace: 'bip122', address: BTC, verified: true, origin: 'CONNECTED' }]);
  });
  it('BUILD-BITCOIN-WALLET-005 (P07): reads every proven Bitcoin wallet, with what of each its owner can spend, and never guesses that part', async () => {
    const SECOND = 'bc1qsecond', holdings = (confirmedSats: string, wallet: number) => ({ wallet, confirmedSats, pendingSats: '0', spendableSats: null, reservedSats: null, protectedSats: null, observedAt: '2026-12-20T12:00:00.000Z', code: 'BITCOIN_SPENDABLE_NOT_READ' });
    const read = vi.fn(async (input: { readonly wallets: readonly SnapshotWallet[] }) => { const found = answer(input.wallets); return { ...found, snapshot: { ...found.snapshot, bitcoin: input.wallets.flatMap((wallet, i) => wallet.namespace === 'bip122' ? [holdings('1000', i)] : []) } as PortfolioSnapshot }; });
    const run = async (spendable: WebPortfolioSeams['spendable'], over: Partial<WebPortfolioRequest> = {}, proven: readonly string[] = [BTC, SECOND]) => {
      const result = await webPortfolioSnapshot(ask({ evm: EVM, bitcoin: BTC, moreBitcoin: [SECOND], ...over }), seams({ read: read as never, ...spendable ? { spendable } : {}, bitcoin: async (_, address) => { if (!proven.includes(address)) throw new Error('BITCOIN_WALLET_PROOF_REQUIRED'); return { address }; } }).all);
      return result.ok ? result : null; };
    const usable = vi.fn(async ({ address }: { address: string }) => address === BTC ? { spendableSats: '600', reservedSats: '100' } : { code: 'BITCOIN_WALLET_SIGNING_UNAVAILABLE' });
    const whole = await run(usable); expect(whole).toMatchObject({ bitcoin: 'READ', omittedWallets: 0 });
    expect(whole!.snapshot.bitcoin).toEqual([{ ...holdings('1000', 1), spendableSats: '600', reservedSats: '100', protectedSats: '300', code: null }, { ...holdings('1000', 2), code: 'BITCOIN_WALLET_SIGNING_UNAVAILABLE' }]);
    // More than the confirmed balance: the chain moved between the reads. One that fails, or a page nobody opened: not read. One address not proven: said, and the other is still read.
    expect((await run(async () => ({ spendableSats: '1001', reservedSats: '0' })))!.snapshot.bitcoin![0]).toMatchObject({ spendableSats: null, protectedSats: null, code: 'BITCOIN_TRANSFER_INPUTS_CHANGED_SIMULATE_AGAIN' });
    expect((await run(async () => { throw new Error('down'); }))!.snapshot.bitcoin![0]).toMatchObject({ spendableSats: null, code: 'BITCOIN_SPENDABLE_NOT_READ' });
    vi.stubEnv('COINGECKO_API_PLAN', 'pro'); usable.mockClear(); try { expect((await run(usable, { idle: true }))!.snapshot.bitcoin![0]!.spendableSats).toBeNull(); expect(usable).not.toHaveBeenCalled(); } finally { vi.unstubAllEnvs(); }
    const partly = await run(usable, {}, [BTC]); expect(partly).toMatchObject({ bitcoin: 'NOT_PROVEN' }); expect(partly!.snapshot.bitcoin).toHaveLength(1);
    // A kept read stands only for the balance it was read with: when the chain moved, it is read again, once, and never fitted to the new one.
    let sats = '1000'; const kept = { spendableSats: '600', reservedSats: '300' }, moved = vi.fn(async (_: unknown, settled: boolean) => settled ? { spendableSats: '1100', reservedSats: '300' } : kept), shown = async () => { read.mockImplementationOnce(async input => { const found = answer(input.wallets); return { ...found, snapshot: { ...found.snapshot, bitcoin: [holdings(sats, 1)] } as PortfolioSnapshot }; }); return (await run(moved as never, {}, [BTC]))!.snapshot.bitcoin![0]; };
    expect(await shown()).toMatchObject({ spendableSats: '600', protectedSats: '100' }); expect(await shown()).toMatchObject({ spendableSats: '600' }); expect(moved.mock.calls.filter(call => call[1])).toHaveLength(0);
    sats = '1500'; expect(await shown()).toMatchObject({ spendableSats: '1100', reservedSats: '300', protectedSats: '100' }); expect(moved.mock.calls.filter(call => call[1])).toHaveLength(1);
    // A slow read never holds the snapshot: it is answered without that part.
    vi.useFakeTimers(); try { const slow = run(() => new Promise(() => undefined)); await vi.advanceTimersByTimeAsync(2_600); expect((await slow)!.snapshot.bitcoin![0]!.spendableSats).toBeNull(); } finally { vi.useRealTimers(); }
    for (const moreBitcoin of [[SECOND, 'bc1qthird', 'bc1qfourth'], [1], 'bc1q', ['']]) expect(webPortfolioRequest({ evm: null, solana: null, bitcoin: BTC, moreBitcoin })).toBeNull();
    expect(webPortfolioRequest({ evm: EVM, solana: null, bitcoin: null, moreBitcoin: [SECOND] })).toBeNull();
  });
  it('counts the account wallets one snapshot cannot hold, and never drops a connected one for them', async () => {
    const many = Array.from({ length: SNAPSHOT_MAX_WALLETS + 2 }, (_, i) => ({ namespace: 'eip155' as const, address: '0x' + String(i + 1).padStart(40, '0') }));
    const { read, all } = seams({ account: async () => many });
    expect(await webPortfolioSnapshot(ask({ evm: EVM }), all)).toMatchObject({ omittedWallets: 3 });
    expect(read.mock.calls[0]![0].wallets).toHaveLength(SNAPSHOT_MAX_WALLETS);
    expect(read.mock.calls[0]![0].wallets[0]).toMatchObject({ address: EVM, origin: 'CONNECTED' });
  });
  it('meters what a browser that proved nothing may ask, before any read, and never a person whose wallet is proven', async () => {
    const refused = seams({ allowed: async () => false }); expect(await webPortfolioSnapshot(ask({ evm: EVM }), refused.all)).toEqual({ ok: false, code: 'PORTFOLIO_BUSY' }); expect(refused.read).not.toHaveBeenCalled();
    const allowed = vi.fn(async () => false), own = seams({ allowed, proven: async () => [{ namespace: 'eip155', address: EVM.toLowerCase() }] }); expect(await webPortfolioSnapshot(ask({ evm: EVM }), own.all)).toMatchObject({ ok: true }); expect(allowed).not.toHaveBeenCalled();
  });
  it('accepts only its own request shape', () => {
    expect(webPortfolioRequest({ evm: EVM })).toEqual({ evm: EVM, solana: null, bitcoin: null, accessToken: null, settled: false });
    for (const bad of [null, [], 'x', { evm: 1 }, { evm: '' }, { solana: 'x'.repeat(101) }, { settled: 'yes' }, { verified: true }, { accessToken: 5 }]) expect(webPortfolioRequest(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe('the browser side of it', () => {
  const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
  it('a page that is open never joins the read of one nobody opened, which the server may refuse', async () => {
    const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => { const idle = (JSON.parse(String(init!.body)) as { idle?: boolean }).idle;
      return Response.json(idle ? { ok: false, code: 'PORTFOLIO_IDLE_NOT_SERVED' } : { ok: false, code: 'OWN_READ' }); }) as unknown as typeof fetch;
    const [idle, open] = await Promise.all([loadPortfolioSnapshot('idle', { ...ask({ evm: EVM }), idle: true }, fetcher), loadPortfolioSnapshot('idle', ask({ evm: EVM }), fetcher)]);
    expect([idle, open]).toEqual([{ ok: false, code: 'PORTFOLIO_IDLE_NOT_SERVED' }, { ok: false, code: 'OWN_READ' }]); expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('keeps additional Bitcoin wallets in the identity of an in-flight read', async () => {
    const fetcher = vi.fn(async () => Response.json(answer([])));
    await Promise.all(['one', 'two'].map(address => loadPortfolioSnapshot('scope', ask({ bitcoin: BTC, moreBitcoin: [address] }), fetcher)));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('shares one request in flight per session and never an answer between two', async () => {
    const fetcher = vi.fn(async () => json({ ...answer([{ namespace: 'eip155', address: EVM.toLowerCase(), verified: true, origin: 'CONNECTED' }]), omittedWallets: 0, bitcoin: 'NONE' })) as unknown as typeof fetch;
    const [a, b] = await Promise.all([loadPortfolioSnapshot('ana', ask({ evm: EVM }), fetcher), loadPortfolioSnapshot('ana', ask({ evm: EVM.toLowerCase() }), fetcher), loadPortfolioSnapshot('bruno', ask({ evm: EVM }), fetcher)]);
    expect(a).toBe(b);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await loadPortfolioSnapshot('ana', ask({ evm: EVM }), fetcher);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it('refuses an answer about another wallet and passes on closed codes only', async () => {
    const other = (async () => json({ ...answer([{ namespace: 'eip155', address: OTHER, verified: true, origin: 'CONNECTED' }]), omittedWallets: 0, bitcoin: 'NONE' })) as unknown as typeof fetch;
    expect(await loadPortfolioSnapshot('ana', ask({ evm: EVM }), other)).toEqual({ ok: false, code: 'PORTFOLIO_INVALID_RESPONSE' });
    expect(await loadPortfolioSnapshot('ana', ask({ evm: EVM }), (async () => json({ ok: false, code: 'PORTFOLIO_BUSY' })) as unknown as typeof fetch)).toEqual({ ok: false, code: 'PORTFOLIO_BUSY' });
    expect(await loadPortfolioSnapshot('ana', ask({ evm: EVM }), (async () => json({ ok: false, code: 'a sentence from somewhere' })) as unknown as typeof fetch)).toEqual({ ok: false, code: 'PORTFOLIO_UNAVAILABLE' });
    expect(await loadPortfolioSnapshot('ana', ask({ evm: EVM }), (async () => { throw new TypeError('offline'); }) as unknown as typeof fetch)).toEqual({ ok: false, code: 'PORTFOLIO_UNAVAILABLE' });
  });
});

describe('a page nobody opened yet', () => {
  it('is answered only where the market budget is the deployment\'s own, before anything is read', async () => {
    const { read, all } = seams();
    vi.stubEnv('COINGECKO_API_PLAN', 'demo'); expect(await webPortfolioSnapshot(ask({ evm: EVM, idle: true }), all)).toEqual({ ok: false, code: 'PORTFOLIO_IDLE_NOT_SERVED' }); expect(read).not.toHaveBeenCalled();
    expect(await webPortfolioSnapshot(ask({ evm: EVM }), all)).toMatchObject({ ok: true });
    vi.stubEnv('COINGECKO_API_PLAN', 'pro'); expect(await webPortfolioSnapshot(ask({ evm: EVM, idle: true }), all)).toMatchObject({ ok: true }); vi.unstubAllEnvs();
    expect(webPortfolioRequest({ evm: EVM, idle: 'yes' })).toBeNull(); expect(webPortfolioRequest({ evm: EVM, idle: true })).toMatchObject({ idle: true }); expect(webPortfolioRequest({ evm: EVM })).not.toHaveProperty('idle');
  });
});
