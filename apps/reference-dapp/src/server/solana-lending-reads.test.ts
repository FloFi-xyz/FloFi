// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the shared lending reads over the flows' own transports, served by MOCKED closed-replay chains behind a
 * fetch double at the harness loopback addresses. No public network is contacted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KAMINO_LEND_MAINNET, type KaminoReserveMarket } from '@defi-workflow-engine/action-registry';
import { createMockedJupiterLendChain, createMockedKaminoChain, createMockedSolanaWallet } from '@defi-workflow-engine/reference-compiler';
import { kaminoAccounts } from './kamino-accounts';
import { forgetSolanaLendingReads, forgetSolanaLendingReadsAfter, solanaLendingComparisonRead, solanaLendingJson, solanaLendingMarketsRead,
  solanaLendingPositionsRead } from './solana-lending-reads';

const NOW_S = Math.floor(Date.parse('2026-11-29T04:00:00.000Z') / 1000), SOL = 1_000_000_000n;
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const SOL_RESERVE = (KAMINO_LEND_MAINNET.markets.find(m => m.id === 'kamino-main-sol') as KaminoReserveMarket).reserve;
const KAMINO = { GRYLOO_KAMINO_LENDING_HARNESS: 'MOCKED_LOOPBACK_ONLY' }, BOTH = { ...KAMINO, GRYLOO_JUPITER_LEND_HARNESS: 'MOCKED_LOOPBACK_ONLY' };
const json = (value: unknown) => JSON.stringify(value, (_k, v: unknown) => typeof v === 'bigint' ? v.toString() : v);

function loopback(options: { jupiterDown?: boolean } = {}) {
  const kamino = createMockedKaminoChain(), jupiter = createMockedJupiterLendChain({ nowSeconds: NOW_S }), calls: { path: string; method: string }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname, request = JSON.parse(String(init.body)) as { id: number; method: string; params: unknown[] };
    calls.push({ path, method: request.method });
    if (path === '/jupiter-lend-rpc' && options.jupiterDown) return new Response('down', { status: 503 });
    const chain = path === '/kamino-rpc' ? kamino : path === '/jupiter-lend-rpc' ? jupiter : null;
    if (!chain) return new Response('no route', { status: 404 });
    try { return new Response(json({ jsonrpc: '2.0', id: request.id, result: await chain.rpc(request.method, request.params ?? []) })); }
    catch (cause) { return new Response(json({ jsonrpc: '2.0', id: request.id, error: { code: -32000, message: (cause as Error).message } })); }
  }));
  return { kamino, jupiter, calls };
}
beforeEach(() => { forgetSolanaLendingReads(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); forgetSolanaLendingReads(); });

