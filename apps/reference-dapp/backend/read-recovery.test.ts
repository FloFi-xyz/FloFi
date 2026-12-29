// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { RECOVERY_WINDOW_MS, recoverable, withReadRecovery } from './read-recovery.ts';

const failing = (code: string, then: unknown = 'run') => vi.fn().mockRejectedValueOnce(new Error(code)).mockResolvedValueOnce(then);
describe('BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P03): a simulation the network did not answer', () => {
  it.each([['robinhood-swap', 'prepare', 'PUBLIC_RPC_HISTORY_UNAVAILABLE'], ['ethereum-mainnet-swap', 'prepare', 'STALE_CHAIN_HEAD'], ['base-mainnet-swap', 'prepare', 'QUOTE_BLOCK_REORG'],
    ['crosschain-universal', 'simulate', 'UNIVERSAL_PROVIDER_UNAVAILABLE'], ['crosschain-universal', 'simulate', 'UNIVERSAL_STALE_SOURCE_HEAD'], ['crosschain-router', 'simulate', 'PUBLIC_RPC_UNAVAILABLE']])('%s %s after %s is read once more', async (flow, method, code) => {
    const call = failing(code), onRetry = vi.fn();
    await expect(withReadRecovery(flow, method, call, { delayMs: 0, onRetry })).resolves.toBe('run');
    expect(call).toHaveBeenCalledTimes(2); expect(onRetry).toHaveBeenCalledWith(code);
  });
  it.each(['crosschain-router', 'crosschain-router-testnet', 'crosschain-router-ethereum-to-base', 'crosschain-router-robinhood-to-arbitrum', 'crosschain-universal'])('%s: every bridge route has the same second try', flow => {
    expect(recoverable(flow, 'simulate', 'PUBLIC_RPC_UNAVAILABLE')).toBe(true); expect(recoverable(flow, 'begin', 'PUBLIC_RPC_UNAVAILABLE')).toBe(false);
  });
  it('a second failure is the answer', async () => {
    const call = vi.fn().mockRejectedValue(new Error('STALE_CHAIN_HEAD'));
    await expect(withReadRecovery('base-mainnet-swap', 'prepare', call, { delayMs: 0 })).rejects.toThrow('STALE_CHAIN_HEAD');
    expect(call).toHaveBeenCalledTimes(2);
  });
  it('never repeats what may have been handed over, signed or sent', () => {
    for (const method of ['begin', 'handoff', 'refresh', 'submit', 'record', 'invalidate', 'observe', 'reconcile']) expect(recoverable('crosschain-universal', method, 'UNIVERSAL_PROVIDER_TIMEOUT')).toBe(false);
  });
  it.each(['INSUFFICIENT_BALANCE', 'NO_LIQUID_POOL', 'ROUTER_NO_EXECUTABLE_ROUTE', 'UNIVERSAL_SIMULATION_UNAVAILABLE', 'PUBLIC_RPC_NOT_CONFIGURED', 'UNIVERSAL_PROVIDER_RATE_LIMITED'])('%s is an answer, not a failed read', async code => {
    const call = failing(code);
    await expect(withReadRecovery('crosschain-universal', 'simulate', call, { delayMs: 0 })).rejects.toThrow(code);
    expect(call).toHaveBeenCalledTimes(1);
  });
  it('leaves the first answer when the page is about to stop waiting, and a swap its own long retries', async () => {
    let at = 0; const slow = vi.fn(async () => { at += RECOVERY_WINDOW_MS + 1; throw new Error('UNIVERSAL_PROVIDER_TIMEOUT'); });
    await expect(withReadRecovery('crosschain-universal', 'simulate', slow, { delayMs: 0, now: () => at })).rejects.toThrow('UNIVERSAL_PROVIDER_TIMEOUT');
    expect(slow).toHaveBeenCalledTimes(1);
    expect(recoverable('base-mainnet-swap', 'prepare', 'PUBLIC_RPC_UNAVAILABLE')).toBe(false);
  });
});
