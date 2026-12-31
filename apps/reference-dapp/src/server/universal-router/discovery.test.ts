// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { UNIVERSAL_NETWORKS, type UniversalToken } from '@defi-workflow-engine/workflow-contracts';
import { createUniversalDiscovery } from './discovery.ts';
import type { UniversalHttp } from './http.ts';
import { parseDiscoveryRequest } from './requests.ts';
import { relayQuoteV3 } from './universal.test-harness.ts';

/** Live provider answers recorded read-only on 2026-10-25 (random addresses). */
const fixture = (name: string): { request?: Record<string, string>; response: unknown } => {
  const read = JSON.parse(readFileSync(new URL(`../testdata/universal/${name}.json`, import.meta.url), 'utf8')) as { request?: Record<string, string>; response: Record<string, unknown> };
  return name.startsWith('relay-') ? { ...read, response: relayQuoteV3(read.response) } : read;
};
const SOL_USDC: UniversalToken = { chainId: UNIVERSAL_NETWORKS.solana.chain, kind: 'TOKEN', address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6, symbol: 'USDC' };
const BASE_USDC: UniversalToken = { chainId: UNIVERSAL_NETWORKS.base.chain, kind: 'TOKEN', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6, symbol: 'USDC' };
const ARB_USDC: UniversalToken = { chainId: UNIVERSAL_NETWORKS['arbitrum-one'].chain, kind: 'TOKEN', address: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', decimals: 6, symbol: 'USDC' };
function http(routes: Record<string, unknown | (() => never)>): UniversalHttp {
  const answer = async (url: string) => {
    const key = Object.keys(routes).find(k => url.includes(k));
    if (!key) throw new Error('UNIVERSAL_PROVIDER_UNAVAILABLE');
    const value = routes[key];
    return typeof value === 'function' ? (value as () => never)() : value;
  };
  return { get: answer, post: answer };
}
const relay = fixture('relay-sol-base'), deadline = (relay.response as { protocol: { v2: { orderData: { output: { deadline: number } } } } }).protocol.v2.orderData.output.deadline;
const now = () => new Date((deadline - 7 * 86_400 + 30) * 1000);

describe('Relay Auto slippage uses the verified route', () => {
  const request = { source: 'solana', destination: 'base', inputToken: SOL_USDC, outputToken: BASE_USDC, amount: '20000000', slippageBps: 100,
    owner: relay.request!.user, recipient: relay.request!.recipient, providers: ['relay'], recommendSlippage: true };

  it('omits the request limit and exposes the recommendation from the verified quote', async () => {
    const post = vi.fn(async () => relay.response);
    const d = createUniversalDiscovery({ now, http: { post, get: vi.fn() } });
    const r = parseDiscoveryRequest(request), result = await d.discover(r, r.providers);
    expect(post.mock.calls).toHaveLength(1);
    expect(post).toHaveBeenCalledWith(expect.stringContaining('/quote/v3'), expect.not.objectContaining({ slippageTolerance: expect.anything() }), undefined, expect.anything());
    expect(result.candidates).toMatchObject([{ provider: 'relay', status: 'EXECUTABLE', recommendedSlippageBps: 200, minimumOutput: '19574715' }]);
  });

  it.each([null, '0', '50', '501', '1.5', 200])('offers no recommendation if the metadata or its checked floor is invalid (%s)', async total => {
    const raw = structuredClone(relay.response) as { details: { slippageTolerance: { total: unknown } } };
    raw.details.slippageTolerance.total = total;
    const d = createUniversalDiscovery({ now, http: http({ 'api.relay.link': raw }) });
    const r = parseDiscoveryRequest(request), result = await d.discover(r, r.providers);
    expect(result.candidates[0]?.recommendedSlippageBps).toBeUndefined();
    expect(result.recommended).toBeNull();
  });

  it('keeps the exact Manual bounds and refuses automatic requests for comparison providers', () => {
    const { recommendSlippage, ...manual } = request;
    for (const slippageBps of [250, 500]) expect(parseDiscoveryRequest({ ...manual, slippageBps })).toMatchObject({ slippageBps });
    expect(() => parseDiscoveryRequest({ ...manual, slippageBps: 501 })).toThrow('UNIVERSAL_REQUEST_SLIPPAGE_INVALID');
    expect(() => parseDiscoveryRequest({ ...manual, recommendSlippage, providers: ['lifi'] })).toThrow('UNIVERSAL_REQUEST_SLIPPAGE_INVALID');
  });
});

describe('BUILD-CROSSCHAIN-UNIVERSAL-001 route discovery', () => {
  it('Solana USDC → Base USDC: Relay executable (recommended), LI.FI and Mayan live quotes with their reasons, Across has no Solana route', async () => {
    const discovery = createUniversalDiscovery({ now, http: http({ 'api.relay.link/quote': relay.response, 'li.quest': fixture('lifi-routes-sol-base').response,
      'price-api.mayan.finance': fixture('mayan-quote-sol-base').response }) });
    const result = await discovery.discover({ source: UNIVERSAL_NETWORKS.solana, destination: UNIVERSAL_NETWORKS.base, inputToken: SOL_USDC, outputToken: BASE_USDC, amount: '20000000',
      slippageBps: 200, owner: String(relay.request!.user), recipient: String(relay.request!.recipient) });
    expect(result.status).toBe('EXECUTABLE');
    expect(result.candidates[result.recommended!]).toMatchObject({ provider: 'relay', status: 'EXECUTABLE', executableBy: 'UNIVERSAL_ROUTER', minimumOutput: '19574715' });
    const lifi = result.candidates.filter(c => c.provider === 'lifi');
    expect(lifi.length).toBeGreaterThan(2);
    expect(lifi.every(c => c.status === 'LIVE_QUOTE' && c.reason === 'LIFI_BRIDGE_VERIFIER_NOT_IMPLEMENTED')).toBe(true);
    expect(lifi.find(c => c.bridge === 'relaydepository')?.fees.find(f => f.label === 'LIFI Fixed Fee')).toMatchObject({ amount: '50000', included: true, symbol: 'USDC' });
    expect(result.candidates.filter(c => c.provider === 'mayan').map(c => [c.bridge, c.status, c.expectedOutput])).toEqual([['mayan-fast_mctp', 'LIVE_QUOTE', '19987524'],
      ['mayan-mctp', 'LIVE_QUOTE', '18993634']]);
    expect(result.candidates.find(c => c.provider === 'across')).toMatchObject({ status: 'NO_ROUTE', reason: 'ACROSS_NETWORK_UNSUPPORTED' });
  });
  it('quotes on certified pairs still require transaction validation before execution', async () => {
    const lifi = { routes: [{ id: 'route-1', fromChainId: 8453, toChainId: 42161, fromAmount: '10000000', fromToken: BASE_USDC, toToken: ARB_USDC, toAmount: '9990000', toAmountMin: '9990000', steps: [{ tool: 'across', estimate: { executionDuration: 4, feeCosts: [] } }] }] };
    const across = { inputAmount: '10000000', inputToken: { ...BASE_USDC, chainId: 8453 }, outputToken: { ...ARB_USDC, chainId: 42161 }, crossSwapType: 'bridgeableToBridgeable', expectedOutputAmount: '9995000', minOutputAmount: '9995000', expectedFillTime: 2, id: 'q-1' };
    const discovery = createUniversalDiscovery({ http: http({ 'api.relay.link/quote': { __httpStatus: 400, __body: { message: 'No routes found' } }, 'li.quest': lifi, 'app.across.to': across,
      'price-api.mayan.finance': { quotes: [] } }) });
    const result = await discovery.discover({ source: UNIVERSAL_NETWORKS.base, destination: UNIVERSAL_NETWORKS['arbitrum-one'], inputToken: BASE_USDC, outputToken: ARB_USDC,
      amount: '10000000', slippageBps: 50 });
    expect(result.quoteSubjects).toBe('PUBLIC_QUOTE_SUBJECT');
    expect(result.candidates.filter(c => c.status === 'EXECUTABLE').map(c => [c.provider, c.executableBy])).toEqual([]);
    expect(result.candidates.filter(c => c.status === 'LIVE_QUOTE').map(c => c.provider)).toEqual(['across', 'lifi']);
    expect(result.recommended).toBeNull();
    expect(result.candidates.find(c => c.provider === 'relay')).toMatchObject({ status: 'NO_ROUTE', reason: 'RELAY_NO_ROUTE' });
  });
  it('BUILD-FLOFI-MAINNET-EXEC-002: Base WETH → Arbitrum One USDC (live Relay answer, 2026-11-13) is executable: FloFi pays the native order itself (unwrap, then deposit)', async () => {
    const weth = fixture('relay-base-arb-weth'), order = (weth.response as { protocol: { v2: { orderData: { output: { deadline: number } } } } }).protocol.v2.orderData.output;
    const BASE_WETH: UniversalToken = { chainId: UNIVERSAL_NETWORKS.base.chain, kind: 'TOKEN', address: '0x4200000000000000000000000000000000000006', decimals: 18, symbol: 'WETH' };
    const discovery = createUniversalDiscovery({ now: () => new Date((order.deadline - 7 * 86_400 + 30) * 1000), http: http({ 'api.relay.link/quote': weth.response,
      'li.quest': { routes: [] }, 'app.across.to': { __httpStatus: 400, __body: { message: 'No route' } }, 'price-api.mayan.finance': { quotes: [] } }) });
    const result = await discovery.discover({ source: UNIVERSAL_NETWORKS.base, destination: UNIVERSAL_NETWORKS['arbitrum-one'], inputToken: BASE_WETH, outputToken: ARB_USDC,
      amount: '900000000000000', slippageBps: 100, owner: String(weth.request!.user), recipient: String(weth.request!.recipient) });
    // The verified native-ETH order, paid by the owner's own unwrap on the pinned WETH9 and FloFi's exact native deposit (Relay's router is not used).
    const relay = result.candidates.find(c => c.provider === 'relay');
    expect(relay).toMatchObject({ status: 'EXECUTABLE', executableBy: 'UNIVERSAL_ROUTER', expectedOutput: '1785466', minimumOutput: '1767612' });
    expect(result.recommended).toBe(result.candidates.indexOf(relay!));
  });
  it('an unreachable provider is TEMPORARILY_UNAVAILABLE; Mayan does not serve Robinhood Chain', async () => {
    const discovery = createUniversalDiscovery({ http: http({}) });
    const result = await discovery.discover({ source: UNIVERSAL_NETWORKS.solana, destination: UNIVERSAL_NETWORKS.robinhood, inputToken: SOL_USDC,
      outputToken: { chainId: UNIVERSAL_NETWORKS.robinhood.chain, kind: 'TOKEN', address: '0x5fc5360d0400a0fd4f2af552add042d716f1d168', decimals: 6, symbol: 'USDG' }, amount: '20000000', slippageBps: 50 });
    expect(result.candidates.map(c => [c.provider, c.status, c.reason])).toEqual([['relay', 'TEMPORARILY_UNAVAILABLE', 'UNIVERSAL_PROVIDER_UNAVAILABLE'],
      ['lifi', 'TEMPORARILY_UNAVAILABLE', 'UNIVERSAL_PROVIDER_UNAVAILABLE'], ['mayan', 'NO_ROUTE', 'MAYAN_NETWORK_UNSUPPORTED'], ['across', 'NO_ROUTE', 'ACROSS_NETWORK_UNSUPPORTED']]);
    expect(result.status).toBe('TEMPORARILY_UNAVAILABLE');
  });
  it('Mayan is asked with the SDK version it serves; a version refusal is availability, never "no route"', async () => {
    const urls: string[] = [];
    const recording = (routes: Record<string, unknown>): UniversalHttp => { const inner = http(routes); return { get: async url => { urls.push(url); return inner.get(url); }, post: inner.post }; };
    const refused = createUniversalDiscovery({ http: recording({ 'price-api.mayan.finance': { __httpStatus: 406, __body: { code: 'SDK_VERSION_TOO_OLD', msg: 'Upgrade sdk' } } }) });
    const result = await refused.discover({ source: UNIVERSAL_NETWORKS.solana, destination: UNIVERSAL_NETWORKS.base, inputToken: SOL_USDC, outputToken: BASE_USDC, amount: '20000000',
      slippageBps: 50 }, ['mayan']);
    expect(result.candidates.map(c => [c.provider, c.status, c.reason])).toEqual([['mayan', 'TEMPORARILY_UNAVAILABLE', 'MAYAN_API_VERSION_REJECTED']]);
    expect(new URL(urls[0]!).searchParams.get('sdkVersion')).toBe('16_2_0');
  });
});

it.each([
  [503, 'No route', 'TEMPORARILY_UNAVAILABLE', 'RELAY_HTTP_503'],
  [401, 'Unauthorized', 'TEMPORARILY_UNAVAILABLE', 'RELAY_HTTP_401'],
  [429, 'No route', 'TEMPORARILY_UNAVAILABLE', 'RELAY_HTTP_429'],
  [400, 'Insufficient liquidity', 'INSUFFICIENT_LIQUIDITY', 'RELAY_INSUFFICIENT_LIQUIDITY'],
  [400, 'Amount is too low', 'BELOW_MINIMUM', 'RELAY_AMOUNT_TOO_LOW'],
  [400, 'Amount is too high', 'ABOVE_MAXIMUM', 'RELAY_AMOUNT_TOO_HIGH'],
  [400, 'No routes found', 'NO_ROUTE', 'RELAY_NO_ROUTE'],
])('provider HTTP %s (%s) has a distinct and honest result', async (status, message, expected, reason) => {
  const d = createUniversalDiscovery({ http: http({ 'api.relay.link': { __httpStatus: status, __body: { message } } }) });
  const result = await d.discover({ source: UNIVERSAL_NETWORKS.solana, destination: UNIVERSAL_NETWORKS.base, inputToken: SOL_USDC, outputToken: BASE_USDC, amount: '1000000', slippageBps: 100 }, ['relay']);
  expect(result.candidates[0]).toMatchObject({ status: expected, reason, executableBy: null });
  expect(result.recommended).toBeNull();
});

it('Mayan token identity includes chain and address, not just matching decimals', async () => {
  const raw = structuredClone(fixture('mayan-quote-sol-base').response) as { quotes: { toToken: { contract: string } }[] };
  raw.quotes.forEach(q => { q.toToken.contract = ARB_USDC.address!; });
  const d = createUniversalDiscovery({ http: http({ 'price-api.mayan.finance': raw }) });
  const result = await d.discover({ source: UNIVERSAL_NETWORKS.solana, destination: UNIVERSAL_NETWORKS.base, inputToken: SOL_USDC, outputToken: BASE_USDC, amount: '20000000', slippageBps: 100 }, ['mayan']);
  expect(result.candidates.every(c => c.status === 'NO_ROUTE' && c.reason === 'MAYAN_OUTPUT_MISMATCH')).toBe(true);
});

it('malformed provider responses cannot claim a quote or execution', async () => {
  const d = createUniversalDiscovery({ http: http({ 'li.quest': {}, 'price-api.mayan.finance': {}, 'app.across.to': {} }) });
  const result = await d.discover({ source: UNIVERSAL_NETWORKS.base, destination: UNIVERSAL_NETWORKS['arbitrum-one'], inputToken: BASE_USDC, outputToken: ARB_USDC, amount: '1000000', slippageBps: 100 }, ['lifi', 'mayan', 'across']);
  expect(result.candidates.every(c => c.status !== 'EXECUTABLE' && c.status !== 'LIVE_QUOTE' && c.executableBy === null)).toBe(true);
});

it.each([[[]], [null], [{}], ['ok']])('an answer of Relay that holds no quote (%j) is Relay not being read, never "no route"', async answer => {
  const d = createUniversalDiscovery({ http: http({ 'api.relay.link': answer }) });
  const result = await d.discover({ source: UNIVERSAL_NETWORKS.base, destination: UNIVERSAL_NETWORKS['arbitrum-one'], inputToken: BASE_USDC, outputToken: ARB_USDC, amount: '1000000', slippageBps: 100 }, ['relay']);
  expect(result.candidates).toMatchObject([{ provider: 'relay', status: 'TEMPORARILY_UNAVAILABLE', executableBy: null }]);
});

describe('BUILD-FLOFI-EXECUTION-PERFORMANCE-001 discovery window', () => {
  const request = { source: UNIVERSAL_NETWORKS.solana, destination: UNIVERSAL_NETWORKS.base, inputToken: SOL_USDC, outputToken: BASE_USDC, amount: '20000000',
    slippageBps: 200, owner: String(relay.request!.user), recipient: String(relay.request!.recipient) };
  type Behaviour = { readonly after: number; readonly value?: unknown; readonly hang?: true };
  /** Each provider answers after `after` ms (fake clock) or hangs until its request is aborted; every request's signal is recorded. */
  function timedHttp(routes: Record<string, Behaviour>, signals: Record<string, AbortSignal | undefined>): UniversalHttp {
    const answer = (url: string, options?: { signal?: AbortSignal }) => {
      const key = Object.keys(routes).find(k => url.includes(k));
      if (!key) return Promise.reject(new Error('UNIVERSAL_PROVIDER_UNAVAILABLE'));
      signals[key] = options?.signal;
      const b = routes[key]!;
      return new Promise((resolve, reject) => {
        const timer = b.hang ? undefined : setTimeout(() => resolve(b.value), b.after);
        options?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('UNIVERSAL_PROVIDER_UNAVAILABLE')); }, { once: true });
      });
    };
    return { get: (url, _h, o) => answer(url, o), post: (url, _b, _h, o) => answer(url, o) };
  }
  const lifi = fixture('lifi-routes-sol-base').response, mayan = fixture('mayan-quote-sol-base').response;
  const clockOf = () => () => Date.now();

  it('a hanging provider never hides the executable route: Relay answers, the others are compared for the window, the straggler is aborted', async () => {
    vi.useFakeTimers({ now: now() });
    try {
      const signals: Record<string, AbortSignal | undefined> = {};
      const discovery = createUniversalDiscovery({ now, clock: clockOf(), window: { deadlineMs: 12_000, compareMs: 1_500 },
        http: timedHttp({ 'api.relay.link/quote': { after: 400, value: relay.response }, 'li.quest': { after: 900, value: lifi },
          'price-api.mayan.finance': { after: 0, hang: true } }, signals) });
      const pending = discovery.discover(request);
      await vi.advanceTimersByTimeAsync(1_899);
      let settled = false; void pending.then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(2);
      const result = await pending;
      expect(result.completeness).toBe('PARTIAL');
      expect(result.pendingProviders).toEqual(['mayan']);
      expect(result.candidates[result.recommended!]).toMatchObject({ provider: 'relay', status: 'EXECUTABLE', executableBy: 'UNIVERSAL_ROUTER', minimumOutput: '19574715' });
      expect(result.candidates.find(c => c.provider === 'mayan')).toMatchObject({ status: 'TEMPORARILY_UNAVAILABLE', reason: 'MAYAN_DISCOVERY_WINDOW_ELAPSED', executableBy: null });
      expect(result.candidates.filter(c => c.provider === 'lifi').every(c => c.status === 'LIVE_QUOTE')).toBe(true);
      expect(result.timing).toMatchObject({ firstExecutableMs: 400, totalMs: 1_900 });
      expect(signals['price-api.mayan.finance']?.aborted).toBe(true);
    } finally { vi.useRealTimers(); }
  });
  it('logs each provider\'s answer time once per discovery (however many routes it returned) and names the provider still pending as a timeout', async () => {
    vi.useFakeTimers({ now: now() });
    const written: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { written.push(String(chunk)); return true; });
    try {
      const discovery = createUniversalDiscovery({ now, clock: clockOf(), window: { deadlineMs: 12_000, compareMs: 1_500 },
        http: timedHttp({ 'api.relay.link/quote': { after: 400, value: relay.response }, 'li.quest': { after: 900, value: lifi },
          'price-api.mayan.finance': { after: 0, hang: true } }, {}) });
      const pending = discovery.discover(request, ['relay', 'lifi', 'mayan']);
      await vi.advanceTimersByTimeAsync(1_901);
      const result = await pending;
      const lines = written.join('').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
      const windows = lines.filter(line => line.event === 'quote.discovery_window'), results = lines.filter(line => line.event === 'quote.provider_result');
      expect(result.candidates.filter(c => c.provider === 'lifi').length).toBeGreaterThan(1);
      expect(windows).toHaveLength(1);
      expect(windows[0]).toMatchObject({ asked_providers: 'relay,lifi,mayan', pending_providers: 'mayan', answer_ms_relay: 400, answer_ms_lifi: 900, answer_ms_mayan: null,
        first_executable_ms: 400, window_deadline_ms: 12_000, duration_ms: 1_900, completeness: 'PARTIAL' });
      // The per-route lines keep main's content-free shape; timings live only on the one window line.
      expect(results).toHaveLength(result.candidates.length);
      expect(results.every(line => !('duration_ms' in line))).toBe(true);
    } finally { spy.mockRestore(); vi.useRealTimers(); }
  });

  it('every provider answering inside the window gives the COMPLETE result, unchanged from waiting for all', async () => {
    vi.useFakeTimers({ now: now() });
    try {
      const routes = { 'api.relay.link/quote': { after: 300, value: relay.response }, 'li.quest': { after: 500, value: lifi }, 'price-api.mayan.finance': { after: 700, value: mayan } };
      const windowed = createUniversalDiscovery({ now, clock: clockOf(), http: timedHttp(routes, {}) });
      const pending = windowed.discover(request);
      await vi.advanceTimersByTimeAsync(700);
      const result = await pending;
      expect(result.completeness).toBe('COMPLETE');
      expect(result.pendingProviders).toEqual([]);
      vi.useRealTimers();
      const plain = await createUniversalDiscovery({ now, http: http({ 'api.relay.link/quote': relay.response, 'li.quest': lifi, 'price-api.mayan.finance': mayan }) }).discover(request);
      expect(result.candidates).toEqual(plain.candidates);
      expect(result.recommended).toBe(plain.recommended);
    } finally { vi.useRealTimers(); }
  });

  it('without an executable answer the deadline bounds the wait; a late Relay answer is discarded, never merged', async () => {
    vi.useFakeTimers({ now: now() });
    try {
      const discovery = createUniversalDiscovery({ now, clock: clockOf(), window: { deadlineMs: 6_500, compareMs: 1_000 },
        http: timedHttp({ 'api.relay.link/quote': { after: 9_000, value: relay.response }, 'li.quest': { after: 200, value: lifi } }, {}) });
      const pending = discovery.discover(request, ['relay', 'lifi']);
      await vi.advanceTimersByTimeAsync(6_500);
      const result = await pending;
      const snapshot = structuredClone(result);
      expect(result.recommended).toBeNull();
      expect(result.candidates.find(c => c.provider === 'relay')).toMatchObject({ status: 'TEMPORARILY_UNAVAILABLE', reason: 'RELAY_DISCOVERY_WINDOW_ELAPSED' });
      expect(result.status).toBe('LIVE_QUOTE');
      await vi.advanceTimersByTimeAsync(5_000);
      expect(result).toEqual(snapshot);
    } finally { vi.useRealTimers(); }
  });

  it('a rate-limited provider stays classified while another provider supplies the executable route', async () => {
    vi.useFakeTimers({ now: now() });
    try {
      const discovery = createUniversalDiscovery({ now, clock: clockOf(), http: timedHttp({ 'api.relay.link/quote': { after: 250, value: relay.response },
        'li.quest': { after: 100, value: { __httpStatus: 429, __body: { message: 'Too many requests' } } } }, {}) });
      const pending = discovery.discover(request, ['relay', 'lifi']);
      await vi.advanceTimersByTimeAsync(250);
      const result = await pending;
      expect(result.completeness).toBe('COMPLETE');
      expect(result.candidates.find(c => c.provider === 'lifi')).toMatchObject({ status: 'TEMPORARILY_UNAVAILABLE', reason: 'LIFI_HTTP_429' });
      expect(result.candidates[result.recommended!]?.provider).toBe('relay');
    } finally { vi.useRealTimers(); }
  });

  it('a provider that ignores cancellation and answers late, even with an executable route, is never merged or logged twice', async () => {
    vi.useFakeTimers({ now: now() });
    try {
      let lateResolved = false;
      // This transport ignores the abort signal entirely and resolves Relay's executable route long after the window closed.
      const stubborn: UniversalHttp = {
        get: async () => { throw new Error('UNIVERSAL_PROVIDER_UNAVAILABLE'); },
        post: url => new Promise(resolve => setTimeout(() => { lateResolved = true; resolve(url.includes('relay') ? relay.response : lifi); }, url.includes('relay') ? 9_000 : 100)),
      };
      const discovery = createUniversalDiscovery({ now, clock: clockOf(), window: { deadlineMs: 6_500, compareMs: 1_000 }, http: stubborn });
      const pending = discovery.discover(request, ['relay', 'lifi']);
      await vi.advanceTimersByTimeAsync(6_500);
      const result = await pending, snapshot = JSON.stringify(result);
      expect(result.recommended).toBeNull();
      expect(result.pendingProviders).toEqual(['relay']);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(lateResolved).toBe(true);
      expect(JSON.stringify(result)).toBe(snapshot);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
  it('the caller cancelling aborts every provider request and returns no result', async () => {
    const signals: Record<string, AbortSignal | undefined> = {}, caller = new AbortController();
    const discovery = createUniversalDiscovery({ now, http: timedHttp({ 'api.relay.link/quote': { after: 0, hang: true }, 'li.quest': { after: 0, hang: true } }, signals) });
    const pending = discovery.discover(request, ['relay', 'lifi'], { signal: caller.signal });
    caller.abort();
    await expect(pending).rejects.toThrow('UNIVERSAL_DISCOVERY_CANCELLED');
    expect(signals['api.relay.link/quote']?.aborted && signals['li.quest']?.aborted).toBe(true);
  });

  it('refuses an incoherent window', () => {
    expect(() => createUniversalDiscovery({ http: http({}), window: { deadlineMs: 1_000, compareMs: 2_000 } })).toThrow('UNIVERSAL_DISCOVERY_WINDOW_INVALID');
  });
});

it('BUILD-FLOFI-MAYAN-INTEGRATION-001: FAST_MCTP compares executable bridges and unexpired orders at their provable floors', async () => {
  // Recorded live (read-only): Swift, then FAST_MCTP with standard finality, no Circle fee, no auction, no relayer.
  const raw = fixture('mayan-quote-sol-base-direct').response as { quotes: Record<string, unknown>[] };
  const ask = (response: unknown, slippageBps = 100) => createUniversalDiscovery({ now: () => new Date(1797300300000), http: http({ 'price-api.mayan.finance': response }) })
    .discover({ source: UNIVERSAL_NETWORKS.solana, destination: UNIVERSAL_NETWORKS.base, inputToken: SOL_USDC, outputToken: BASE_USDC, amount: '20000000', slippageBps }, ['mayan']);
  const result = await ask(raw);
  // Floor: (20000000 - 5999 redeem fee) minus FastMCTP's protocol fee at its 1% cap; Mayan's own (higher) minimum is never used as a guarantee.
  expect(result.candidates.map(c => [c.bridge, c.status, c.executableBy, c.expectedOutput, c.minimumOutput, c.reason])).toEqual([
    // BUILD-FLOFI-MULTICHAIN-AUTOMATION-001: the Swift order is executable too, on its own on-chain minimum (here the higher guarantee).
    ['mayan-swift', 'EXECUTABLE', 'UNIVERSAL_ROUTER', '19978664', '19978664', null], ['mayan-fast_mctp', 'EXECUTABLE', 'UNIVERSAL_ROUTER', '19988002', '19794061', null]]);
  expect(result.candidates[1]!.fees.map(f => [f.label, f.amount])).toEqual([['Mayan redeem relayer fee', '5999'], ['Mayan protocol fee (estimate, at most 1%)', '5999']]);
  // The automatic choice is the highest guaranteed minimum: here the Swift order's.
  expect(result.candidates[result.recommended!]).toMatchObject({ provider: 'mayan', bridge: 'mayan-swift' });
  // A tighter slippage bound than the provable floor allows: shown, never executable.
  expect((await ask(raw, 50)).candidates.find(c => c.bridge === 'mayan-fast_mctp')).toMatchObject({ status: 'LIVE_QUOTE', reason: 'MAYAN_MINIMUM_BELOW_SLIPPAGE', executableBy: null });
  for (const patch of [{ deadline64: '1797300300' }, { deadline64: '9007199254740992' }, { refundRelayerFee64: '20000000' }]) {
    expect((await ask({ quotes: [{ ...raw.quotes[1], hasAuction: true, ...patch }] }, 300)).candidates).toMatchObject([{ status: 'LIVE_QUOTE', executableBy: null }]);
  }
  // BUILD-FLOFI-MULTICHAIN-COVERAGE-001: an auction quote is the order mode, executable at its own on-chain minimum (Mayan's minAmountOut, 8 decimals).
  expect((await ask({ quotes: [{ ...raw.quotes[1], hasAuction: true }] }, 300)).candidates).toMatchObject([{ bridge: 'mayan-fast_mctp-auction', status: 'EXECUTABLE',
    executableBy: 'UNIVERSAL_ROUTER', minimumOutput: '19888092', expiresAt: new Date(1797300315000).toISOString() }]);
  for (const patch of [{ fastMctpMinFinality: 1000, circleMaxFee64: '2200' }, { relayer: 'x' }, { referrerBps: 5 }, { gasDrop: 0.01 }]) {
    const quote = { ...raw.quotes[1], ...patch };
    expect((await ask({ quotes: [quote] })).candidates).toMatchObject([{ status: 'LIVE_QUOTE', reason: 'MAYAN_ROUTE_NOT_EXECUTABLE', executableBy: null }]);
  }
  // An expectation above the net input (or below the floor) cannot be the direct mode.
  expect((await ask({ quotes: [{ ...raw.quotes[1], expectedAmountOutBaseUnits: '19994002' }] })).candidates).toMatchObject([{ status: 'LIVE_QUOTE', reason: 'MAYAN_QUOTE_INCONSISTENT' }]);
});