describe('Solana lending shared reads', () => {
  it('reports every protocol whose flow is off as unavailable with its own DISABLED code, without any network call', async () => {
    const { calls } = loopback();
    expect(await solanaLendingMarketsRead({})).toEqual({ markets: [], unavailable: [{ protocol: 'kamino-lend', reason: 'KAMINO_LENDING_PUBLIC_MAINNET_NOT_ENABLED' },
      { protocol: 'jupiter-lend', reason: 'JUPITER_LEND_PUBLIC_MAINNET_NOT_ENABLED' }] });
    const owner = createMockedSolanaWallet().owner;
    expect(await solanaLendingPositionsRead({}, owner)).toEqual({ positions: [], complete: false, provenance: {}, notices: [
      { protocol: 'kamino-lend', reason: 'KAMINO_LENDING_PUBLIC_MAINNET_NOT_ENABLED', position: null },
      { protocol: 'jupiter-lend', reason: 'JUPITER_LEND_PUBLIC_MAINNET_NOT_ENABLED', position: null }] });
    // A hosted deployment never reads the loopback harness.
    expect((await solanaLendingMarketsRead({ ...BOTH, VERCEL: '1', DATABASE_URL: '' })).markets).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('reads one protocol\'s markets on its own transport (MOCKED, JSON-safe), the other reported off; cached, then re-read after forget', async () => {
    const { calls } = loopback();
    const read = await solanaLendingMarketsRead(KAMINO);
    expect(read.unavailable).toEqual([{ protocol: 'jupiter-lend', reason: 'JUPITER_LEND_PUBLIC_MAINNET_NOT_ENABLED' }]);
    expect(read.markets.map(m => m.marketId).sort()).toEqual(['kamino-main-sol', 'kamino-main-usdc', 'kamino-main-usdt']);
    expect(read.markets.every(m => m.provenance === 'MOCKED' && m.protocol === 'kamino-lend')).toBe(true);
    expect(solanaLendingJson(read)).toEqual(read);
    expect(calls.every(c => c.path === '/kamino-rpc')).toBe(true);
    const count = calls.length;
    expect(await solanaLendingMarketsRead(KAMINO, ['kamino-lend'])).toEqual({ markets: read.markets, unavailable: [] });
    expect(calls).toHaveLength(count);
    forgetSolanaLendingReads();
    await solanaLendingMarketsRead(KAMINO, ['kamino-lend']);
    expect(calls.length).toBeGreaterThan(count);
    await expect(solanaLendingMarketsRead(KAMINO, ['aave-v3' as never])).rejects.toThrow('SOLANA_LENDING_PROTOCOL_UNSUPPORTED');
  });

  it('keeps the protocol that answered when the other one cannot be read, with a closed reason code', async () => {
    loopback({ jupiterDown: true });
    const read = await solanaLendingMarketsRead(BOTH);
    expect(read.markets.length).toBe(3);
    expect(read.unavailable).toHaveLength(1);
    expect(read.unavailable[0]).toMatchObject({ protocol: 'jupiter-lend', reason: expect.stringMatching(/^[A-Z][A-Z0-9_]{2,80}$/) });
  });

  it('discovers the owner\'s positions through the allowlisted getProgramAccounts lookups, labelled MOCKED', async () => {
    const { kamino, jupiter, calls } = loopback(), owner = createMockedSolanaWallet().owner;
    kamino.seedObligation(owner, { deposits: [{ reserve: SOL_RESERVE, liquidity: 2n * SOL }] });
    jupiter.fundWallet(owner, SOL);
    jupiter.createPosition(owner, 1, { collateral: SOL, debt: 10_000_000n });
    const read = await solanaLendingPositionsRead(BOTH, owner);
    expect(read).toMatchObject({ complete: true, notices: [], provenance: { 'kamino-lend': 'MOCKED', 'jupiter-lend': 'MOCKED' } });
    expect(read.positions.map(p => [p.protocol, p.view.model, p.manageable])).toEqual([['kamino-lend', 'KAMINO_OBLIGATION', true], ['jupiter-lend', 'JUPITER_VAULT', true]]);
    expect(calls.filter(c => c.method === 'getProgramAccounts').map(c => c.path).sort()).toEqual(['/jupiter-lend-rpc', '/kamino-rpc']);
    expect(solanaLendingJson(read)).toEqual(read);
    await expect(solanaLendingPositionsRead(BOTH, 'not-an-owner')).rejects.toThrow('SOLANA_LENDING_OWNER_INVALID');
  });

  it('says which accounts a Kamino deposit would meet, an empty second one too, and a claim reads them again whatever is kept', async () => {
    const { kamino } = loopback(), { owner } = createMockedSolanaWallet(), read = kaminoAccounts(KAMINO), full = kamino.seedObligation(owner, { deposits: [{ reserve: SOL_RESERVE, liquidity: SOL }] });
    expect(await read(owner)).toEqual({ accounts: [{ id: full, usable: true }], complete: true, opens: true });
    const empty = kamino.seedObligation(owner, { id: 1, deposits: [] }), now = await read(owner);
    expect(now.accounts.map(({ id }) => id).sort()).toEqual([full, empty].sort()); expect((await solanaLendingPositionsRead(KAMINO, owner)).kaminoDeposits).toMatchObject({ complete: true, opens: true });
  });

  it('compares markets deterministically; MOCKED reads never rank, the disabled protocol is a note; a malformed query is refused', async () => {
    loopback();
    const comparison = await solanaLendingComparisonRead(KAMINO, { operation: 'supply', mint: USDC_MINT, amount: '1000000' });
    expect(comparison).toMatchObject({ rule: 'HIGHEST_BASE_SUPPLY_APR_THEN_LIQUIDITY', leader: null, query: { operation: 'supply', mint: USDC_MINT, amount: '1000000' } });
    expect(comparison.candidates.map(c => c.marketId)).toEqual(['kamino-main-usdc']);
    expect(comparison.candidates[0]).toMatchObject({ eligible: false, rank: null, reasons: expect.arrayContaining(['NOT_A_CHAIN_READ']) });
    expect(comparison.notes).toEqual(expect.arrayContaining(['NO_ELIGIBLE_MARKET', 'RATES_ARE_VARIABLE', 'PROTOCOL_UNAVAILABLE:jupiter-lend:JUPITER_LEND_PUBLIC_MAINNET_NOT_ENABLED']));
    for (const query of [{ operation: 'repay', mint: USDC_MINT }, { operation: 'supply', mint: 'x' }, { operation: 'supply', mint: USDC_MINT, amount: '0' },
      { operation: 'supply', mint: USDC_MINT, amount: '1.5' }, { operation: 'supply', mint: USDC_MINT, collateralMint: USDC_MINT }, { operation: 'borrow', mint: USDC_MINT, maxAgeSeconds: 0 }])
      await expect(solanaLendingComparisonRead(KAMINO, query as never), JSON.stringify(query)).rejects.toThrow('SOLANA_LENDING_COMPARISON_INVALID');
  });

  it('drops an owner\'s cached positions and the protocol\'s cached markets once a run of theirs settles, and nothing for a pending run', async () => {
    const { kamino, calls } = loopback(), owner = createMockedSolanaWallet().owner;
    kamino.seedObligation(owner, { deposits: [{ reserve: SOL_RESERVE, liquidity: 2n * SOL }] });
    await solanaLendingPositionsRead(KAMINO, owner, ['kamino-lend']);
    await solanaLendingMarketsRead(KAMINO, ['kamino-lend']);
    const count = calls.length, run = (verdict: string, protocol = 'kamino-lend') => ({ id: 'kamino-' + 'a'.repeat(32), protocol, verdict, review: { owner } });
    for (const value of [run('PENDING'), run('RECONCILED', 'aave-v3'), { ...run('RECONCILED'), review: { owner: 'not-an-owner' } }, null, 'RECONCILED', { ok: false, code: 'X' }])
      expect(forgetSolanaLendingReadsAfter(value)).toBe(false);
    await solanaLendingPositionsRead(KAMINO, owner, ['kamino-lend']);
    await solanaLendingMarketsRead(KAMINO, ['kamino-lend']);
    expect(calls).toHaveLength(count);
    for (const verdict of ['RECONCILED', 'DIVERGENT', 'NOT_EXECUTED']) {
      expect(forgetSolanaLendingReadsAfter(run(verdict))).toBe(true);
      const before = calls.length;
      await solanaLendingPositionsRead(KAMINO, owner, ['kamino-lend']);
      expect(calls.filter(c => c.method === 'getProgramAccounts').length).toBeGreaterThan(0);
      expect(calls.length).toBeGreaterThan(before);
      const afterPositions = calls.length;
      await solanaLendingMarketsRead(KAMINO, ['kamino-lend']);
      expect(calls.length).toBeGreaterThan(afterPositions);
    }
  });

  it('keeps a read within its 10 s budget (closed timeout code, under the Dashboard\'s 12 s) and caches a partial answer 5 s and a complete one 30 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(Date.parse('2026-11-29T04:00:00.000Z'));
    const kamino = createMockedKaminoChain();
    let hang = true, rpcCalls = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname, request = JSON.parse(String(init.body)) as { id: number; method: string; params: unknown[] };
      rpcCalls++;
      if (path === '/jupiter-lend-rpc' && hang) return new Promise<Response>(() => undefined);
      if (path !== '/kamino-rpc') return new Response('no route', { status: 404 });
      return new Response(json({ jsonrpc: '2.0', id: request.id, result: await kamino.rpc(request.method, request.params ?? []) }));
    }));
    const pending = solanaLendingMarketsRead(BOTH);
    await vi.advanceTimersByTimeAsync(10_000);
    const read = await pending;
    expect(read.markets.map(m => m.protocol)).toEqual(['kamino-lend', 'kamino-lend', 'kamino-lend']);
    expect(read.unavailable).toEqual([{ protocol: 'jupiter-lend', reason: 'SOLANA_LENDING_READ_TIMEOUT' }]);
    // The partial (timed-out) protocol is re-read after 5 s; the complete one (answered at once, at 0 s) stays cached for 30 s.
    hang = false;
    let calls = rpcCalls;
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await solanaLendingMarketsRead(BOTH)).toEqual(read);
    expect(rpcCalls).toBe(calls);
    await vi.advanceTimersByTimeAsync(1_500);
    const jupiterAgain = await solanaLendingMarketsRead(BOTH, ['jupiter-lend']);
    expect(rpcCalls).toBeGreaterThan(calls);
    expect(jupiterAgain.unavailable).toEqual([{ protocol: 'jupiter-lend', reason: expect.stringMatching(/^[A-Z][A-Z0-9_]{2,80}$/) }]);
    calls = rpcCalls;
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await solanaLendingMarketsRead(BOTH, ['kamino-lend'])).markets).toEqual(read.markets);
    expect(rpcCalls).toBe(calls);
    await vi.advanceTimersByTimeAsync(5_000);
    await solanaLendingMarketsRead(BOTH, ['kamino-lend']);
    expect(rpcCalls).toBeGreaterThan(calls);
  });
});

