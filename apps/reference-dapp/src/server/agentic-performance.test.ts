// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-PERFORMANCE-001 (P0): the transaction-path latencies measured in production on 2026-12-11, on the transports as production
 * builds them (paced, shared queues), which the existing tests replace with unpaced providers.
 *
 *   observe   Base transfer observations averaged 34.9 s: a refused relay-scan `eth_getLogs` paid the paced transport's six retries
 *             (0.5 + 1 + 2 + 4 + 8 + 16 = 31.5 s of backoff) inside the shared queue, for a scan that already ends "incomplete, stay pending".
 *   review    Since 2026-12-04 the User-Funded Review reads went through the public one-at-a-time 250 ms queue (20 to 30 reads per Review, and every
 *             concurrent Review of the process in the same line).
 *   follow    An observation past its 30 s bound kept running while the follow started the next one behind it in the tab's server-action queue.
 *
 * MOCKED loopback only: in-memory nodes and a fake clock, no network, no wallet, nothing submitted.
 */
import { describe, expect, it } from 'vitest';
import { observeUntilSettled } from '../domain/observation-schedule';
import { configuredEvmReadRpc, USER_FUNDED_READ_PACING } from './bridge-read-rpc.ts';
import { pacedReadRpc } from './public-testnet-rpc.ts';
import { RELAY_SCAN_READ_RETRIES, relayedExecutions, type Rpc } from './public-testnet-service.ts';

const refused = () => Object.assign(new Error('PUBLIC_RPC_UNAVAILABLE'), { rpcErrorCode: -32011 });
const total = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0);

describe('observe: a refused relay scan read no longer spends the paced transport backoff', () => {
  const P = { chainId: 8453, l1DataFee: true };
  const attempt = { account: '0x' + '1'.repeat(40), tx: { to: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', data: '0xa9059cbb', value: '0x0' } };
  it('leaves the scan incomplete after one quick retry (0.5 s of backoff instead of 31.5 s); the outcome is unchanged', async () => {
    const slept: number[] = [], calls: string[] = [];
    const node: Rpc = async method => { calls.push(method); if (method === 'eth_blockNumber') return '0x500'; throw refused(); };
    const rpc = pacedReadRpc(node, { minIntervalMs: 0, sleep: async ms => { slept.push(ms); } });
    expect(await relayedExecutions(rpc, P, attempt, 1_000, async () => false)).toMatchObject({ complete: false, unavailable: true, verified: [] });
    expect(calls.filter(method => method === 'eth_getLogs')).toHaveLength(1 + RELAY_SCAN_READ_RETRIES);
    expect(total(slept)).toBe(500);
  });
  it('any other read keeps the transport retries it had (the six-retry backoff of 31.5 s)', async () => {
    const slept: number[] = [];
    const rpc = pacedReadRpc(async () => { throw refused(); }, { minIntervalMs: 0, sleep: async ms => { slept.push(ms); } });
    await expect(rpc('eth_call', [])).rejects.toThrow('PUBLIC_RPC_UNAVAILABLE');
    expect(total(slept)).toBe(31_500);
    slept.length = 0;
    await expect(rpc('eth_call', [], { retries: 0 })).rejects.toThrow('PUBLIC_RPC_UNAVAILABLE');
    expect(total(slept)).toBe(0);
  });
});

describe('review: User-Funded reads run in parallel again, with a bound', () => {
  const node = (latencyMs: number) => {
    let active = 0, peak = 0, binds = 0;
    const fetchImpl: typeof fetch = async (_url, init) => {
      const { method } = JSON.parse(String(init?.body)) as { method: string };
      if (method === 'eth_chainId') { binds++; return Response.json({ jsonrpc: '2.0', id: 1, result: '0x2105' }); }
      active++; peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, latencyMs));
      active--;
      return Response.json({ jsonrpc: '2.0', id: 1, result: '0x1' });
    };
    return { fetchImpl, peak: () => peak, binds: () => binds };
  };
  it('a Review of twelve reads overlaps them instead of running them in one line; the pool and its chain binding outlive the request', async () => {
    const provider = node(200), urls = ['https://user-funded.test/rpc'], methods = ['eth_chainId', 'eth_getBalance'];
    const first = configuredEvmReadRpc(8453, urls, methods, {}, provider.fetchImpl);
    const started = performance.now();
    await Promise.all(Array.from({ length: 12 }, () => first.read('eth_getBalance', ['0x' + '2'.repeat(40), 'latest'])));
    const elapsed = performance.now() - started;
    expect(provider.peak()).toBe(USER_FUNDED_READ_PACING.maxInFlight);
    // Twelve 200 ms reads, starts 25 ms apart, six in flight: about half a second (the one-at-a-time 250 ms queue took at least 12 × 450 ms).
    expect(elapsed).toBeLessThan(1_000);
    const second = configuredEvmReadRpc(8453, urls, methods, {}, provider.fetchImpl);
    await second.read('eth_getBalance', ['0x' + '2'.repeat(40), 'latest']);
    expect(provider.binds()).toBe(1);
  });
});

describe('follow: an observation past its bound is waited for, never queued behind', () => {
  it('never runs two observations at once, even when one outlives the timeout', async () => {
    let active = 0, peak = 0, calls = 0;
    const slow = () => new Promise<number>(resolve => { active++; peak = Math.max(peak, active); calls++;
      setTimeout(() => { active--; resolve(calls); }, calls === 1 ? 80 : 5); });
    const result = await observeUntilSettled(slow, value => value >= 3, { delays: [1, 1, 1, 1], timeoutMs: 20, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
      transient: cause => cause instanceof Error && cause.message === 'OBSERVATION_TIMEOUT' });
    expect(result.settled).toBe(true);
    expect(peak).toBe(1);
  });
  it('an observation that is never answered still ends the follow with OBSERVATION_TIMEOUT, and starts nothing after it (review)', async () => {
    let calls = 0;
    const lost = () => { calls++; return new Promise<number>(() => undefined); };
    await expect(observeUntilSettled(lost, () => false, { delays: [1, 1, 1], timeoutMs: 15, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
      transient: cause => cause instanceof Error && cause.message === 'OBSERVATION_TIMEOUT' })).rejects.toThrow('OBSERVATION_TIMEOUT');
    expect(calls).toBe(1);
    let active = true;
    const slow = () => { calls++; return new Promise<number>(resolve => setTimeout(() => resolve(1), 40)); };
    calls = 0;
    const ended = observeUntilSettled(slow, () => false, { delays: [1, 1], timeoutMs: 10, active: () => active, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
      transient: cause => cause instanceof Error && cause.message === 'OBSERVATION_TIMEOUT' });
    setTimeout(() => { active = false; }, 20);
    expect(await ended).toMatchObject({ settled: false });
    expect(calls).toBe(1);
  });
});
