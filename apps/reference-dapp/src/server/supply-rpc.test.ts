// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-ETHEREUM-001: the Aave and native-transfer read clients are bound to one chain and never send. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AAVE_V3_BASE_SEPOLIA, AAVE_V3_ETHEREUM_SEPOLIA, ETHEREUM_SEPOLIA_TRANSFER } from '@defi-workflow-engine/action-registry';
import { createLendingReadRpcs, createSupplyReadRpc, supplyRpcUrl } from './supply-rpc';
import { measureQuoteRpc } from './public-testnet-rpc';
import { createNativeTransferReadRpc } from './robinhood-rpc';

/** A scripted JSON-RPC endpoint: answers eth_chainId with `chain` and records every URL and method. */
function endpoint(chain: string, body?: string) {
  const requests: { url: string; method: string }[] = [];
  vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
    const { method, id } = JSON.parse(init.body) as { method: string; id: number };
    requests.push({ url, method });
    return new Response(body ?? JSON.stringify({ jsonrpc: '2.0', id, result: method === 'eth_chainId' ? chain : '0x1' }), { status: 200 });
  });
  return requests;
}
afterEach(() => vi.unstubAllGlobals());

describe('chain-bound Aave read clients', () => {
  it('reads Ethereum Sepolia from its own endpoint and accepts only chain 0xaa36a7', async () => {
    const requests = endpoint('0xaa36a7');
    const rpc = createSupplyReadRpc(true, AAVE_V3_ETHEREUM_SEPOLIA);
    const report = vi.fn();
    expect(await measureQuoteRpc(() => rpc('eth_chainId', []), report)).toBe('0xaa36a7');
    expect(report).toHaveBeenCalledWith({ logical_calls: 1, wire_calls: 1, requests: 1, batch_requests: 0, fallbacks: 0,
      provider_ms: expect.any(Number), paced_ms: expect.any(Number) });
    expect(await rpc('eth_blockNumber', [])).toBe('0x1');
    expect(requests.map(request => request.url)).toEqual(['http://127.0.0.1:8549/ethereum-sepolia', 'http://127.0.0.1:8549/ethereum-sepolia']);
  });
  it.each(['0x14a34', '0x1', '0xaa36a8'])('refuses a provider that reports %s for Ethereum Sepolia', async reported => {
    endpoint(reported);
    await expect(createSupplyReadRpc(true, AAVE_V3_ETHEREUM_SEPOLIA)('eth_chainId', [])).rejects.toThrow('SUPPLY_WRONG_CHAIN');
  });
  it('keeps Base Sepolia on its existing endpoint and chain', async () => {
    const requests = endpoint('0x14a34');
    await createSupplyReadRpc(true, AAVE_V3_BASE_SEPOLIA)('eth_chainId', []);
    expect(requests[0]!.url).toBe('http://127.0.0.1:8549');
    endpoint('0xaa36a7');
    await expect(createSupplyReadRpc(true, AAVE_V3_BASE_SEPOLIA)('eth_chainId', [])).rejects.toThrow('SUPPLY_WRONG_CHAIN');
  });
  it('denies every send or signing method before any network request', async () => {
    const requests = endpoint('0xaa36a7');
    for (const method of ['eth_sendTransaction', 'eth_sendRawTransaction', 'eth_sign', 'personal_sign', 'eth_signTransaction', 'wallet_switchEthereumChain'])
      await expect(createSupplyReadRpc(true, AAVE_V3_ETHEREUM_SEPOLIA)(method, [])).rejects.toThrow('SUPPLY_RPC_METHOD_DENIED');
    expect(requests).toEqual([]);
  });
  it('refuses an oversized or malformed response', async () => {
    endpoint('0xaa36a7', JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x' + '0'.repeat(1_048_600) }));
    await expect(createSupplyReadRpc(true, AAVE_V3_ETHEREUM_SEPOLIA)('eth_call', [])).rejects.toThrow('SUPPLY_RPC_RESPONSE_TOO_LARGE');
    endpoint('0xaa36a7', JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'execution reverted: 51' } }));
    await expect(createSupplyReadRpc(true, AAVE_V3_ETHEREUM_SEPOLIA)('eth_call', [])).rejects.toThrow('SUPPLY_RPC_RESPONSE_INVALID');
  });
  it('accepts only an HTTPS override without credentials, and uses the public endpoint by default', () => {
    expect(supplyRpcUrl(AAVE_V3_ETHEREUM_SEPOLIA, undefined)).toBe('https://ethereum-sepolia-rpc.publicnode.com');
    expect(supplyRpcUrl(AAVE_V3_ETHEREUM_SEPOLIA, 'https://sepolia.example.org/rpc')).toBe('https://sepolia.example.org/rpc');
    const withUserInfo = new URL('https://sepolia.example.org');
    withUserInfo.username = 'fixture';
    withUserInfo.password = '<test password>';
    for (const bad of ['http://sepolia.example.org', withUserInfo.href, 'https://sepolia.example.org/#x', 'not a url', 'wss://sepolia.example.org'])
      expect(() => supplyRpcUrl(AAVE_V3_ETHEREUM_SEPOLIA, bad)).toThrow('SUPPLY_RPC_CONFIGURATION_INVALID');
  });
  it('builds one client per registered profile, keyed by CAIP-2 chain', () => {
    expect(Object.keys(createLendingReadRpcs(true))).toEqual(['eip155:84532', 'eip155:11155111']);
    expect(() => createLendingReadRpcs(false, { GRYLOO_ETHEREUM_SEPOLIA_RPC_URL: 'http://plain.example' })).toThrow('SUPPLY_RPC_CONFIGURATION_INVALID');
  });
});