describe('Solana lending shared reads: an abandoned local read leaves nothing queued', () => {
  it('passes the budget signal with each call, so calls still queued on the paced transport when the budget is spent are never sent', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(Date.parse('2026-11-29T04:00:00.000Z'));
    const owner = createMockedSolanaWallet().owner, jupiter = createMockedJupiterLendChain({ nowSeconds: NOW_S }), sent: string[] = [];
    jupiter.fundWallet(owner, SOL);
    // Two position NFTs: discovery issues both Position lookups at once, so the second waits in the transport's queue behind the first.
    jupiter.createPosition(owner, 1, { collateral: SOL });
    jupiter.createPosition(owner, 2, { collateral: SOL });
    let release: () => void = () => undefined;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body)) as { id: number; method: string; params: unknown[] };
      sent.push(request.method);
      if (request.method === 'getProgramAccounts' && sent.filter(m => m === 'getProgramAccounts').length === 1) await new Promise<void>(resolve => { release = resolve; });
      return new Response(json({ jsonrpc: '2.0', id: request.id, result: await jupiter.rpc(request.method, request.params ?? []) }));
    }));
    const pending = solanaLendingPositionsRead({ GRYLOO_JUPITER_LEND_HARNESS: 'MOCKED_LOOPBACK_ONLY' }, owner, ['jupiter-lend']);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await pending).notices).toEqual([{ protocol: 'jupiter-lend', reason: 'SOLANA_LENDING_READ_TIMEOUT', position: null }]);
    // The first lookup answers only after the budget: the queued second one reaches its turn with an aborted signal and is dropped, never sent.
    release();
    await vi.advanceTimersByTimeAsync(100);
    expect(sent.filter(m => m === 'getProgramAccounts')).toHaveLength(1);
  });
});

