// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIVE_QUOTE_DEBOUNCE_MS, BUILD_ESTIMATE_TIMEOUT_MS, buildEstimateFailureMessage, buildEstimateFailureReference, quoteOnlyEstimateMessage, requestBuildEstimate, type BuildEstimate, type BuildEstimateResult } from './build-estimate';
import type { DiscoveryResult } from '../server/universal-router/discovery';
import { deferred } from '../test-utils/hook-harness';
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const result: BuildEstimateResult = { ok: true, estimate: { workflowHash: '0x' + 'a'.repeat(64), nodeId: 'node-002', chain: 'eip155:84532', provider: 'Uniswap V3', expected: '0.001', minimum: '0.000995', symbol: 'WETH', slippageBps: 50, expiresAt: '2099-01-01T00:00:00Z' } };
describe('cancellable Build estimate requests', () => {
  it('UX-007: the live-quote debounce is a short named constant (150–250 ms)', () => {
    expect(LIVE_QUOTE_DEBOUNCE_MS).toBe(200);
    expect(LIVE_QUOTE_DEBOUNCE_MS).toBeGreaterThanOrEqual(150); expect(LIVE_QUOTE_DEBOUNCE_MS).toBeLessThanOrEqual(250);
  });
  it('debounces and publishes one successful response', async () => {
    const load = vi.fn().mockResolvedValue(result), publish = vi.fn(); requestBuildEstimate(load, publish);
    await vi.advanceTimersByTimeAsync(LIVE_QUOTE_DEBOUNCE_MS - 1); expect(load).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); expect(load).toHaveBeenCalledOnce(); expect(publish).toHaveBeenCalledExactlyOnceWith(result);
    await vi.advanceTimersByTimeAsync(20_000); expect(publish).toHaveBeenCalledOnce();
  });
  it('cancels before debounce without loading', async () => {
    const load = vi.fn(), publish = vi.fn(), cancel = requestBuildEstimate(load, publish); cancel();
    await vi.advanceTimersByTimeAsync(20_000); expect(load).not.toHaveBeenCalled(); expect(publish).not.toHaveBeenCalled();
  });
  it('aborts an in-flight request and ignores completion after cancellation', async () => {
    const pending = deferred<BuildEstimateResult>(), publish = vi.fn(); let signal!: AbortSignal;
    const cancel = requestBuildEstimate(s => { signal = s; return pending.promise; }, publish);
    await vi.advanceTimersByTimeAsync(350); cancel(); expect(signal.aborted).toBe(true);
    pending.resolve(result); await Promise.resolve(); expect(publish).not.toHaveBeenCalled();
  });
  it('aborts on timeout and never publishes the late result', async () => {
    const pending = deferred<BuildEstimateResult>(), publish = vi.fn(); let signal!: AbortSignal;
    requestBuildEstimate(s => { signal = s; return pending.promise; }, publish);
    await vi.advanceTimersByTimeAsync(BUILD_ESTIMATE_TIMEOUT_MS + 350); expect(signal.aborted).toBe(true);
    expect(publish).toHaveBeenCalledExactlyOnceWith({ ok: false, code: 'ESTIMATE_TIMEOUT' });
    pending.resolve(result); await Promise.resolve(); expect(publish).toHaveBeenCalledOnce();
  });
  it('allows a 12-second cold runtime quote within the Canvas deadline', async () => {
    const publish = vi.fn(); let signal!: AbortSignal;
    requestBuildEstimate(s => { signal = s; return new Promise(resolve => setTimeout(() => resolve(result), 12_000)); }, publish);
    await vi.advanceTimersByTimeAsync(LIVE_QUOTE_DEBOUNCE_MS + 11_999);
    expect(signal.aborted).toBe(false); expect(publish).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); expect(publish).toHaveBeenCalledExactlyOnceWith(result);
  });
  it('reports failures without fabricating an estimate', async () => {
    const publish = vi.fn(); requestBuildEstimate(() => Promise.reject(Error('offline')), publish);
    await vi.advanceTimersByTimeAsync(350); expect(publish).toHaveBeenCalledExactlyOnceWith({ ok: false, code: 'ESTIMATE_REQUEST_FAILED' });
  });
});