describe('chain-bound native-transfer read client', () => {
  it('accepts only Ethereum Sepolia for the Ethereum Sepolia profile', async () => {
    endpoint('0xaa36a7');
    expect(await createNativeTransferReadRpc(ETHEREUM_SEPOLIA_TRANSFER, 'harness')('eth_chainId', [])).toBe('0xaa36a7');
    endpoint('0x1');
    await expect(createNativeTransferReadRpc(ETHEREUM_SEPOLIA_TRANSFER, 'harness')('eth_chainId', [])).rejects.toThrow('TRANSFER_WRONG_CHAIN');
    await expect(createNativeTransferReadRpc(ETHEREUM_SEPOLIA_TRANSFER, 'harness')('eth_sendRawTransaction', [])).rejects.toThrow('TRANSFER_RPC_METHOD_DENIED');
  });
});

describe('P0 workflow execution: Aave reads are spaced start-to-start, not paused before every read', () => {
  it('spaces fast reads by the interval, and adds no extra pause after a read whose own answer already took longer', async () => {
    vi.useFakeTimers({ now: 0 });
    try {
      const starts: number[] = [];
      let latency = 0;
      vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
        const { id } = JSON.parse(init.body) as { id: number };
        starts.push(Date.now());
        await new Promise(resolve => setTimeout(resolve, latency));
        return new Response(JSON.stringify({ jsonrpc: '2.0', id, result: '0x1' }), { status: 200 });
      });
      const rpc = createSupplyReadRpc(false, AAVE_V3_ETHEREUM_SEPOLIA, undefined, 150);
      // Fast answers: the endpoint still never sees two starts closer than 150 ms.
      const fast = Promise.all([rpc('eth_blockNumber', []), rpc('eth_blockNumber', []), rpc('eth_blockNumber', [])]);
      await vi.advanceTimersByTimeAsync(1_000); await fast;
      expect(starts.slice(1).map((t, i) => t - starts[i]!)).toEqual([150, 150]);
      // Slow answers (400 ms each): the next read starts as soon as the previous answer arrived — no fixed 150 ms on top of it.
      starts.length = 0; latency = 400;
      const slow = Promise.all([rpc('eth_blockNumber', []), rpc('eth_blockNumber', [])]);
      await vi.advanceTimersByTimeAsync(2_000); await slow;
      expect(starts[1]! - starts[0]!).toBe(400);
    } finally { vi.useRealTimers(); }
  });
});