describe('Solana lending shared reads on a cloud runtime (the flow\'s own gates and transport)', () => {
  const CLOUD = { API_BASE_URL: 'https://api.flofi.test', API_AUTH_TOKEN: 'test-bearer' };
  function api(answers: Record<string, unknown>) {
    const requests: { path: string; args: unknown; authorization: string | null }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: URL | string, init: RequestInit) => {
      const path = new URL(String(url)).pathname, headers = new Headers(init.headers);
      requests.push({ path, args: (JSON.parse(String(init.body)) as { args: unknown }).args, authorization: headers.get('authorization') });
      return Object.hasOwn(answers, path) ? Response.json(answers[path]) : Response.json({ ok: false, code: 'FLOW_NOT_FOUND' }, { status: 404 });
    }));
    return requests;
  }
  const market = (protocol: string, marketId: string) => ({ protocol, marketId, provenance: 'PUBLIC_READ_ONLY', supplyAprBps: 512, slot: 1, observedAt: '2026-11-29T04:00:00.000Z' });

  it('reads markets through each protocol\'s flow, keeping only that protocol\'s well-formed views and closed codes (the backend\'s DISABLED code included)', async () => {
    const requests = api({
      '/v1/flows/kamino-lending/markets': { ok: true, value: { markets: [market('kamino-lend', 'kamino-main-sol'), market('jupiter-lend', 'jupiter-lend-earn-sol'),
        { protocol: 'kamino-lend' }, 'junk'], unavailable: [{ protocol: 'kamino-lend', reason: 'provider said: rate limited' }, { protocol: 'jupiter-lend', reason: 'OTHER' }] } },
      '/v1/flows/jupiter-lend/markets': { ok: false, code: 'JUPITER_LEND_PUBLIC_MAINNET_NOT_ENABLED' },
    });
    const read = await solanaLendingMarketsRead(CLOUD);
    expect(read).toEqual({ markets: [market('kamino-lend', 'kamino-main-sol')], unavailable: [{ protocol: 'kamino-lend', reason: 'SOLANA_LENDING_READ_FAILED' },
      { protocol: 'jupiter-lend', reason: 'JUPITER_LEND_PUBLIC_MAINNET_NOT_ENABLED' }] });
    expect(requests.map(r => [r.path, r.args, r.authorization])).toEqual([['/v1/flows/kamino-lending/markets', [], 'Bearer test-bearer'],
      ['/v1/flows/jupiter-lend/markets', [], 'Bearer test-bearer']]);
  });

  it('remembers a disabled protocol (the runtime\'s DISABLED code, or FLOW_NOT_FOUND from an API predating this build) for 60 s, for markets and positions', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-11-29T04:00:00.000Z'));
    const owner = createMockedSolanaWallet().owner;
    const requests = api({ '/v1/flows/kamino-lending/markets': { ok: false, code: 'KAMINO_LENDING_PUBLIC_MAINNET_NOT_ENABLED' } });
    const first = await solanaLendingMarketsRead(CLOUD);
    // jupiter-lend is unknown to this (older) API: FLOW_NOT_FOUND reads as the flow being off, never as a failed read.
    expect(first).toEqual({ markets: [], unavailable: [{ protocol: 'kamino-lend', reason: 'KAMINO_LENDING_PUBLIC_MAINNET_NOT_ENABLED' },
      { protocol: 'jupiter-lend', reason: 'JUPITER_LEND_PUBLIC_MAINNET_NOT_ENABLED' }] });
    expect(requests).toHaveLength(2);
    // Neither markets (after their own 5 s cache) nor any owner's positions ask the runtime again within 60 s.
    vi.setSystemTime(Date.parse('2026-11-29T04:00:30.000Z'));
    expect(await solanaLendingMarketsRead(CLOUD)).toEqual(first);
    expect(await solanaLendingPositionsRead(CLOUD, owner)).toEqual({ positions: [], complete: false, provenance: {}, notices: [
      { protocol: 'kamino-lend', reason: 'KAMINO_LENDING_PUBLIC_MAINNET_NOT_ENABLED', position: null },
      { protocol: 'jupiter-lend', reason: 'JUPITER_LEND_PUBLIC_MAINNET_NOT_ENABLED', position: null }] });
    expect(requests).toHaveLength(2);
    vi.setSystemTime(Date.parse('2026-11-29T04:01:01.000Z'));
    await solanaLendingMarketsRead(CLOUD);
    expect(requests).toHaveLength(4);
  });

  it('takes the Kamino accounts of an API only whole: a malformed list, or none from an older one, is no list', async () => {
    const owner = createMockedSolanaWallet().owner, whole = { accounts: [{ obligation: 'A', usable: true }, { obligation: 'B', usable: false }], complete: true, opens: true };
    const read = async (kaminoDeposits: unknown) => { forgetSolanaLendingReads(); api({ '/v1/flows/kamino-lending/positions': { ok: true, value: { positions: [], notices: [], provenance: 'PUBLIC_READ_ONLY', ...kaminoDeposits === undefined ? {} : { kaminoDeposits } } } }); return (await solanaLendingPositionsRead(CLOUD, owner, ['kamino-lend'])).kaminoDeposits; };
    expect(await read(whole)).toEqual(whole);
    for (const wrong of [undefined, null, { ...whole, complete: 'yes' }, { ...whole, opens: undefined }, { ...whole, accounts: [{ obligation: 'A' }] }, { ...whole, accounts: 'A' }]) expect(await read(wrong)).toBeUndefined();
  });
  it('reads positions through each flow with the owner in the body only; a malformed or failed answer is a closed notice, never a position', async () => {
    const owner = createMockedSolanaWallet().owner, position = { protocol: 'kamino-lend', marketId: 'kamino-main-sol', manageable: true, view: { model: 'KAMINO_OBLIGATION' } };
    const requests = api({
      '/v1/flows/kamino-lending/positions': { ok: true, value: { positions: [position, { protocol: 'jupiter-lend', view: {} }, { protocol: 'kamino-lend' }],
        notices: [{ protocol: 'kamino-lend', reason: 'KAMINO_LEND_POSITION_READ_ONLY', position: 'x' }], provenance: 'PUBLIC_READ_ONLY' } },
      '/v1/flows/jupiter-lend/positions': { ok: true, value: { positions: 'all of them' } },
    });
    const read = await solanaLendingPositionsRead(CLOUD, owner);
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (dashboard, intentional addition): the read states when each protocol that answered was read.
    expect(read).toEqual({ positions: [position], complete: false, provenance: { 'kamino-lend': 'PUBLIC_READ_ONLY' },
      observedAt: { 'kamino-lend': expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/) }, notices: [
      { protocol: 'kamino-lend', reason: 'KAMINO_LEND_POSITION_READ_ONLY', position: 'x' }, { protocol: 'jupiter-lend', reason: 'SOLANA_LENDING_READ_INVALID', position: null }] });
    expect(requests.map(r => r.path)).toEqual(['/v1/flows/kamino-lending/positions', '/v1/flows/jupiter-lend/positions']);
    expect(requests.every(r => JSON.stringify(r.args) === JSON.stringify([owner]) && !r.path.includes(owner))).toBe(true);
    // An unreachable runtime is a closed notice as well.
    forgetSolanaLendingReads();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    const down = await solanaLendingPositionsRead(CLOUD, owner, ['kamino-lend']);
    expect(down).toEqual({ positions: [], complete: false, provenance: {}, notices: [{ protocol: 'kamino-lend', reason: 'CLOUD_API_UNAVAILABLE', position: null }] });
  });
});