describe('BUILD-FLOFI-WALLET-UX-EXECUTION-FIX-001 quote failures are explained (T12/T22)', () => {
  it('names the cause for unsupported, dependent, test-network and inconsistent-network answers', () => {
    expect(buildEstimateFailureMessage('ESTIMATE_UNSUPPORTED')).toMatch(/not available for this action on this network/);
    expect(buildEstimateFailureMessage('ESTIMATE_DEPENDENCY_UNRESOLVED')).toMatch(/earlier step/);
    expect(buildEstimateFailureMessage('TEST_NETWORK_NOT_AVAILABLE')).toMatch(/Choose a mainnet/);
    expect(buildEstimateFailureMessage('STALE_CHAIN_HEAD')).toMatch(/did not answer consistently/);
    expect(buildEstimateFailureMessage('ESTIMATE_REQUEST_FAILED')).toMatch(/^FloFi could not reach its quote service/);
    expect(buildEstimateFailureMessage('RPC_RESPONSE_INVALID')).toMatch(/did not answer consistently/);
    expect(buildEstimateFailureMessage('ESTIMATE_RESPONSE_INVALID')).toBe('The quote did not match this swap. Try again.');
    for (const code of ['ESTIMATE_UNSUPPORTED', 'POOL_UNUSABLE', 'ESTIMATE_RESPONSE_INVALID', 'CLOUD_RUNTIME_NOT_CONFIGURED']) expect(buildEstimateFailureReference(code)).toBeNull();
  });
  it('a generic failure still says Quote unavailable, explains it and exposes its reference code', () => {
    expect(buildEstimateFailureMessage('ESTIMATE_UNAVAILABLE')).toMatch(/^Quote unavailable: the provider returned no usable quote/);
    expect(buildEstimateFailureReference('ESTIMATE_UNAVAILABLE')).toBe('ESTIMATE_UNAVAILABLE');
    expect(buildEstimateFailureReference('SOMETHING_NEW')).toBe('SOMETHING_NEW');
    expect(buildEstimateFailureReference('not a code')).toBeNull(); expect(buildEstimateFailureReference(undefined)).toBeNull();
  });
});

describe('KAN-129 quote-only estimate copy', () => {
  const token = (symbol: string, chain: string, address: string | null = null): DiscoveryResult['inputToken'] =>
    ({ chainId: chain, kind: address ? 'TOKEN' : 'NATIVE', address, decimals: 6, symbol });
  const quoteOnly = (sourceChain: string, symbol: string, reason: string | null = 'TRANSACTION_BUILDER_NOT_VERIFIED'): NonNullable<BuildEstimate['bridge']> => ({
    selected: 0, execution: 'QUOTE_ONLY',
    discovery: { format: 'flofi.universal-discovery.v1', sourceChain, destinationChain: 'eip155:42161',
      inputToken: token(symbol, sourceChain, symbol === 'SOL' ? null : 'mint'), outputToken: token('USDT', 'eip155:42161', '0x1'),
      amount: '1000000', observedAt: '2026-12-25T00:00:00.000Z', quoteSubjects: 'PUBLIC_QUOTE_SUBJECT', recommended: 0, status: 'LIVE_QUOTE',
      candidates: [{ provider: 'lifi', bridge: 'lifi', status: 'LIVE_QUOTE', executableBy: null, expectedOutput: '990000', minimumOutput: '980000',
        estimatedDurationSeconds: 30, fees: [], reason, quoteId: null }] },
  });
  it('keeps the existing quote-only sentence when the origin is already executable', () => {
    expect(quoteOnlyEstimateMessage(quoteOnly('eip155:8453', 'USDC'))).toBe('Estimate only: FloFi cannot execute this route yet.');
  });
  it('names the real Solana origins when USDG is quoted but not executable', () => {
    const text = quoteOnlyEstimateMessage(quoteOnly('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'USDG'));
    expect(text).toContain('Estimate only: FloFi cannot execute this route yet.');
    expect(text).toContain('Executable Solana origin bridges in FloFi are USDC, USDT or SOL, not USDG.');
    expect(quoteOnlyEstimateMessage(quoteOnly('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'USDG'), 'PT')).toContain('não USDG');
  });
});