describe('BUILD-FLOFI-AVALANCHE-RPC-FEE-ALIGNMENT-001 (P02): the Aave client of a dedicated endpoint', () => {
  /** Every start, and how many were on the wire at once, with an answer that takes 100 ms. */
  function wire(status: (n: number) => number = () => 200) {
    const starts: number[] = [], seen = { flying: 0, most: 0 };
    vi.stubGlobal('fetch', async (_url: string, init: { body: string; signal: AbortSignal }) => {
      const { id } = JSON.parse(init.body) as { id: number }, n = starts.push(Date.now());
      seen.flying++; seen.most = Math.max(seen.most, seen.flying);
      try { await new Promise(resolve => setTimeout(resolve, 100)); init.signal.throwIfAborted(); return new Response(JSON.stringify({ jsonrpc: '2.0', id, result: '0x1' }), { status: status(n) }); } finally { seen.flying--; }
    });
    return { starts, seen };
  }
  const reads = (rpc: ReturnType<typeof createSupplyReadRpc>, n: number) => Promise.all(Array.from({ length: n }, (_, i) => rpc('eth_call', [{ to: '0x1', data: `0x${i}` }, '0x1'])));
  const timed = async (run: () => Promise<void>) => { vi.useFakeTimers({ now: 1_000 }); try { await run(); } finally { vi.useRealTimers(); } };
  it('spaces the starts, with at most six on the wire; without the profile, one at a time', () => timed(async () => {
    const dedicated = wire(), all = reads(createSupplyReadRpc(false, AAVE_V3_ETHEREUM_SEPOLIA, undefined, 10, 6), 12);
    await vi.advanceTimersByTimeAsync(2_000); await all;
    expect(dedicated.seen.most).toBe(6); expect(dedicated.starts.slice(1).every((t, i) => t - dedicated.starts[i]! >= 10)).toBe(true);
    const single = wire(), turn = reads(createSupplyReadRpc(false, AAVE_V3_ETHEREUM_SEPOLIA, undefined, 25), 4);
    await vi.advanceTimersByTimeAsync(2_000); await turn; expect(single.seen.most).toBe(1);
  }));
  it('a throttled read holds back every later start for its backoff, is asked again, and a simulation that is throttled never is', () => timed(async () => {
    const { starts } = wire(n => n === 1 ? 429 : 200), rpc = createSupplyReadRpc(false, AAVE_V3_ETHEREUM_SEPOLIA, undefined, 25, 2), all = reads(rpc, 4);
    await vi.advanceTimersByTimeAsync(5_000); expect(await all).toEqual(['0x1', '0x1', '0x1', '0x1']);
    expect(starts).toHaveLength(5); expect(starts[2]! - starts[0]!).toBeGreaterThanOrEqual(600);
    const again = wire(() => 429), simulated = createSupplyReadRpc(false, AAVE_V3_ETHEREUM_SEPOLIA, undefined, 25, 2)('eth_simulateV1', []).catch((cause: Error) => cause.message);
    await vi.advanceTimersByTimeAsync(5_000); expect(await simulated).toBe('SUPPLY_SIMULATION_UNAVAILABLE'); expect(again.starts).toHaveLength(1);
  }));
  it.each([['a page that is not JSON', () => new Response('error code: 1015', { status: 429 })],
    ...[-32005, -32007, -32011, -32016, 429].map(code => [`code ${code} with HTTP 200`, () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code, message: 'slow down' } }))] as const),
    ['its words', () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'Too many requests' } }))]] as const)('a rate limit said by %s is asked again, never an invalid answer', (_, limited) => timed(async () => {
    let asked = 0; vi.stubGlobal('fetch', async () => ++asked === 1 ? limited() : new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x1' })));
    const read = createSupplyReadRpc(false, AAVE_V3_ETHEREUM_SEPOLIA, undefined, 25, 6)('eth_gasPrice', []); await vi.advanceTimersByTimeAsync(2_000); expect(await read).toBe('0x1'); expect(asked).toBe(2);
  }));
  it('a caller that leaves during a throttled pause hands its turn on: the live read behind it is still sent', () => timed(async () => {
    const { starts } = wire(n => n <= 2 ? 429 : 200), rpc = createSupplyReadRpc(false, AAVE_V3_ETHEREUM_SEPOLIA, undefined, 25, 2) as (method: string, params: readonly unknown[], context?: { signal: AbortSignal }) => Promise<unknown>, gone = new AbortController();
    const left = Promise.allSettled(Array.from({ length: 4 }, () => rpc('eth_call', [], { signal: gone.signal }))); let live: unknown; void rpc('eth_gasPrice', []).then(value => { live = value; });
    await vi.advanceTimersByTimeAsync(300); gone.abort(); await vi.advanceTimersByTimeAsync(5_000); await left;
    expect(live).toBe('0x1'); expect(starts).toHaveLength(3);
  }));
  it('a caller that leaves drops its waiting reads and never blocks another\'s', () => timed(async () => {
    const { starts } = wire(), rpc = createSupplyReadRpc(false, AAVE_V3_ETHEREUM_SEPOLIA, undefined, 25, 2) as (method: string, params: readonly unknown[], context?: { signal: AbortSignal }) => Promise<unknown>, gone = new AbortController();
    const left = Promise.allSettled(Array.from({ length: 6 }, () => rpc('eth_call', [], { signal: gone.signal }))), stays = rpc('eth_gasPrice', []);
    await vi.advanceTimersByTimeAsync(30); gone.abort(); await vi.advanceTimersByTimeAsync(2_000);
    expect((await left).every(result => result.status === 'rejected' && (result.reason as Error).message === 'RPC_READ_ABANDONED')).toBe(true); expect(await stays).toBe('0x1'); expect(starts).toHaveLength(3);
  }));
});