describe('Solana lending positions cache on a cloud runtime: shared only within the caller\'s beta account', () => {
  const CLOUD = { API_BASE_URL: 'https://api.flofi.test', API_AUTH_TOKEN: 'test-bearer' };
  it('never hands one account\'s cached read (or refusal) of an owner to another account; forgetting the owner drops every account\'s entry', async () => {
    const { withBetaIdentity } = await import('../flight/beta-context');
    const owner = createMockedSolanaWallet().owner, position = { protocol: 'kamino-lend', marketId: 'kamino-main-sol', manageable: true, view: { model: 'KAMINO_OBLIGATION' } };
    const accounts: (string | null)[] = [];
    // The runtime applies its wallet binding check per beta account: account A is bound to the owner, account B is not.
    vi.stubGlobal('fetch', vi.fn(async (_url: URL | string, init: RequestInit) => {
      const account = new Headers(init.headers).get('x-flofi-beta-account');
      accounts.push(account);
      return Response.json(account === 'acct-a' ? { ok: true, value: { positions: [position], notices: [], provenance: 'PUBLIC_READ_ONLY' } }
        : { ok: false, code: 'BETA_WALLET_NOT_LINKED' });
    }));
    const as = (accountId: string) => withBetaIdentity({ accountId, sessionId: 'session-' + accountId }, () => solanaLendingPositionsRead(CLOUD, owner, ['kamino-lend']));
    const a = await as('acct-a');
    expect(a.positions).toEqual([position]);
    expect(await as('acct-a')).toEqual(a); // A's own read is cached (30 s) ...
    expect(accounts).toEqual(['acct-a']);
    // ... but B asks the runtime itself and gets its own refusal, never A's cached positions.
    const b = await as('acct-b');
    expect(b).toEqual({ positions: [], complete: false, provenance: {}, notices: [{ protocol: 'kamino-lend', reason: 'BETA_WALLET_NOT_LINKED', position: null }] });
    expect(accounts).toEqual(['acct-a', 'acct-b']);
    // A caller without an account (open mode) has its own entry too.
    await solanaLendingPositionsRead(CLOUD, owner, ['kamino-lend']);
    expect(accounts).toEqual(['acct-a', 'acct-b', null]);
    // After an operation settles, forgetting the owner drops every account's cached read of it.
    forgetSolanaLendingReads(owner);
    await as('acct-a'); await as('acct-b');
    expect(accounts).toEqual(['acct-a', 'acct-b', null, 'acct-a', 'acct-b']);
  });
});
